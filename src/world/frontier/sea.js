import * as THREE from 'three';
import { positionAt, CIRCUMFERENCE } from '../planet.js';
import { seaDepthAt, coastZ, WATER_Y } from './layout.js';

/* ------------------------------------------------------------------ *
 * The sea.
 *
 * One opaque surface, no blending, and nothing per-frame on the CPU but a time
 * uniform.  The look is the lake's, scaled up: flat tones in hard bands rather
 * than a gradient --
 *
 *     shallow   (under ~1 m)   pale blue-green, the silt-through-water tone
 *     mid       (to ~2 m)      the lake's body colour
 *     deep                     the lake's blue-violet
 *
 * -- with three animated details that all live in the fragment shader:
 *
 *   crests   thin pale arcs that drift across the mid/deep water,
 *   foam     a white band at the waterline that breathes in and out,
 *   a swash  a thin line that runs up the beach and fades, over and over.
 *
 * The geometry is built directly in planet space (it is flagged `noBake`), on a
 * grid that widens toward the poles so no triangle is smaller than it needs to
 * be, then cut into ~40 m chunks so the visibility manager can cull whatever is
 * behind the horizon.  The whole ocean is about 8k triangles.
 * ------------------------------------------------------------------ */

const NX = 126;                          // columns at full resolution
const ROW = 7.83;                        // metres between rows (z)
const Z0 = 22;                           // first row; nothing needs water north of this
const Z1 = (Math.PI * 160) / 2;          // the south pole
const CELL = 40;                         // chunk edge for culling

/** Columns in a row: 126 -> 63 -> 21 -> 7 as the longitude lines pinch together. */
const colsAt = (z) => (z < 188 ? 126 : z < 222 ? 63 : z < 244 ? 21 : 7);

function buildGrid() {
  const rows = [];
  for (let z = Z0; z < Z1; z += ROW) rows.push(z);
  rows.push(Z1);

  const pos = [];
  const depth = [];
  const index = [];
  const rowStart = [];
  const half = CIRCUMFERENCE / 2;
  const v = new THREE.Vector3();

  rows.forEach((z, r) => {
    rowStart.push(pos.length / 3);
    const n = colsAt(z);
    for (let j = 0; j <= n; j++) {
      const x = -half + (j / n) * CIRCUMFERENCE;
      positionAt(x, WATER_Y, z, v);
      pos.push(v.x, v.y, v.z);
      depth.push(seaDepthAt(x, z));
    }
  });

  const a = (r, j) => rowStart[r] + j;
  for (let r = 0; r < rows.length - 1; r++) {
    const n0 = colsAt(rows[r]);
    const n1 = colsAt(rows[r + 1]);
    if (n0 === n1) {
      for (let j = 0; j < n0; j++) {
        index.push(a(r, j), a(r + 1, j), a(r, j + 1), a(r, j + 1), a(r + 1, j), a(r + 1, j + 1));
      }
    } else {
      // n0 > n1: the lower (finer) row stitches to the coarser row below it
      const k = n0 / n1;
      const h = Math.floor(k / 2);
      for (let J = 0; J < n1; J++) {
        const c0 = a(r + 1, J);
        const c1 = a(r + 1, J + 1);
        for (let s = 0; s < k; s++) {
          const f0 = a(r, J * k + s);
          const f1 = a(r, J * k + s + 1);
          index.push(f0, s < h ? c0 : c1, f1);
        }
        index.push(a(r, J * k + h), c0, c1);
      }
    }
  }
  return { pos, depth, index };
}

