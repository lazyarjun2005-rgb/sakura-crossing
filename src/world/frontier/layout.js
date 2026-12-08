import * as THREE from 'three';
import { PAL } from '../../core/palette.js';
import { rngKit } from '../../core/util.js';
import { groundY } from '../street.js';

/* This module is imported BY planet.js, so it must not import planet.js back
 * (the two would evaluate each other mid-load).  The few pieces of sphere maths
 * it needs are restated here; they are the same formulas. */
const R = 160;
const CIRCUMFERENCE = 2 * Math.PI * R;
const CENTER = new THREE.Vector3(0, -R, 0);
function wrapDelta(a, b) {
  let d = a - b;
  while (d > CIRCUMFERENCE / 2) d -= CIRCUMFERENCE;
  while (d < -CIRCUMFERENCE / 2) d += CIRCUMFERENCE;
  return d;
}
function wrapX(x) {
  const c = CIRCUMFERENCE;
  return ((((x + c / 2) % c) + c) % c) - c / 2;
}
function normalAt(x, z, out = new THREE.Vector3()) {
  const la = x / R;
  const ph = z / R;
  const cp = Math.cos(ph);
  return out.set(Math.sin(la) * cp, Math.cos(la) * cp, Math.sin(ph));
}

/* ------------------------------------------------------------------ *
 * The frontier: everything on the planet that the hand-built town is not.
 *
 * The town, its forest belt and the lake fill about a third of the sphere
 * (flat x in -165..305).  The other ~525 m of longitude -- the "back arc" --
 * and both polar caps used to be bare ground.  This file is the single source
 * of truth for what goes there, as pure functions of flat (x, z), so that the
 * planet mesh, the player's height query, the water, the roads and the
 * settlements all agree without any of them knowing about the others.
 *
 * Geography, west to east round the back of the world (x is longitude):
 *
 *   town  ->  east link road  ->  hamlet  ->  coast road  ->  harbour town
 *         ->  hillside village  ->  west link road  ->  town
 *
 *   north of the railway   land: meadow, farm, village, foothills, then a
 *                           mountain range, then the snowy polar massif
 *   the railway            unchanged: it already circles the planet
 *   south of the railway   beach, a bay with a pier, then open sea out to the
 *                           south pole
 * ------------------------------------------------------------------ */

const sm = (v, a, b) => THREE.MathUtils.smoothstep(v, a, b);
const lerp = THREE.MathUtils.lerp;

/** Longitude of the middle of the back arc. */
export const BACK_X = 580;
/** Absolute beach height, and the water surface 30 cm below it. */
export const BEACH_Y = 0.12;
export const WATER_Y = BEACH_Y - 0.30;
export const SEA_FLOOR = 2.9;
/** Deepest water a person may wade into. */
export const WADE_MAX = 0.95;

/** Signed longitude offset from the middle of the back arc (-C/2..C/2). */
export const backS = (x) => wrapDelta(x, BACK_X);

/** 1 across the back arc, 0 over the home arc, soft in between. */
export function backMask(x) {
  return 1 - sm(Math.abs(backS(x)), 238, 276);
}

/** Z of the waterline at longitude x. */
export function coastZ(x) {
  const s = backS(x);
  const d = Math.abs(s);
  const bay = 18 * Math.exp(-((s / 75) ** 2));
  return 52 - bay + 128 * sm(d, 150, 262)
    + 5.5 * Math.sin(s * 0.047 + 1.3) + 2.8 * Math.sin(s * 0.13) + 1.6 * Math.sin(s * 0.31 + 0.7);
}

/**
 * Height added to `groundY(z)` by the frontier.  It is the beach flattening and
 * the sea basin, nothing else: mountains are separate rigid meshes, so the
 * ground a road is laid on stays almost flat.  Zero over the home arc.
 */
export function frontierHeight(x, z) {
  const c = coastZ(x);
  if (z < c - 30) return 0;
  const flatten = (BEACH_Y - groundY(z)) * sm(z, c - 26, c - 8);
  const dip = -sm(z, c - 8, c + 32) * SEA_FLOOR;
  return flatten + dip;
}

