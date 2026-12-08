import * as THREE from 'three';
import { PAL } from '../../core/palette.js';
import { cel, flat } from '../../core/toon.js';
import { box, cyl, rngKit, shadowify } from '../../core/util.js';
import {
  PIER, BREAKWATER, WATER_Y, coastZ,
} from './layout.js';

/* ------------------------------------------------------------------ *
 * The seaside: a pier you can walk out on, a breakwater with a lighthouse
 * you can switch on, boats at anchor, beach parasols and promenade lamps.
 *
 * Everything static is built from boxes and short cylinders in the world's own
 * cel materials, and goes through the same batching as the town.  The things
 * that move -- the boats bobbing, the lighthouse beam -- are rigid rigs, so the
 * bake places them without bending them and the batcher leaves them alone.
 * ------------------------------------------------------------------ */

const W = {};
function mats() {
  if (W.wood) return W;
  W.wood = cel({ color: 0xb59470, bands: 3, tint: 0x6f6790 });
  W.woodDark = cel({ color: 0x8c6f52, bands: 3, tint: 0x5c5680 });
  W.concrete = cel({ color: PAL.concrete, bands: 3, tint: 0x6f6790 });
  W.concreteMid = cel({ color: PAL.concreteMid, bands: 3, tint: 0x6a6288 });
  W.white = cel({ color: PAL.wallWhite, bands: 3, tint: 0x6f6790 });
  W.red = cel({ color: PAL.red, bands: 3, tint: 0x7a4060 });
  W.metal = cel({ color: PAL.metalDark, bands: 3, tint: 0x5c5680 });
  W.rope = cel({ color: 0xcfc3a4, bands: 2, tint: 0x6f6790 });
  W.lampHead = cel({ color: 0xfff1c9, emissive: 0xffd98a, emissiveIntensity: 0.55, bands: 2, tint: 0x8e86ad });
  W.glass = cel({ color: 0x9fd4dc, bands: 2, tint: 0x6f7ea8 });
  W.towel = [0xe8a9a0, 0x9fc7e0, 0xf1d89a, 0xb7d6a3].map((c) => cel({ color: c, bands: 2, tint: 0x6f6790 }));
  W.canopy = [PAL.red, 0xf2efe6, 0x4f86c6, 0xf0c64a].map((c) => cel({ color: c, bands: 3, tint: 0x6f5680 }));
  return W;
}

/* --------------------------------- the pier --------------------------------- */

