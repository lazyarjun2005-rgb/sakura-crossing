import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 * Static mesh batcher.
 *
 * The planet bake bends every mesh onto the sphere but never *merges*
 * anything, so the finished scene was ~23,000 meshes (and ~5,600 draw calls
 * from the opening view).  The game is draw-call / CPU bound, so that is what
 * capped it near 28 fps on weak machines -- resolution scaling barely moved it.
 *
 * This pass runs once at load, after the world is baked, and folds every
 * static, opaque mesh that shares a material into one geometry per 3D grid
 * cell.  Each merged chunk keeps a tight bounding sphere, so frustum culling
 * (and the shadow camera's culling) still works at chunk granularity.
 *
 * What is deliberately LEFT ALONE (all of it animates, or is looked up by
 * identity at run time):
 *   - InstancedMesh / SkinnedMesh, transparent materials, hidden meshes
 *   - anything under a `planetRigid` rig, unless the rig opts in with
 *     `userData.mergeStatic` (vending machines: only the can + hitbox move,
 *     and both are hidden, so they are skipped by the visibility rule)
 *   - userData.lamp / drift / animateMatrix / noBatch
 *   - anything the caller excludes (the train drives its own matrix)
 *   - meshes bigger than `maxRadius` (terrain, planet, long strips)
 * ------------------------------------------------------------------ */

/* Same patch as core/toon.js, but the shadow tint comes from a per-vertex
 * attribute instead of a per-material uniform, so materials that differ only by
 * colour AND tint can share one draw call. */
const TOON_CHUNK = 'lights_toon_pars_fragment';
const TOON_LINE = 'vec3 irradiance = getGradientIrradiance( geometryNormal, directLight.direction ) * directLight.color;';
const TOON_VTINT = `
\tvec3 celBand = getGradientIrradiance( geometryNormal, directLight.direction );
\tvec3 irradiance = celBand * mix( vShadowTint, vec3( 1.0 ), celBand ) * directLight.color;`;
let vtintChunk = null;
{
  const src = THREE.ShaderChunk[TOON_CHUNK];
  if (src && src.includes(TOON_LINE)) vtintChunk = 'varying vec3 vShadowTint;\n' + src.replace(TOON_LINE, TOON_VTINT);
}

const SKIP_KEYS = ['lamp', 'drift', 'animateMatrix', 'noBatch', 'dynamicInstances'];
const IDENTITY = new THREE.Matrix4();

function fnv(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const num = (v) => (typeof v === 'number' ? +v.toFixed(5) : v);

/** A string that is equal for two materials that would render identically, or null. */
function signature(m, ignoreColor = false) {
  if (!m) return null;
  if (m.isMeshToonMaterial || m.isMeshBasicMaterial) {
    return [
      m.type, ignoreColor ? '' : m.color?.getHex?.(), m.emissive?.getHex?.(), num(m.emissiveIntensity), num(m.opacity),
      m.transparent, m.side, m.shadowSide, m.alphaTest, m.alphaToCoverage, m.depthWrite, m.depthTest,
      m.colorWrite, m.fog, m.vertexColors, m.flatShading, m.wireframe, m.toneMapped, m.blending,
      m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits,
      m.map?.uuid, m.alphaMap?.uuid, m.gradientMap?.uuid, m.emissiveMap?.uuid,
      /* in class mode the tint is a vertex attribute, not part of the identity */
      ignoreColor && vtintChunk ? (m.userData?.shadowTint ? 'T' : '') : m.userData?.shadowTint?.value?.getHex?.(),
      ignoreColor && vtintChunk ? '' : (m.customProgramCacheKey ? m.customProgramCacheKey() : ''),
    ].join('|');
  }
  if (m.isShaderMaterial) {
    let s = ['S', fnv(m.vertexShader), fnv(m.fragmentShader), m.side, m.transparent, m.depthWrite,
      m.depthTest, m.fog, m.blending, m.lights, JSON.stringify(m.defines || {})].join('|');
    for (const k of Object.keys(m.uniforms || {}).sort()) {
      /* The ink-hull shader's resolution uniform is pushed to every hull
       * material by `setOutlineResolution`, so it never distinguishes two. */
      if (k === 'uResolution') continue;
      const v = m.uniforms[k].value;
      if (typeof v === 'number' || typeof v === 'boolean') s += `|${k}=${num(v)}`;
      else if (v && v.isColor) s += `|${k}=#${v.getHex()}`;
      else if (v && v.isVector2) s += `|${k}=${num(v.x)},${num(v.y)}`;
      else return null; // textures / matrices: only ever share the same object
    }
    return s;
  }
  return null;
}

function attrKey(g) {
  const parts = [];
  for (const name of Object.keys(g.attributes).sort()) {
    const a = g.attributes[name];
    parts.push(`${name}${a.itemSize}`);
  }
  return parts.join(',');
}


/** Transform a (non-indexed) geometry into `matrix` space; returns {name: Float32Array}. */
function worldArrays(g, matrix) {
  const out = {};
  const isId = matrix.equals(IDENTITY);
  const e = matrix.elements;
  const nm = new THREE.Matrix3().getNormalMatrix(matrix);
  const ne = nm.elements;
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name];
    const size = a.itemSize;
    const n = a.count;
    const dst = new Float32Array(n * size);
    if (name === 'position' && !isId) {
      for (let v = 0; v < n; v += 1) {
        const x = a.getX(v); const y = a.getY(v); const z = a.getZ(v);
        dst[v * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
        dst[v * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        dst[v * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }
    } else if (name === 'normal' && !isId) {
      for (let v = 0; v < n; v += 1) {
        const x = a.getX(v); const y = a.getY(v); const z = a.getZ(v);
        const nx = ne[0] * x + ne[3] * y + ne[6] * z;
        const ny = ne[1] * x + ne[4] * y + ne[7] * z;
        const nz = ne[2] * x + ne[5] * y + ne[8] * z;
        const l = Math.hypot(nx, ny, nz) || 1;
        dst[v * 3] = nx / l; dst[v * 3 + 1] = ny / l; dst[v * 3 + 2] = nz / l;
      }
    } else if (a.array instanceof Float32Array && !a.isInterleavedBufferAttribute) {
      dst.set(a.array.subarray(0, n * size));
    } else {
      for (let v = 0; v < n; v += 1) for (let c = 0; c < size; c += 1) dst[v * size + c] = a.getComponent(v, c);
    }
    out[name] = dst;
  }
  return out;
}

/**
 * Cut a big mesh into per-cell pieces by triangle centroid, so a 150k-triangle
 * grove that spans the whole planet becomes many small chunks that culling can
 * actually reject.  Returns [{ cx, cy, cz, geometry }] already in `matrix` space.
 */
function splitByCell(g, matrix, cell) {
  const ng = g.index ? g.toNonIndexed() : g;
  const arrays = worldArrays(ng, matrix);
  const pos = arrays.position;
  const tris = pos.length / 9;
  const groups = new Map();
  for (let t = 0; t < tris; t += 1) {
    const o = t * 9;
    const x = (pos[o] + pos[o + 3] + pos[o + 6]) / 3;
    const y = (pos[o + 1] + pos[o + 4] + pos[o + 7]) / 3;
    const z = (pos[o + 2] + pos[o + 5] + pos[o + 8]) / 3;
    const cx = Math.floor(x / cell); const cy = Math.floor(y / cell); const cz = Math.floor(z / cell);
    const key = `${cx},${cy},${cz}`;
    let grp = groups.get(key);
    if (!grp) { grp = { cx, cy, cz, tris: [] }; groups.set(key, grp); }
    grp.tris.push(t);
  }
  const pieces = [];
  for (const grp of groups.values()) {
    const geometry = new THREE.BufferGeometry();
    for (const name of Object.keys(arrays)) {
      const size = ng.attributes[name].itemSize;
      const src = arrays[name];
      const dst = new Float32Array(grp.tris.length * 3 * size);
      for (let i = 0; i < grp.tris.length; i += 1) {
        const from = grp.tris[i] * 3 * size;
        dst.set(src.subarray(from, from + 3 * size), i * 3 * size);
      }
      geometry.setAttribute(name, new THREE.BufferAttribute(dst, size));
    }
    geometry.computeBoundingSphere();
    pieces.push({ cx: grp.cx, cy: grp.cy, cz: grp.cz, geometry });
  }
  return pieces;
}

/** Slice a multi-material geometry into one non-indexed geometry per draw group. */
function sliceGroups(g) {
  const ng = g.index ? g.toNonIndexed() : g;
  const out = [];
  const total = ng.attributes.position.count;
  for (const grp of g.groups) {
    const start = grp.start;
    const count = Math.min(grp.count === Infinity ? total : grp.count, total - start);
    if (count <= 0) continue;
    const geometry = new THREE.BufferGeometry();
    for (const name of Object.keys(ng.attributes)) {
      const a = ng.attributes[name];
      const size = a.itemSize;
      const dst = new Float32Array(count * size);
      if (a.array instanceof Float32Array && !a.isInterleavedBufferAttribute) {
        dst.set(a.array.subarray(start * size, (start + count) * size));
      } else {
        for (let v = 0; v < count; v += 1) for (let c = 0; c < size; c += 1) dst[v * size + c] = a.getComponent(start + v, c);
      }
      geometry.setAttribute(name, new THREE.BufferAttribute(dst, size));
    }
    geometry.computeBoundingSphere();
    out.push({ materialIndex: grp.materialIndex, geometry });
  }
  return out;
}

function mergeItems(items, vc = false, tint = false) {
  const geos = items.map(({ mesh, geo }) => {
    const g = geo || mesh.geometry;
    return g.index ? g.toNonIndexed() : g;
  });
  /* Vertex-colour buckets only need position + normal (their materials have no
   * maps); the per-mesh colour is baked into a `color` attribute below. */
  const names = vc ? ['position', 'normal'] : Object.keys(geos[0].attributes);
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;

  const out = {};
  const size = {};
  for (const n of names) {
    size[n] = geos[0].attributes[n].itemSize;
    out[n] = new Float32Array(total * size[n]);
  }

  const nm = new THREE.Matrix3();
  let off = 0;
  for (let i = 0; i < items.length; i += 1) {
    const g = geos[i];
    const e = items[i].matrix.elements;
    const isId = items[i].matrix.equals(IDENTITY);
    const count = g.attributes.position.count;
    if (!isId) nm.getNormalMatrix(items[i].matrix);
    const ne = nm.elements;

    for (const n of names) {
      const a = g.attributes[n];
      const dst = out[n];
      const s = size[n];
      const base = off * s;
      const fast = a.array instanceof Float32Array && !a.isInterleavedBufferAttribute;
      if (n === 'position' && !isId) {
        for (let v = 0; v < count; v += 1) {
          const x = fast ? a.array[v * 3] : a.getX(v);
          const y = fast ? a.array[v * 3 + 1] : a.getY(v);
          const z = fast ? a.array[v * 3 + 2] : a.getZ(v);
          dst[base + v * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
          dst[base + v * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          dst[base + v * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        }
      } else if (n === 'normal' && !isId) {
        for (let v = 0; v < count; v += 1) {
          const x = fast ? a.array[v * 3] : a.getX(v);
          const y = fast ? a.array[v * 3 + 1] : a.getY(v);
          const z = fast ? a.array[v * 3 + 2] : a.getZ(v);
          let nx = ne[0] * x + ne[3] * y + ne[6] * z;
          let ny = ne[1] * x + ne[4] * y + ne[7] * z;
          let nz = ne[2] * x + ne[5] * y + ne[8] * z;
          const l = Math.hypot(nx, ny, nz) || 1;
          nx /= l; ny /= l; nz /= l;
          dst[base + v * 3] = nx;
          dst[base + v * 3 + 1] = ny;
          dst[base + v * 3 + 2] = nz;
        }
      } else if (fast) {
        dst.set(a.array.subarray(0, count * s), base);
      } else {
        for (let v = 0; v < count; v += 1) {
          for (let c = 0; c < s; c += 1) dst[base + v * s + c] = a.getComponent(v, c);
        }
      }
    }
    off += count;
  }

  if (vc) {
    const col = new Float32Array(total * 3);
    let o2 = 0;
    for (let i = 0; i < items.length; i += 1) {
      const c = items[i].color;
      const count = geos[i].attributes.position.count;
      for (let v = 0; v < count; v += 1) {
        col[(o2 + v) * 3] = c.r; col[(o2 + v) * 3 + 1] = c.g; col[(o2 + v) * 3 + 2] = c.b;
      }
      o2 += count;
    }
    out.color = col;
    size.color = 3;
    names.push('color');
  }

  let tintArr = null;
  if (vc && tint) {
    /* 8-bit normalised: tints are mid-tone shadow colours, so 1/255 steps are
     * invisible, and it costs 3 bytes/vertex instead of 12. */
    tintArr = new Uint8Array(total * 3);
    let o3 = 0;
    for (let i = 0; i < items.length; i += 1) {
      const c = items[i].tint || { r: 0.3, g: 0.27, b: 0.4 };
      const r = Math.max(0, Math.min(255, Math.round(c.r * 255)));
      const g = Math.max(0, Math.min(255, Math.round(c.g * 255)));
      const b = Math.max(0, Math.min(255, Math.round(c.b * 255)));
      const count = geos[i].attributes.position.count;
      for (let v = 0; v < count; v += 1) {
        tintArr[(o3 + v) * 3] = r; tintArr[(o3 + v) * 3 + 1] = g; tintArr[(o3 + v) * 3 + 2] = b;
      }
      o3 += count;
    }
  }

  const merged = new THREE.BufferGeometry();
  for (const n of names) merged.setAttribute(n, new THREE.BufferAttribute(out[n], size[n]));
  if (tintArr) merged.setAttribute('aShadowTint', new THREE.BufferAttribute(tintArr, 3, true));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * @param {THREE.Object3D} scene  the scene (used for the "who else uses this material" check)
 * @param {object} opts
 * @param {THREE.Object3D} opts.root     group to batch inside; merged chunks are added to it
 * @param {number}  [opts.cell=40]       chunk edge, metres
 * @param {number}  [opts.maxRadius]     meshes larger than this stay as they are
 * @param {boolean} [opts.canonicalize]  treat materials with identical signatures as one
 * @param {(o:THREE.Object3D)=>boolean} [opts.exclude]  skip this subtree
 * @param {(o:THREE.Mesh)=>boolean}     [opts.only]     if given, only these meshes are batched
 */
export function batchStaticMeshes(scene, {
  root,
  cell = 40,
  maxRadius = cell * 0.85,
  canonicalize = true,
  splitLarge = true,
  mergeTransparent = true,
  colorClasses = true,
  shadowMinRadius = 0.35,
  exclude = null,
  only = null,
} = {}) {
  const t0 = performance.now();
  scene.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();

  /* ----------------------------- 1. collect ----------------------------- */
  const candidates = new Set();
  const stats = { before: 0, candidates: 0, merged: 0, chunks: 0, large: 0, split: 0, multi: 0, singles: 0, pinned: 0 };

  const visit = (o, inRig) => {
    if (!o.visible) return;
    if (exclude && exclude(o)) return;
    const ud = o.userData;
    if (ud.planetRigid && !ud.mergeStatic) return;
    const rig = inRig || !!ud.mergeStatic;

    if (o.isMesh) {
      const m = o.material;
      const mats = Array.isArray(m) ? m : [m];
      const multiOk = !Array.isArray(m) || (o.geometry?.groups?.length > 0 && mats.every((x) => x && x.visible !== false));
      const ok = !o.isInstancedMesh && !o.isSkinnedMesh && m && multiOk
        && mats.every((x) => mergeTransparent || !x.transparent) && (Array.isArray(m) || m.visible !== false)
        && o.geometry && o.geometry.attributes.position
        && (rig || o.matrixAutoUpdate === false)
        && !SKIP_KEYS.some((k) => ud[k] !== undefined)
        && (!only || only(o));
      if (ok) candidates.add(o);
    } else if (!rig && o.matrixAutoUpdate !== false && !o.matrix.equals(IDENTITY)) {
      return; // a moving container: leave the whole subtree alone
    } else if (!o.isGroup && !o.isObject3D) {
      return;
    }
    for (const c of o.children) visit(c, rig);
  };
  for (const c of root.children) visit(c, false);
  stats.candidates = candidates.size;

  /* Materials used by anything we are NOT merging may be mutated at run time
   * (lamp colours, emissive pulses).  Meshes sharing those must keep the
   * exact object, not a look-alike. */
  const pinned = new Set();
  const geoRefs = new Map();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    stats.before += 1;
    geoRefs.set(o.geometry, (geoRefs.get(o.geometry) || 0) + 1);
    if (candidates.has(o)) return;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of ms) if (m) pinned.add(m);
  });
  stats.pinned = pinned.size;

  /* --------------------------- 2. canonical mats -------------------------- */
  const canon = new Map();   // signature -> representative
  const matFor = (m) => {
    if (!canonicalize || pinned.has(m) || m.transparent) return m;
    const sig = signature(m);
    if (sig === null) return m;
    const rep = canon.get(sig);
    if (!rep) { canon.set(sig, m); return m; }
    return rep;
  };

  /* Colour classes: materials that differ ONLY by colour collapse into one
   * shared vertex-coloured material, with each mesh's colour baked into a
   * per-vertex attribute.  This is what turns hundreds of look-alike toon
   * materials (one per paint colour) into a handful of draw calls per cell. */
  const classMembers = new Map();   // class signature -> Set of source materials
  const classMat = new Map();       // class signature -> shared material
  const colourable = (m) => !pinned.has(m)
    && (m.isMeshToonMaterial || m.isMeshBasicMaterial)
    && !m.map && !m.alphaMap && !m.emissiveMap && !m.vertexColors
    && (!m.emissive || m.emissive.getHex() === 0 || !(m.emissiveIntensity > 0));
  if (colorClasses && canonicalize) {
    for (const mesh of candidates) {
      for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) {
        if (!colourable(m)) continue;
        const sig = signature(m, true);
        if (sig === null) continue;
        if (!classMembers.has(sig)) classMembers.set(sig, new Set());
        classMembers.get(sig).add(m);
      }
    }
  }
  const classFor = (m) => {
    if (!colorClasses || !canonicalize || !colourable(m)) return null;
    const sig = signature(m, true);
    const members = sig && classMembers.get(sig);
    if (!members || members.size < 3) return null;          // not worth a class
    let cm = classMat.get(sig);
    if (!cm) {
      cm = m.clone();
      cm.color.setRGB(1, 1, 1);
      cm.vertexColors = true;
      cm.userData = {};
      if (m.userData?.shadowTint && vtintChunk && m.isMeshToonMaterial) {
        cm.userData.vertexTint = true;
        cm.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute vec3 aShadowTint;\nvarying vec3 vShadowTint;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvShadowTint = aShadowTint;');
          shader.fragmentShader = shader.fragmentShader.replace(`#include <${TOON_CHUNK}>`, vtintChunk);
        };
        cm.customProgramCacheKey = () => 'celVertexTint';
      } else {
        cm.onBeforeCompile = m.onBeforeCompile;
        cm.customProgramCacheKey = m.customProgramCacheKey;
        if (m.userData?.shadowTint) cm.userData.shadowTint = m.userData.shadowTint;
      }
      cm.name = 'colorClass';
      classMat.set(sig, cm);
    }
    return cm;
  };
  stats.colourClasses = 0;

  /* ----------------------------- 3. bucket ------------------------------ */
  const buckets = new Map();
  const sphere = new THREE.Sphere();
  const centre = new THREE.Vector3();
  const mat = new THREE.Matrix4();
  const meshInfo = new Map();

  for (const mesh of candidates) {
    const g = mesh.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    mat.multiplyMatrices(rootInv, mesh.matrixWorld);

    if (Array.isArray(mesh.material)) {
      /* Multi-material mesh (e.g. a building box with one material per face):
       * every draw group becomes its own item, bucketed by ITS material. */
      let ok = true;
      const pieces = [];
      for (const piece of sliceGroups(g)) {
        const src = mesh.material[piece.materialIndex];
        if (!src) continue;
        sphere.copy(piece.geometry.boundingSphere).applyMatrix4(mat);
        if (!(sphere.radius <= maxRadius)) { ok = false; break; }
        pieces.push({ ...piece, src, centre: sphere.center.clone() });
      }
      if (!ok || !pieces.length) { stats.large += 1; continue; }
      for (const piece of pieces) {
        const cls = classFor(piece.src);
        const material = cls || matFor(piece.src);
        const base = [
          material.uuid, mesh.castShadow ? 1 : 0, mesh.receiveShadow ? 1 : 0, mesh.renderOrder,
          cls ? 'vc' : attrKey(piece.geometry),
        ].join('|');
        const c = piece.centre;
        const key = `${base}|${Math.floor(c.x / cell)}|${Math.floor(c.y / cell)}|${Math.floor(c.z / cell)}`;
        let b = buckets.get(key);
        if (!b) {
          b = { material, items: [], cast: mesh.castShadow, recv: mesh.receiveShadow, order: mesh.renderOrder, force: true, vc: !!cls, tint: !!(cls && cls.userData.vertexTint) };
          buckets.set(key, b);
        }
        b.force = true;
        b.items.push({ mesh, geo: piece.geometry, matrix: mat.clone(), bucket: b, base, centre: c, color: piece.src.color, tint: (cls && cls.userData.vertexTint) ? piece.src.userData.shadowTint.value : null });
      }
      stats.multi += 1;
      continue;
    }

    sphere.copy(g.boundingSphere).applyMatrix4(mat);
    if (!Number.isFinite(sphere.radius)) { stats.large += 1; continue; }
    if (sphere.radius > maxRadius) {
      const triCount = (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (!splitLarge || triCount < 400) { stats.large += 1; continue; }
      /* Too big to cull as one piece: cut it into per-cell pieces and bucket those. */
      const cls = classFor(mesh.material);
      const material = cls || matFor(mesh.material);
      for (const piece of splitByCell(g, mat, cell)) {
        const key = [
          material.uuid, mesh.castShadow ? 1 : 0, mesh.receiveShadow ? 1 : 0, mesh.renderOrder,
          cls ? 'vc' : attrKey(g), piece.cx, piece.cy, piece.cz,
        ].join('|');
        let b = buckets.get(key);
        if (!b) {
          b = { material, items: [], cast: mesh.castShadow, recv: mesh.receiveShadow, order: mesh.renderOrder, force: true, vc: !!cls, tint: !!(cls && cls.userData.vertexTint) };
          buckets.set(key, b);
        }
        b.force = true;
        b.items.push({ mesh, geo: piece.geometry, matrix: IDENTITY.clone(), bucket: b, color: mesh.material.color, tint: (cls && cls.userData.vertexTint) ? mesh.material.userData.shadowTint.value : null });
      }
      stats.split += 1;
      continue;
    }
    centre.copy(sphere.center);
    const cls = classFor(mesh.material);
    const material = cls || matFor(mesh.material);
    /* Tiny props (bottles, buttons, signs) cast shadows too small to notice but
     * cost a draw in the shadow pass; only meshes above the threshold cast. */
    const casts = mesh.castShadow && sphere.radius >= shadowMinRadius;
    const base = [
      material.uuid, casts ? 1 : 0, mesh.receiveShadow ? 1 : 0, mesh.renderOrder,
      cls ? 'vc' : attrKey(g),
    ].join('|');
    const key = `${base}|${Math.floor(centre.x / cell)}|${Math.floor(centre.y / cell)}|${Math.floor(centre.z / cell)}`;
    let b = buckets.get(key);
    if (!b) {
      b = { material, items: [], cast: casts, recv: mesh.receiveShadow, order: mesh.renderOrder, vc: !!cls, tint: !!(cls && cls.userData.vertexTint) };
      buckets.set(key, b);
    }
    const info = { mesh, matrix: mat.clone(), bucket: b, base, centre: centre.clone(), color: mesh.material.color, radius: sphere.radius, tint: (cls && cls.userData.vertexTint) ? mesh.material.userData.shadowTint.value : null };
    b.items.push(info);
    meshInfo.set(mesh, info);
  }

  /* Level 2: meshes that ended up alone in their (material, cell) bucket are
   * re-bucketed on a coarser grid.  Their chunks have looser bounds, but they are
   * small leftovers, and one draw for several beats one draw each. */
  const cell2 = cell * 2.5;
  const level2 = new Map();
  for (const [key, b] of buckets) {
    if (b.items.length >= 2 || b.force) continue;
    /* only genuinely small leftovers: merging big meshes into a loose chunk
     * would wreck their culling for the sake of one saved draw call */
    if (b.items[0].radius > 8) continue;
    buckets.delete(key);
    for (const it of b.items) {
      const k2 = `${it.base}|L2|${Math.floor(it.centre.x / cell2)}|${Math.floor(it.centre.y / cell2)}|${Math.floor(it.centre.z / cell2)}`;
      let b2 = level2.get(k2);
      if (!b2) {
        b2 = { material: b.material, items: [], cast: b.cast, recv: b.recv, order: b.order, vc: b.vc, tint: b.tint };
        level2.set(k2, b2);
      }
      it.bucket = b2;
      b2.items.push(it);
    }
  }
  for (const [k, b] of level2) buckets.set(k, b);

  /* A mesh may only be removed if everything parented to it is removed too
   * (ink hulls hang off their mesh).  Singletons are not worth merging.
   * Iterate until the set is closed. */
  let merging = new Set();
  for (const b of buckets.values()) {
    if (b.items.length < 2 && !b.force) { stats.singles += b.items.length; continue; }
    for (const it of b.items) merging.add(it.mesh);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const mesh of [...merging]) {
      if (mesh.children.some((c) => !merging.has(c))) { merging.delete(mesh); changed = true; }
    }
  }

  /* ------------------------------ 4. merge ------------------------------- */
  /* Chunks live under one static group whose matrix update is a no-op.  Every
   * frame three.js walks the whole scene calling updateMatrixWorld; with the
   * chunks pulled out of that walk, thousands of nodes are skipped each frame. */
  const group = new THREE.Group();
  group.name = 'batches';
  group.matrixAutoUpdate = false;
  const removeFromParent = new Map();
  const mergedMeshes = new Set();
  for (const b of buckets.values()) {
    const items = b.items.filter((it) => merging.has(it.mesh));
    if (items.length < 2 && !b.force) continue;
    if (!items.length) continue;
    const geometry = mergeItems(items, !!b.vc, !!b.tint);
    const batch = new THREE.Mesh(geometry, b.material);
    batch.name = 'batch';
    batch.castShadow = b.cast;
    batch.receiveShadow = b.recv;
    batch.renderOrder = b.order;
    batch.frustumCulled = true;
    batch.matrixAutoUpdate = false;
    batch.userData.batched = items.length;
    group.add(batch);
    stats.chunks += 1;
    for (const it of items) mergedMeshes.add(it.mesh);
    for (const it of items) {
      const p = it.mesh.parent;
      if (!removeFromParent.has(p)) removeFromParent.set(p, new Set());
      removeFromParent.get(p).add(it.mesh);
    }
  }

  if (group.children.length) {
    root.add(group);
    group.updateMatrixWorld(true);        // settle every chunk's matrixWorld once...
    group.updateMatrixWorld = () => {};   // ...then never recompute it
  }

  /* ------------------------------ 5. remove ------------------------------ */
  for (const [parent, gone] of removeFromParent) {
    // one filter per parent: Object3D.remove is O(n) and parents hold thousands
    parent.children = parent.children.filter((c) => !gone.has(c));
    for (const mesh of gone) {
      mesh.parent = null;
      const refs = (geoRefs.get(mesh.geometry) || 1) - 1;
      geoRefs.set(mesh.geometry, refs);
      if (refs <= 0) mesh.geometry.dispose();
    }
  }
  /* a merged mesh's children (hulls) were merged as well: drop their refs too */

  stats.colourClasses = classMat.size;
  stats.merged = mergedMeshes.size;
  stats.after = stats.before - stats.merged + stats.chunks;
  stats.ms = Math.round(performance.now() - t0);
  return stats;
}

/**
 * Split static `cullInstances` InstancedMeshes into spatial cells.
 *
 * The prop/tree consolidation chunks in *flat* street space, so after the planet
 * bake a "chunk" can be a long strip wrapping a big part of the sphere (bounding
 * radius 190-230 m for a ~1,200-instance mesh).  Such a chunk is always in the
 * frustum and can never be horizon-culled.  Re-bucketing the instances by their
 * final world position gives tight bounds, so only the trees/props that can
 * actually be seen are submitted.  Geometry and material are shared, so the
 * cost is just copying instance matrices.
 */
export function rechunkInstances(root, { cell = 40, exclude = null, minInstances = 24, explodeMax = 8 } = {}) {
  const t0 = performance.now();
  root.updateMatrixWorld(true);
  const found = [];
  const visit = (o) => {
    if (!o.visible) return;
    if (exclude && exclude(o)) return;
    if (o.userData.planetRigid) return;
    if (o.isInstancedMesh) {
      if (o.userData.cullInstances && !o.userData.dynamicInstances && o.matrixAutoUpdate === false
        && !Array.isArray(o.material) && o.count >= minInstances) found.push(o);
      return;
    }
    if (!o.isMesh && o.matrixAutoUpdate !== false && !o.matrix.equals(IDENTITY)) return;
    for (const c of o.children) visit(c);
  };
  for (const c of root.children) visit(c);

  const stats = { meshes: found.length, before: 0, after: 0, exploded: 0, ms: 0 };
  const v = new THREE.Vector3();
  const m = new THREE.Matrix4();
  for (const im of found) {
    const n = im.count;
    const arr = im.instanceMatrix.array;
    const groups = new Map();
    for (let i = 0; i < n; i += 1) {
      m.fromArray(arr, i * 16);
      v.setFromMatrixPosition(m).applyMatrix4(im.matrixWorld);
      const key = `${Math.floor(v.x / cell)},${Math.floor(v.y / cell)},${Math.floor(v.z / cell)}`;
      let g = groups.get(key);
      if (!g) { g = []; groups.set(key, g); }
      g.push(i);
    }
    stats.before += 1;
    if (groups.size < 2) { stats.after += 1; continue; }

    const parent = im.parent;
    for (const idx of groups.values()) {
      /* A chunk with only a few instances costs a whole draw call.  Turn it into
       * plain meshes so the static batcher folds them into the cell's chunks. */
      if (idx.length <= explodeMax && !im.instanceColor) {
        for (const k of idx) {
          const mesh = new THREE.Mesh(im.geometry, im.material);
          mesh.matrix.fromArray(arr, k * 16);
          mesh.matrixAutoUpdate = false;
          mesh.matrixWorld.multiplyMatrices(im.matrixWorld, mesh.matrix);
          mesh.castShadow = im.castShadow;
          mesh.receiveShadow = im.receiveShadow;
          mesh.renderOrder = im.renderOrder;
          mesh.name = im.name ? `${im.name}_i` : '';
          mesh.userData = { ...im.userData };
          delete mesh.userData.cullInstances;
          parent.add(mesh);
        }
        stats.exploded += idx.length;
        continue;
      }
      const nim = new THREE.InstancedMesh(im.geometry, im.material, idx.length);
      for (let k = 0; k < idx.length; k += 1) {
        nim.instanceMatrix.array.set(arr.subarray(idx[k] * 16, idx[k] * 16 + 16), k * 16);
      }
      if (im.instanceColor) {
        nim.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(idx.length * 3), 3);
        for (let k = 0; k < idx.length; k += 1) {
          nim.instanceColor.array.set(im.instanceColor.array.subarray(idx[k] * 3, idx[k] * 3 + 3), k * 3);
        }
      }
      nim.instanceMatrix.needsUpdate = true;
      nim.name = im.name;
      nim.userData = { ...im.userData };
      nim.castShadow = im.castShadow;
      nim.receiveShadow = im.receiveShadow;
      nim.renderOrder = im.renderOrder;
      nim.frustumCulled = true;
      nim.matrixAutoUpdate = false;
      nim.matrix.copy(im.matrix);
      nim.matrixWorld.copy(im.matrixWorld);
      nim.computeBoundingSphere();
      parent.add(nim);
      stats.after += 1;
    }
    parent.remove(im);
  }
  stats.ms = Math.round(performance.now() - t0);
  return stats;
}