/** How far below the water surface the seabed is at (x, z); <= 0 on land. */
export function seaDepthAt(x, z) {
  if (z < coastZ(x) - 10) return -1;
  return WATER_Y - (groundY(z) + frontierHeight(x, z));
}

/* ------------------------------ mountains ------------------------------ */

/**
 * Deterministic mountain list.  Each is a cone-ish massif seated on the ground
 * as a *rigid* rig, so it keeps its real shape even where the longitude lines
 * pinch together near the poles.
 */
export const MOUNTAINS = (() => {
  const rng = rngKit(7731);
  const list = [];

  /* Where a mountain can be seen from: on a 160 m world the ground horizon from
   * eye height is ~25 m away, so a peak of height h at arc distance d is only
   * visible above the curvature if  h > R * (1 / cos(d / R - 0.146) - 1).
   * That is ~10 m at 80 m away, ~21 m at 100 m, ~34 m at 120 m and ~59 m at
   * 145 m.  So the range sits close to the villages and is tall: a front ridge
   * about 100 m north of the coast road, a taller ridge behind it, and low
   * foothills in between. */
  const ends = (s) => Math.min(1, (214 - Math.abs(s)) / 55);

  /* low foothills nearest the villages */
  for (let i = 0; i < 10; i++) {
    const s = -200 + (i / 9) * 400 + rng.range(-12, 12);
    list.push({
      x: wrapX(BACK_X + s), z: -104 + rng.range(-7, 7),
      r: rng.range(15, 24), h: rng.range(11, 20) * (0.6 + 0.4 * ends(s)),
      seed: 200 + i, kind: 'foothill',
    });
  }
  /* the front ridge */
  for (let i = 0; i < 12; i++) {
    const s = -205 + (i / 11) * 410 + rng.range(-9, 9);
    list.push({
      x: wrapX(BACK_X + s), z: -130 + rng.range(-10, 10),
      r: rng.range(28, 40), h: rng.range(36, 54) * (0.55 + 0.45 * ends(s)),
      seed: 100 + i, kind: 'range',
    });
  }
  /* the tall ridge behind it */
  for (let i = 0; i < 9; i++) {
    const s = -195 + (i / 8) * 390 + rng.range(-14, 14);
    list.push({
      x: wrapX(BACK_X + s), z: -168 + rng.range(-10, 10),
      r: rng.range(34, 48), h: rng.range(58, 78) * (0.55 + 0.45 * ends(s)),
      seed: 150 + i, kind: 'range',
    });
  }
  /* the polar massif: a big peak on the pole and a ring of satellites */
  list.push({ x: 0, z: -R * Math.PI / 2 + 6, r: 52, h: 62, seed: 300, kind: 'polar' });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    // a ring about the pole, expressed as flat coordinates at that latitude
    const ringLat = -R * Math.PI / 2 + 62 + rng.range(-6, 8);
    list.push({
      x: wrapX(Math.sin(a) * 85 / Math.max(0.2, Math.cos(ringLat / R))),
      z: ringLat + Math.cos(a) * 35,
      r: rng.range(26, 36),
      h: rng.range(26, 42),
      seed: 310 + i,
      kind: 'polar',
    });
  }
  /* a small island with a lighthouse, out in the bay */
  list.push({ x: wrapX(BACK_X - 30), z: 126, r: 24, h: 6.6, seed: 400, kind: 'island' });

  /* Keep the land that people use clear: no mountain may overlap a village street
   * end, the shrine or the harbour (flat distance is fine this near the equator). */
  const poi = [[395, -66], [762, -68], [580, -76], [470, -84], [362, -44], [438, -44],
    [728, -42], [800, -42], [534, -36], [626, -36], [548, -58], [612, -58]];
  const kept = list.filter((m) => m.kind === 'polar' || m.kind === 'island'
    || !poi.some(([u, z]) => Math.hypot(wrapDelta(m.x, u > 502.65 ? u - CIRCUMFERENCE : u), m.z - z) < m.r + 12));
  for (const m of kept) {
    m.n = normalAt(m.x, m.z, new THREE.Vector3());
  }
  return kept;
})();