function buildPier(ctx, occ) {
  const M = mats();
  const p = PIER;
  const L = p.z1 - p.z0;
  const zc = (p.z0 + p.z1) / 2;
  const top = p.top;

  const g = new THREE.Group();
  g.name = 'pier';
  // deck, with plank seams
  const deck = box(p.w, 0.16, L, M.wood, p.x, top - 0.08, zc);
  deck.receiveShadow = true;
  g.add(deck);
  for (let z = p.z0 + 0.9; z < p.z1; z += 0.9) {
    g.add(box(p.w, 0.02, 0.05, M.woodDark, p.x, top + 0.005, z));
  }
  // piles and cross-beams
  for (let z = p.z0 + 5; z <= p.z1 - 0.5; z += 4) {
    for (const s of [-1, 1]) {
      const bottom = -3.4;
      g.add(cyl(0.17, 0.2, top - bottom - 0.1, 6, M.woodDark, p.x + s * (p.w / 2 - 0.25), (top + bottom) / 2 - 0.1, z));
    }
    g.add(box(p.w + 0.1, 0.14, 0.2, M.woodDark, p.x, top - 0.24, z));
  }
  // rails: posts every 2 m and two rails, both sides and the far end
  for (const s of [-1, 1]) {
    const x = p.x + s * (p.w / 2 - 0.06);
    g.add(box(0.07, 0.07, L - 3, M.wood, x, top + 0.95, zc + 1.5));
    g.add(box(0.05, 0.05, L - 3, M.wood, x, top + 0.55, zc + 1.5));
    for (let z = p.z0 + 3; z < p.z1; z += 2) g.add(box(0.1, 1.0, 0.1, M.woodDark, x, top + 0.5, z));
  }
  g.add(box(p.w, 0.07, 0.07, M.wood, p.x, top + 0.95, p.z1 - 0.1));
  // the head: a bench, bollards, a lamp and a ring buoy
  const hz = p.z1 - 1.6;
  g.add(box(1.6, 0.06, 0.4, M.wood, p.x, top + 0.45, hz));
  g.add(box(0.08, 0.45, 0.35, M.woodDark, p.x - 0.7, top + 0.22, hz));
  g.add(box(0.08, 0.45, 0.35, M.woodDark, p.x + 0.7, top + 0.22, hz));
  for (const s of [-1, 1]) g.add(cyl(0.12, 0.14, 0.4, 8, M.metal, p.x + s * 1.2, top + 0.2, p.z1 - 0.5));
  const buoy = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.07, 6, 12), M.red);
  buoy.position.set(p.x + 1.38, top + 0.78, p.z1 - 3);
  buoy.rotation.y = Math.PI / 2;
  g.add(buoy);
  shadowify(g, true, true);
  ctx.add(g);

  // walking surface: two steps up from the sand, then the deck
  ctx.platform({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, z0: p.z0 - 1.5, z1: p.z0, top: 0.29 });
  ctx.platform({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, z0: p.z0, z1: p.z1, top });
  // rails stop you stepping off the sides and the end
  const railTop = top + 1.0;
  ctx.collide(p.x - p.w / 2 - 0.1, p.z0 + 2.4, p.x - p.w / 2 + 0.02, p.z1, railTop);
  ctx.collide(p.x + p.w / 2 - 0.02, p.z0 + 2.4, p.x + p.w / 2 + 0.1, p.z1, railTop);
  ctx.collide(p.x - p.w / 2, p.z1 - 0.12, p.x + p.w / 2, p.z1 + 0.1, railTop);
  occ.addRect(p.x, zc, p.w + 2, L + 2);
}

/* ------------------------- the breakwater and lighthouse ------------------------- */

