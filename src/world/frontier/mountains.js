import * as THREE from 'three';
import { PAL } from '../../core/palette.js';
import { cel } from '../../core/toon.js';
import { rngKit } from '../../core/util.js';
import { R } from '../planet.js';
import { MOUNTAINS } from './layout.js';
import { buildCedar } from '../trees.js';

/* ------------------------------------------------------------------ *
 * Mountains.
 *
 * Each one is a faceted massif -- a ring-lofted cone with lobed flanks, flat
 * shaded, one colour per face by height: forest, moss, earth, rock and (on the
 * big ones) snow.  That is the same recipe as the back hills (`hills.js`) but
 * cheap: ~110-190 triangles each, no textures, no per-frame cost.
 *
 * Two things are not obvious:
 *
 *  - **They are seated on the sphere, not on a plane.**  The world has a 160 m
 *    radius, so a flat cone 40 m across would float 5 m above the ground at its
 *    rim.  Every vertex is placed at a surface distance and bearing from the
 *    rig origin and lifted along the local normal, in the rig's own frame.
 *  - **They are rigid rigs.**  Near the poles the longitude lines pinch together,
 *    and bending a flat mesh there squeezes it to a needle.  A rig is re-seated
 *    by the bake without bending, so a polar peak keeps its true shape.
 *
 * `mergeStatic` lets the batcher fold them into the world chunks afterwards, so
 * they are culled by the horizon like everything else.
 * ------------------------------------------------------------------ */

const C = {
  forest: new THREE.Color(0x5f8a69),
  forestHi: new THREE.Color(PAL.hillGrassDeep),
  moss: new THREE.Color(PAL.hillMoss),
  bracken: new THREE.Color(PAL.hillBracken),
  earth: new THREE.Color(PAL.hillEarth),
  rock: new THREE.Color(PAL.hillRock),
  rockDark: new THREE.Color(0x9b95a6),
  snow: new THREE.Color(0xf4f1f9),
  sand: new THREE.Color(PAL.sand),
  grass: new THREE.Color(PAL.hillGrass),
};

/** Point at surface distance `rho`, bearing `a`, lifted `y` along the local normal (rig frame). */
function onSphere(rho, a, y, out) {
  const th = rho / R;
  const st = Math.sin(th);
  const ct = Math.cos(th);
  const nx = st * Math.cos(a);
  const nz = st * Math.sin(a);
  // sphere centre sits R below the rig origin
  out.set(R * nx + y * nx, R * ct - R + y * ct, R * nz + y * nz);
  return out;
}

function faceColour(m, t, rng, out) {
  const jitter = 1 + rng.range(-0.045, 0.045);
  if (m.kind === 'island') {
    out.copy(t < 0.4 ? C.sand : C.grass);
  } else if (m.kind === 'foothill') {
    out.copy(t < 0.55 ? C.forestHi : C.moss).lerp(C.bracken, t > 0.7 ? 0.5 : 0);
  } else {
    const snowLine = m.kind === 'polar' ? 0.42 : m.h > 33 ? 0.74 : 1.1;
    if (t < 0.22) out.copy(C.forest);
    else if (t < 0.4) out.copy(C.forestHi).lerp(C.moss, (t - 0.22) / 0.18);
    else if (t < 0.58) out.copy(C.moss).lerp(C.earth, (t - 0.4) / 0.18);
    else out.copy(C.earth).lerp(rng.chance(0.4) ? C.rockDark : C.rock, Math.min(1, (t - 0.58) / 0.14));
    if (t > snowLine) out.lerp(C.snow, Math.min(1, (t - snowLine) / 0.07));
  }
  out.r = Math.min(1, out.r * jitter);
  out.g = Math.min(1, out.g * jitter);
  out.b = Math.min(1, out.b * jitter);
  return out;
}

const PROFILE_P = 1.18;   // flank concavity
const PROFILE_Q = 0.9;

/** Radius fraction and height at parameter t (0 base .. 1 summit). */
const radAt = (t) => (1 - t) ** PROFILE_P;
const yAt = (t, h) => h * t ** PROFILE_Q;