/* ------------------------------ road corridors ------------------------------ */

/**
 * The two stretches of the ring road that run through the home arc's planting:
 * the west leg (x -168..-52, z 94.5, joining the bus-terminal street) and the
 * east leg (x 58..322, z 53, leaving the turnaround).  The old west dead end at
 * z -8 is NOT used: it runs into the tunnel hill.  Anything the tree builders would plant inside is
 * dropped *before* it is planted, so no trunk or collider ever sits in the road.
 */
export function inRoadCorridor(x, z) {
  const w = 5.8;
  if (x > -168 && x < -52 && Math.abs(z - 94.5) < w) return true;     // west leg, south of the town
  if (x > 56 && x < 324 && Math.abs(z - 53) < w) return true;         // east leg
  return false;
}

/* ------------------------------ walkways over water ------------------------------ */

/**
 * Structures a person can walk out on over deep water.  `blockedAt` lets them
 * through; seaside.js builds the actual decks.  `top` is the deck height.
 */
export const PIER = (() => {
  const x = -410;
  const c = coastZ(x);
  return { name: 'pier', x, w: 3.0, z0: c - 12, z1: c + 44, top: 0.46 };
})();
export const BREAKWATER = (() => {
  const x = -345;
  const c = coastZ(x);
  return { name: 'breakwater', x, w: 3.8, z0: c - 10, z1: c + 56, top: 0.62 };
})();
export const WALKWAYS = [PIER, BREAKWATER];

const onWalkway = (x, z) => WALKWAYS.some((w) => Math.abs(x - w.x) < w.w / 2 + 0.3 && z > w.z0 - 0.3 && z < w.z1 + 0.3);

/** Great-circle distance between two flat points, in metres. */
const _n = new THREE.Vector3();
export function sphereDist(x1, z1, x2, z2) {
  normalAt(x1, z1, _n);
  const n2 = normalAt(x2, z2, new THREE.Vector3());
  return R * Math.acos(Math.max(-1, Math.min(1, _n.dot(n2))));
}

/**
 * Height of the mountain surface above the ground at (x, z), 0 where there is
 * none.  The same profile `mountains.js` lofts (rad = (1-t)^1.18, y = h t^0.9),
 * with a 12% wider footprint and 4% extra height so the lobes on the real mesh
 * never poke through it.  Flight uses it as a floor, so you glide over the
 * ranges instead of through them.
 */
export function mountainSurfaceAt(x, z) {
  normalAt(x, z, _n);
  let best = 0;
  for (const m of MOUNTAINS) {
    const cosD = _n.dot(m.n);
    if (cosD < 0.5) continue;
    const rho = R * Math.acos(Math.min(1, cosD));
    const rr = m.r * 1.12;
    if (rho >= rr) continue;
    const t = 1 - (rho / rr) ** (1 / 1.18);
    best = Math.max(best, m.h * 1.04 * t ** 0.9);
  }
  return best;
}

/** Is a person prevented from standing here (deep water, or inside a mountain)? */
export function blockedAt(x, z) {
  if (z > coastZ(x) && seaDepthAt(x, z) > WADE_MAX && !onWalkway(x, z)) {
    // the island is solid ground in the bay
    let onIsland = false;
    for (const m of MOUNTAINS) {
      if (m.kind === 'island' && sphereDist(x, z, m.x, m.z) < m.r * 0.9) { onIsland = true; break; }
    }
    if (!onIsland) return true;
  }
  normalAt(x, z, _n);
  for (const m of MOUNTAINS) {
    if (m.kind === 'island') continue;
    // cheap reject on the dot product before any acos
    const cosD = _n.dot(m.n);
    if (cosD < 0.5) continue;
    if (R * Math.acos(Math.min(1, cosD)) < m.r * 0.9) return true;
  }
  return false;
}

/* ------------------------------- land colour ------------------------------- */