function buildBreakwater(ctx, occ) {
  const M = mats();
  const b = BREAKWATER;
  const L = b.z1 - b.z0;
  const zc = (b.z0 + b.z1) / 2;
  const top = b.top;

  const g = new THREE.Group();
  g.name = 'breakwater';
  // a stone mole: a concrete core with a block course on each side
  const core = box(b.w, 2.2, L, M.concreteMid, b.x, top - 1.1, zc);
  core.receiveShadow = true;
  g.add(core);
  g.add(box(b.w + 0.6, 0.3, L, M.concrete, b.x, top - 0.15, zc));
  for (let z = b.z0 + 1; z < b.z1; z += 1.6) {
    for (const s of [-1, 1]) g.add(box(0.7, 0.5, 1.2, M.concrete, b.x + s * (b.w / 2 + 0.6), top - 1.4, z));
  }
  // toe blocks below the waterline, so it does not look hovering
  g.add(box(b.w + 3.2, 1.6, L, M.concreteMid, b.x, WATER_Y - 1.4, zc));
  shadowify(g, true, true);
  ctx.add(g);
  ctx.platform({ x0: b.x - b.w / 2, x1: b.x + b.w / 2, z0: b.z0 - 1.5, z1: b.z0, top: 0.32 });
  ctx.platform({ x0: b.x - b.w / 2, x1: b.x + b.w / 2, z0: b.z0, z1: b.z1, top });
  ctx.collide(b.x - b.w / 2 - 0.3, b.z1 - 0.1, b.x + b.w / 2 + 0.3, b.z1 + 0.3, top + 1);
  // a low wall along the open side
  ctx.collide(b.x - b.w / 2 - 0.3, b.z0 + 2, b.x - b.w / 2 - 0.12, b.z1, top + 1);
  ctx.collide(b.x + b.w / 2 + 0.12, b.z0 + 2, b.x + b.w / 2 + 0.3, b.z1, top + 1);
  occ.addRect(b.x, zc, b.w + 4, L + 4);

  /* ------------------------------ the lighthouse ------------------------------ */
  const lh = new THREE.Group();
  lh.name = 'lighthouse';
  lh.userData.planetRigid = true;
  const lx = b.x;
  const lz = b.z1 - 2.6;
  const baseY = top + 0.02;
  const bands = [M.white, M.red, M.white, M.red];
  for (let i = 0; i < 4; i++) {
    const r0 = 1.55 - i * 0.14;
    const r1 = 1.55 - (i + 1) * 0.14;
    lh.add(cyl(r1, r0, 2.6, 10, bands[i], 0, baseY + 1.3 + i * 2.6, 0));
  }
  lh.add(cyl(1.75, 1.7, 0.2, 10, M.concrete, 0, baseY + 10.5, 0));            // gallery
  for (let a = 0; a < 10; a++) {
    const ang = (a / 10) * Math.PI * 2;
    lh.add(box(0.05, 0.7, 0.05, M.metal, Math.cos(ang) * 1.68, baseY + 10.95, Math.sin(ang) * 1.68));
  }
  const lamp = cyl(0.78, 0.78, 1.25, 10, M.glass, 0, baseY + 11.2, 0);
  lh.add(lamp);
  const core2 = cyl(0.3, 0.3, 0.9, 8, M.lampHead, 0, baseY + 11.2, 0);
  lh.add(core2);
  lh.add(new THREE.Mesh(new THREE.ConeGeometry(1.05, 0.95, 10), M.red).translateY(baseY + 12.3));
  lh.add(box(0.7, 1.7, 0.1, M.metal, 0, baseY + 0.85, 1.52));                 // door
  shadowify(lh, true, true);

  // the beam: a flat wedge that sweeps round while the lamp is on
  const beamGeo = new THREE.PlaneGeometry(26, 2.4);
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.translate(13, 0, 0);
  const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({
    color: 0xfff1b8, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false,
  }));
  beam.position.y = baseY + 11.2;
  beam.visible = false;
  beam.userData.noOutline = true;
  lh.add(beam);

  const hit = box(3.2, 5.0, 3.2, flat({ color: 0xff0000, cache: false }), 0, baseY + 2.5, 0);
  hit.visible = false;
  lh.add(hit);

  lh.position.set(lx, 0, lz);
  lh.position.y = 0;
  ctx.add(lh);
  ctx.collide(lx - 1.7, lz - 1.7, lx + 1.7, lz + 1.7, top + 12);

  let on = false;
  let angle = 0;
  const baseIntensity = M.lampHead.emissiveIntensity;
  ctx.interact({
    hitbox: hit,
    label: '灯台  ·  switch the lamp',
    action: () => {
      on = !on;
      beam.visible = on;
      M.lampHead.emissiveIntensity = on ? 1.6 : baseIntensity;
    },
  });
  ctx.update((dt) => {
    if (!on) return;
    angle += dt * 0.9;
    beam.rotation.y = angle;
  });
  occ.addCircle(lx, lz, 3);
}

/* ---------------------------------- boats ---------------------------------- */