export function buildSea(ctx) {
  const { pos, depth, index } = buildGrid();

  /* Drop triangles that are entirely well inland: they would be hidden by the
   * ground and only cost vertex work. */
  const tris = [];
  for (let i = 0; i < index.length; i += 3) {
    const d0 = depth[index[i]];
    const d1 = depth[index[i + 1]];
    const d2 = depth[index[i + 2]];
    if (d0 < -1.2 && d1 < -1.2 && d2 < -1.2) continue;
    tris.push(index[i], index[i + 1], index[i + 2]);
  }

  /* Cut into chunks by triangle centroid. */
  const groups = new Map();
  for (let i = 0; i < tris.length; i += 3) {
    let cx = 0; let cy = 0; let cz = 0;
    for (let k = 0; k < 3; k++) {
      cx += pos[tris[i + k] * 3]; cy += pos[tris[i + k] * 3 + 1]; cz += pos[tris[i + k] * 3 + 2];
    }
    const key = `${Math.floor(cx / 3 / CELL)},${Math.floor(cy / 3 / CELL)},${Math.floor(cz / 3 / CELL)}`;
    let g = groups.get(key);
    if (!g) { g = []; groups.set(key, g); }
    g.push(tris[i], tris[i + 1], tris[i + 2]);
  }

  const uTime = { value: 0 };
  const mat = new THREE.MeshBasicMaterial({ color: 0x7ba6bd, side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.uniforms.uShallow = { value: new THREE.Color(0x8fd0c8) };
    shader.uniforms.uMid = { value: new THREE.Color(0x6fb0c2) };
    shader.uniforms.uDeep = { value: new THREE.Color(0x5584aa) };
    shader.uniforms.uFoam = { value: new THREE.Color(0xf4fbfb) };
    shader.uniforms.uCrest = { value: new THREE.Color(0xb9e3ea) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDepth;\nvarying float vDepth;\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvDepth = aDepth;\n\tvWPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform vec3 uShallow, uMid, uDeep, uFoam, uCrest;
        varying float vDepth;
        varying vec3 vWPos;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float d = vDepth;
          vec3 p = vWPos;
          vec3 col = uDeep;
          col = mix( col, uMid, step( d, 2.1 ) );
          col = mix( col, uShallow, step( d, 0.95 ) );
          float k  = dot( p, vec3( 0.37, 0.21, 0.29 ) );
          float k2 = dot( p, vec3( -0.23, 0.31, 0.33 ) );
          float cr = sin( k * 1.9 + uTime * 0.7 + sin( k2 * 1.3 ) * 2.2 );
          float crest = smoothstep( 0.90, 0.94, cr ) * step( 0.7, d );
          col = mix( col, uCrest, crest * 0.8 );
          float breathe = 0.06 + 0.045 * sin( uTime * 0.9 + k2 * 0.9 );
          float foam = step( d, breathe );
          float run = fract( uTime * 0.11 + k2 * 0.02 );
          float swash = step( abs( d - ( 0.24 + run * 0.6 ) ), 0.024 ) * ( 1.0 - run );
          col = mix( col, uFoam, max( foam, swash ) );
          diffuseColor.rgb = col;
        }`);
  };
  mat.customProgramCacheKey = () => 'frontierSea';

  let chunks = 0;
  let triCount = 0;
  for (const list of groups.values()) {
    // re-index this chunk's vertices
    const remap = new Map();
    const p = [];
    const dd = [];
    const idx = [];
    for (const vi of list) {
      let m = remap.get(vi);
      if (m === undefined) {
        m = p.length / 3;
        remap.set(vi, m);
        p.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
        dd.push(depth[vi]);
      }
      idx.push(m);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('aDepth', new THREE.Float32BufferAttribute(dd, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.name = 'seaWater';
    m.userData.noBake = true;          // already in planet space
    m.userData.noBatch = true;         // custom shader: keep out of the batcher
    m.userData.noOutline = true;
    m.matrixAutoUpdate = false;        // frozen, so the visibility manager can cull it
    m.frustumCulled = true;
    ctx.add(m);
    chunks += 1;
    triCount += idx.length / 3;
  }

  ctx.update((dt) => { uTime.value += dt; });
  return { chunks, tris: triCount, coastSample: coastZ(580) };
}