const C = {
  base: new THREE.Color(0xc4c4b6),
  sand: new THREE.Color(PAL.sand),
  wetSand: new THREE.Color(0xc2b08c),
  dune: new THREE.Color(0xc9c48c),
  meadow: new THREE.Color(PAL.hillGrass),
  meadowSun: new THREE.Color(PAL.hillGrassSun),
  meadowDeep: new THREE.Color(PAL.hillGrassDeep),
  bracken: new THREE.Color(PAL.hillBracken),
  moss: new THREE.Color(PAL.hillMoss),
  earth: new THREE.Color(PAL.hillEarth),
  rock: new THREE.Color(PAL.hillRock),
  snow: new THREE.Color(0xf3f0f8),
  seabed: new THREE.Color(0x9aae9e),
  seabedDeep: new THREE.Color(0x7f98a0),
};

const nz = (x, z, f, p = 0) => 0.5 + 0.5 * Math.sin(x * f + Math.sin(z * f * 0.77 + p) * 2.1) * Math.cos(z * f * 0.91 + Math.sin(x * f * 0.63 - p) * 1.7);
const hash = (a, b) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/**
 * Colour of the bare ground at flat (x, z).  `out` is returned.  Home-arc
 * ground keeps the original pale tone so the town does not change at all.
 */
export function landColor(x, z, out = new THREE.Color()) {
  const c = coastZ(x);
  const back = backMask(x);
  const northCap = sm(-z, 186, 204);
  const south = sm(z, c - 40, c - 20);
  const paint = Math.max(back, northCap, south * (1 - sm(-z, 0, 1)));
  if (paint <= 0.001) return out.copy(C.base);

  const n1 = nz(x, z, 0.043);
  const n2 = nz(x + 91, z - 37, 0.11, 1.3);
  const n3 = nz(x - 53, z + 17, 0.27, 2.1);
  const jitter = (hash(Math.floor(x / 2.6), Math.floor(z / 2.6)) - 0.5) * 0.07;

  // inland meadow
  out.copy(C.meadow).lerp(C.meadowSun, sm(n1, 0.35, 0.75));
  out.lerp(C.meadowDeep, sm(n2, 0.62, 0.9) * 0.7);
  out.lerp(C.bracken, sm(n3, 0.72, 0.92) * 0.55);

  // up into the foothills and the polar cap
  const rise = sm(-z, 100, 150);
  out.lerp(C.moss, rise * 0.35);
  out.lerp(C.earth, sm(-z, 150, 184) * 0.6);
  out.lerp(C.rock, sm(-z, 176, 208) * 0.8);
  out.lerp(C.snow, sm(-z, 214, 236));

  // beach and sea
  const dz = z - c;
  if (z > c - 26) {
    const dune = sm(dz, -26, -17) * (1 - sm(dz, -15, -9));   // dune grass fringe
    out.lerp(C.dune, dune * 0.8);
    const sand = sm(dz, -17, -11) * (1 - sm(dz, 14, 30));
    out.lerp(C.sand, sand);
    out.lerp(C.wetSand, (1 - Math.min(1, Math.abs(dz + 1) / 4)) * 0.8);
    const sea = sm(dz, 4, 18);
    out.lerp(C.seabed, sea);
    out.lerp(C.seabedDeep, sm(dz, 20, 40));
  }

  out.r = THREE.MathUtils.clamp(out.r * (1 + jitter), 0, 1);
  out.g = THREE.MathUtils.clamp(out.g * (1 + jitter), 0, 1);
  out.b = THREE.MathUtils.clamp(out.b * (1 + jitter), 0, 1);
  return out.lerp(C.base, 0).lerp(C.base, 1 - paint);
}

/** Frontier ground influence at (x, z): 1 where the sphere should hug the surface. */
export function frontierActive(x, z) {
  const c = coastZ(x);
  const a = Math.max(backMask(x), sm(-z, 186, 204), sm(z, c - 34, c - 24));
  return a * sm(Math.abs(z), 8, 14);        // never near the railway trough
}

export { CENTER, CIRCUMFERENCE, wrapX, wrapDelta };