/** A faceted hull lofted from cross-sections, painted by vertex colour. */
function hullGeometry(len, beamW, depth, topCol, bottomCol, bandCol) {
  const sections = 9;
  const pos = [];
  const col = [];
  const prof = (t) => {
    const u = t * 2 - 1;
    const wTop = beamW * (1 - Math.pow(Math.abs(u), 3.2)) * (t > 0.5 ? 1 : 0.95);
    const rise = t > 0.84 ? (t - 0.84) * 1.5 : 0;           // the bow lifts
    return { w: Math.max(0.02, wTop), y: rise, d: depth * (1 - Math.pow(Math.abs(u), 2.2) * 0.55) };
  };
  const ring = [];
  for (let i = 0; i <= sections; i++) {
    const t = i / sections;
    const { w, y, d } = prof(t);
    const x = (t - 0.5) * len;
    ring.push([
      [x, y, -w], [x, y - d * 0.55, -w * 0.78], [x, y - d, 0], [x, y - d * 0.55, w * 0.78], [x, y, w],
    ]);
  }
  const c = new THREE.Color();
  const tri = (a, b, d, cc) => {
    pos.push(...a, ...b, ...d);
    c.set(cc);
    for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
  };
  for (let i = 0; i < sections; i++) {
    for (let k = 0; k < 4; k++) {
      const a = ring[i][k];
      const b = ring[i][k + 1];
      const a2 = ring[i + 1][k];
      const b2 = ring[i + 1][k + 1];
      const colour = k === 1 || k === 2 ? bottomCol : topCol;
      tri(a, a2, b, colour);
      tri(b, a2, b2, colour);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function buildBoats(ctx, occ) {
  const M = mats();
  const rng = rngKit(8181);
  const hullMat = cel({ color: 0xffffff, vertexColors: true, bands: 3, tint: 0x6f6790, flat: true, side: THREE.DoubleSide });
  const boats = [];
  const berths = [
    { x: PIER.x + 3.4, z: PIER.z0 + 20, ry: Math.PI / 2 },
    { x: PIER.x - 3.6, z: PIER.z0 + 28, ry: Math.PI / 2 + 0.06 },
    { x: PIER.x + 3.3, z: PIER.z0 + 36, ry: Math.PI / 2 - 0.05 },
    { x: -455, z: coastZ(-455) + 26, ry: 0.5 },
    { x: -472, z: coastZ(-472) + 40, ry: -0.3 },
    { x: -385, z: coastZ(-385) + 30, ry: 1.2 },
  ];
  const palettes = [
    [0xf4f1ea, 0x3d6fb3, 0xd94f4f], [0xf4f1ea, 0xd94f4f, 0x2f4f87], [0xf1d37a, 0x4f86c6, 0xf4f1ea],
    [0xf4f1ea, 0x2f8f83, 0xd94f4f],
  ];
  berths.forEach((b, i) => {
    const pal = palettes[i % palettes.length];
    const len = 5.6 + rng.range(0, 2.4);
    const g = new THREE.Group();
    g.name = 'boat';
    g.userData.planetRigid = true;
    const inner = new THREE.Group();
    const hull = new THREE.Mesh(hullGeometry(len, 1.15, 0.7, pal[0], pal[1], pal[2]), hullMat);
    inner.add(hull);
    // cabin and wheelhouse
    inner.add(box(1.8, 0.8, 1.35, M.white, -len * 0.12, 0.55, 0));
    inner.add(box(1.9, 0.08, 1.45, pal[2] === 0xd94f4f ? M.red : M.white, -len * 0.12, 0.98, 0));
    inner.add(box(0.05, 0.38, 1.2, M.glass, -len * 0.12 + 0.93, 0.62, 0));
    inner.add(cyl(0.04, 0.05, 1.7, 6, M.metal, -len * 0.12, 1.8, 0));
    inner.add(box(0.5, 0.06, 0.06, M.metal, -len * 0.12, 2.3, 0));
    shadowify(inner, true, true);
    g.add(inner);
    g.position.set(b.x, WATER_Y + 0.12, b.z);
    g.rotation.y = b.ry;
    ctx.add(g);
    boats.push({ inner, phase: rng.range(0, 6.28), speed: rng.range(0.6, 1.0) });
    occ.addCircle(b.x, b.z, len / 2 + 1);
  });
  let t = 0;
  ctx.update((dt) => {
    t += dt;
    for (const b of boats) {
      b.inner.position.y = Math.sin(t * b.speed + b.phase) * 0.055;
      b.inner.rotation.z = Math.sin(t * b.speed * 0.8 + b.phase * 1.7) * 0.022;
      b.inner.rotation.x = Math.sin(t * b.speed * 0.6 + b.phase) * 0.014;
    }
  });
  return boats.length;
}

/* ------------------------- beach: parasols and lamps ------------------------- */

function buildBeach(ctx, occ) {
  const M = mats();
  const rng = rngKit(9292);
  let n = 0;
  for (let i = 0; i < 17; i++) {
    const x = -425 + (i - 8) * 8.6 + rng.range(-2, 2);
    // keep the pier and the breakwater clear
    if (Math.abs(x - PIER.x) < 5 || Math.abs(x - BREAKWATER.x) < 7) continue;
    const c = coastZ(x);
    const z = c - 6.5 + rng.range(-2.2, 1.0);
    if (!occ.free(x, z, 1.8)) continue;
    const y = ctx.groundAt(x, z);
    const g = new THREE.Group();
    const col = M.canopy[i % M.canopy.length];
    g.add(cyl(0.035, 0.04, 2.3, 6, M.metal, 0, 1.15, 0));
    const top = new THREE.Mesh(new THREE.ConeGeometry(1.35, 0.52, 8), col);
    top.position.set(0, 2.35, 0);
    g.add(top);
    g.add(box(1.7, 0.03, 0.85, M.towel[i % M.towel.length], 0.1, 0.02, 0.9));
    if (i % 3 === 0) {
      g.add(box(0.5, 0.05, 1.1, M.wood, -0.8, 0.28, 0.5));
    }
    g.position.set(x, y, z);
    g.rotation.y = rng.range(0, 6.28);
    shadowify(g, true, true);
    ctx.add(g);
    occ.addCircle(x, z, 1.6);
    n++;
  }
  return n;
}

/** Promenade and harbour-street lamps: a pole, an arm and a warm lantern (emissive: it lights at night). */
function buildLamps(ctx, occ, roads) {
  const M = mats();
  let n = 0;
  const lamp = (x, z, ry) => {
    if (!occ.free(x, z, 0.5)) return;
    const y = ctx.groundAt(x, z);
    const g = new THREE.Group();
    g.add(cyl(0.05, 0.08, 3.6, 6, M.metal, 0, 1.8, 0));
    g.add(box(0.8, 0.05, 0.05, M.metal, 0.4, 3.55, 0));
    g.add(new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), M.lampHead).translateX(0.78).translateY(3.46));
    g.position.set(x, y, z);
    g.rotation.y = ry;
    shadowify(g, true, false);
    ctx.add(g);
    n++;
  };
  const prom = roads.built.promenade;
  if (prom) {
    for (let i = 4; i < prom.length; i += 14) {
      const s = prom[i];
      const x = s.u > 502.65 ? s.u - 1005.31 : s.u;
      lamp(x, s.z - 2.9, Math.PI);          // landward side, arm reaching over the path
      occ.addCircle(x, s.z - 2.9, 0.5);
    }
  }
  const main = roads.built.harbourMain;
  if (main) {
    for (let i = 3; i < main.length; i += 17) {
      const s = main[i];
      if (Math.abs(s.z) < 9 || s.z > -19 && s.z < -14) continue;
      const x = (s.u > 502.65 ? s.u - 1005.31 : s.u) + 3.9;
      lamp(x, s.z, Math.PI);
    }
  }
  return n;
}

export function buildSeaside(ctx, occ, roads) {
  buildPier(ctx, occ);
  buildBreakwater(ctx, occ);
  return {
    boats: buildBoats(ctx, occ),
    parasols: buildBeach(ctx, occ),
    lamps: buildLamps(ctx, occ, roads),
  };
}