function massif(m) {
  const rng = rngKit(m.seed);
  const small = m.kind === 'foothill' || m.kind === 'island';
  const SEG = m.kind === 'island' ? 12 : small ? 9 : 11;
  const RINGS = small ? 4 : 6;
  const ph1 = rng.range(0, 6.28);
  const ph2 = rng.range(0, 6.28);
  const lobe = small ? 0.1 : 0.17;

  // rows: skirt below ground, base, then rings up to (but not including) the apex
  const rows = [];
  rows.push({ t: 0, y: -3.2, rad: 1.0 });
  for (let k = 0; k < RINGS; k++) {
    const t = k / RINGS;
    rows.push({ t, y: yAt(t, m.h), rad: radAt(t) });
  }
  const pts = [];
  const v = new THREE.Vector3();
  rows.forEach((row, ri) => {
    const ring = [];
    for (let s = 0; s < SEG; s++) {
      const a = (s / SEG) * Math.PI * 2;
      const shape = 1 + lobe * Math.sin(a * 3 + ph1 + row.t * 2) + lobe * 0.5 * Math.sin(a * 5 + ph2 - row.t * 3);
      const jit = ri === 0 ? 1 : 1 + rng.range(-0.07, 0.07);
      const rho = m.r * row.rad * shape * jit;
      const y = row.y + (ri > 0 ? rng.range(-0.04, 0.04) * m.h : 0);
      onSphere(rho, a + rng.range(-0.05, 0.05), y, v);
      ring.push(v.clone());
    }
    pts.push(ring);
  });
  const apex = onSphere(m.r * 0.03 * rng.range(-1, 1), rng.range(0, 6.28), m.h, new THREE.Vector3());

  const pos = [];
  const col = [];
  const c = new THREE.Color();
  const tri = (a, b, d, t) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z);
    faceColour(m, t, rng, c);
    for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
  };
  for (let r = 0; r < pts.length - 1; r++) {
    const t = (rows[r].t + rows[r + 1].t) / 2 + 0.04;
    for (let s = 0; s < SEG; s++) {
      const s2 = (s + 1) % SEG;
      // outward-facing winding
      tri(pts[r][s], pts[r + 1][s], pts[r][s2], rows[r + 1].t > 0 ? t : 0.0);
      tri(pts[r][s2], pts[r + 1][s], pts[r + 1][s2], rows[r + 1].t > 0 ? t : 0.0);
    }
  }
  const top = pts[pts.length - 1];
  const tTop = (rows[rows.length - 1].t + 1) / 2;
  for (let s = 0; s < SEG; s++) tri(top[s], apex, top[(s + 1) % SEG], tTop);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export function buildMountains(ctx) {
  const mat = cel({ color: 0xffffff, vertexColors: true, bands: 3, tint: 0x6a5f8e, flat: true });
  let tris = 0;
  const cedar = [];

  for (const m of MOUNTAINS) {
    const g = new THREE.Group();
    g.name = `mountain_${m.kind}`;
    const mesh = new THREE.Mesh(massif(m), mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.noOutline = true;
    g.add(mesh);
    g.position.set(m.x, ctx.groundAt(m.x, m.z), m.z);
    g.userData.planetRigid = true;
    g.userData.mergeStatic = true;
    ctx.add(g);
    tris += mesh.geometry.attributes.position.count / 3;

    /* A conifer plantation on the lower flanks of the range and the foothills. */
    if (m.kind === 'range' || m.kind === 'foothill') {
      const rng = rngKit(m.seed + 17);
      const lat = Math.cos(m.z / R);
      const count = Math.round(THREE.MathUtils.clamp((m.r * m.h) / 30, 10, 46));
      const limit = m.kind === 'foothill' ? 0.72 : 0.46;
      for (let i = 0; i < count; i++) {
        const rho = m.r * Math.sqrt(rng.range(0.04, 0.92));
        const t = 1 - (rho / m.r) ** (1 / PROFILE_P);
        if (t > limit) continue;
        const a = rng.range(0, Math.PI * 2);
        const x = m.x + (Math.cos(a) * rho) / Math.max(0.3, lat);
        const z = m.z + Math.sin(a) * rho;
        cedar.push({
          x, z,
          y: ctx.groundAt(x, z) + yAt(Math.max(0, t), m.h) * 0.97 - 0.2,
          scale: rng.range(1.0, 1.7) * (m.kind === 'foothill' ? 0.85 : 1),
          seed: m.seed * 31 + i,
          lean: rng.range(0, 0.05),
          collide: false,
        });
      }
    }
  }
  if (cedar.length) buildCedar(ctx, cedar);
  return { mountains: MOUNTAINS.length, tris, trees: cedar.length };
}
