import * as THREE from 'three';
import { PAL } from '../../core/palette.js';
import { cel } from '../../core/toon.js';
import { R, CIRCUMFERENCE } from '../planet.js';
import { coastZ } from './layout.js';

/* ------------------------------------------------------------------ *
 * The road network of the back arc.
 *
 * One `ringRoad` leaves the turnaround at the end of the town's east spur,
 * runs east along z = 53, climbs north to cross the railway at x ~ 343, then
 * runs the whole length of the back arc along the foot of the hills (through
 * the seam at x = +-502.65) and arrives back at the dead end of the street
 * that ran west from the crossing -- so the town, the hamlet, the harbour and
 * the hillside village are one connected loop.  Side streets branch off it:
 * a main street to the harbour that crosses the railway to reach the beach,
 * a promenade along the sand, village streets, and a mountain road.
 *
 * Roads are swept along a Catmull-Rom spline as flat ribbons seated on the
 * analytic ground (`ctx.groundAt`), with exactly the materials the town's own
 * street uses, so the two are the same road.  They are authored in an
 * *unwrapped* longitude `u` (345 .. 930): the bake maps x through sin/cos, so a
 * ribbon may run straight past the +-502.65 seam without being cut; only things
 * that have to be found by position -- colliders, platforms -- use wrapped x.
 * ------------------------------------------------------------------ */

const C = CIRCUMFERENCE;
const HALF = C / 2;
/** Unwrapped longitude -> the flat x a collider must use. */
export const toFlat = (u) => {
  let x = u;
  while (x > HALF) x -= C;
  while (x < -HALF) x += C;
  return x;
};

const sm = (v, a, b) => THREE.MathUtils.smoothstep(v, a, b);

export const RAIL_DECK_TOP = 0.34;
const STEP = 1.5;                // sample spacing along a route (m)

/** The planet's road table.  Points are [u, z]. */
export function routes() {
  const bay = (u) => toFlat(u);
  const prom = [];
  for (let u = 492; u <= 668; u += 22) prom.push([u, coastZ(bay(u)) - 13]);
  const harbourEnd = coastZ(bay(580)) - 13;

  return [
    {
      name: 'ringRoad', width: 6.4, kind: 'highway', walks: false, dash: true,
      pts: [
        [61.5, 53], [110, 53], [170, 53], [240, 53], [296, 53], [318, 51], [333, 41],
        [340, 20], [342.5, 0], [343.5, -9], [350, -15], [390, -17], [460, -16], [540, -17],
        [620, -16], [700, -17], [770, -15], [792, -14], [799, -8], [802.5, 0], [804, 12], [806, 40],
        [812, 72], [826, 90], [850, 94.5], [900, 94.5], [947.8, 94.5],
      ],
      crossings: [{ z: 0 }],
    },
    {
      name: 'harbourMain', width: 6.0, kind: 'street', walks: true, dash: false,
      pts: [[580, -76], [580, -30], [580, -17], [580, -6], [580, 8], [580, harbourEnd]],
      crossings: [{ z: 0 }],
    },
    { name: 'harbourCrossA', width: 5.4, kind: 'street', walks: true, pts: [[534, -36], [626, -36]] },
    { name: 'harbourCrossB', width: 5.4, kind: 'street', walks: true, pts: [[546, -58], [614, -58]] },
    { name: 'promenade', width: 4.2, kind: 'street', walks: false, pts: prom },
    { name: 'hamletMain', width: 5.6, kind: 'street', walks: true, pts: [[395, -17], [395, -66]] },
    { name: 'hamletCross', width: 5.2, kind: 'street', walks: true, pts: [[362, -44], [440, -44]] },
    { name: 'villageMain', width: 5.6, kind: 'street', walks: true, pts: [[762, -15], [762, -68]] },
    { name: 'villageCross', width: 5.2, kind: 'street', walks: true, pts: [[726, -42], [800, -42]] },
    {
      name: 'mountainRoad', width: 5.2, kind: 'street', walks: false,
      pts: [[470, -16], [470, -48], [464, -64], [470, -78]],
    },
  ];
}

/** Places where roads meet: markings and kerbs are suppressed inside the radius. */
export function junctions() {
  const bay = (u) => toFlat(u);
  const pe = coastZ(bay(580)) - 13;
  return [
    { u: 580, z: -16.5, r: 6.2 }, { u: 580, z: -36, r: 5.6 }, { u: 580, z: -58, r: 5.6 },
    { u: 580, z: pe, r: 5.6 }, { u: 395, z: -17, r: 5.6 }, { u: 395, z: -44, r: 5.2 },
    { u: 470, z: -16, r: 5.6 }, { u: 762, z: -15, r: 5.6 }, { u: 762, z: -42, r: 5.2 },
    // level crossings: no kerbs or lines on the ramps
    { u: 343, z: 0, r: 7.2 }, { u: 580, z: 0, r: 7.2 }, { u: 802.5, z: 0, r: 7.2 },
    // the turnaround join
    { u: 61.5, z: 53, r: 3.5 }, { u: 947.8, z: 94.5, r: 3.5 },
  ];
}

let MATS = null;
function mats() {
  if (MATS) return MATS;
  MATS = {
    road: cel({ color: PAL.road, bands: 3, tint: 0x6a608f }),
    line: cel({ color: PAL.lineWhite, bands: 2, tint: 0x8e86ad }),
    walk: cel({ color: PAL.sidewalk, bands: 3, tint: 0x7d74a0 }),
    kerb: cel({ color: PAL.gutter, bands: 3, tint: 0x6f6790, side: THREE.DoubleSide }),
  };
  return MATS;
}

function sample(pts) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([u, z]) => new THREE.Vector3(u, 0, z)), false, 'centripetal');
  const len = curve.getLength();
  const n = Math.max(2, Math.ceil(len / STEP));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = curve.getPointAt(t);
    const tg = curve.getTangentAt(t);
    out.push({ u: p.x, z: p.z, tx: tg.x, tz: tg.z, s: t * len });
  }
  return out;
}

/** A ribbon between lateral offsets a..b (metres from the centre line), lifted by yOff. */
function ribbon(ctx, samples, a, b, yOff, include, bump) {
  const pos = [];
  const idx = [];
  const norm = [];
  const vert = (sm_, off, y) => {
    const cosLat = Math.max(0.5, Math.cos(sm_.z / R));
    const nx = -sm_.tz;
    const nz = sm_.tx;
    const x = sm_.u + (nx * off) / cosLat;
    const z = sm_.z + nz * off;
    pos.push(x, ctx.groundAt(toFlat(x), z) + y + bump(sm_), z);
    norm.push(0, 1, 0);
  };
  let last = -1;
  for (let i = 0; i < samples.length - 1; i++) {
    if (!include(samples[i], i) || !include(samples[i + 1], i + 1)) { last = -1; continue; }
    if (last !== i) {
      vert(samples[i], a, yOff);
      vert(samples[i], b, yOff);
    }
    vert(samples[i + 1], a, yOff);
    vert(samples[i + 1], b, yOff);
    const k = pos.length / 3;
    idx.push(k - 4, k - 3, k - 2, k - 3, k - 1, k - 2);
    last = i + 1;
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setIndex(idx);
  return g;
}

/** A vertical strip (kerb face) at lateral offset `off`, from yLo to yHi. */
function wall(ctx, samples, off, yLo, yHi, include, bump) {
  const pos = [];
  const idx = [];
  const norm = [];
  const at = (sm_, y) => {
    const cosLat = Math.max(0.5, Math.cos(sm_.z / R));
    const x = sm_.u + (-sm_.tz * off) / cosLat;
    const z = sm_.z + sm_.tx * off;
    pos.push(x, ctx.groundAt(toFlat(x), z) + y + bump(sm_), z);
    norm.push(0, 1, 0);
  };
  let last = -1;
  for (let i = 0; i < samples.length - 1; i++) {
    if (!include(samples[i], i) || !include(samples[i + 1], i + 1)) { last = -1; continue; }
    if (last !== i) { at(samples[i], yLo); at(samples[i], yHi); }
    at(samples[i + 1], yLo);
    at(samples[i + 1], yHi);
    const k = pos.length / 3;
    idx.push(k - 4, k - 3, k - 2, k - 3, k - 1, k - 2);
    last = i + 1;
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setIndex(idx);
  return g;
}

function addMesh(ctx, geo, mat, name, receive = true) {
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.receiveShadow = receive;
  m.userData.noOutline = true;
  ctx.add(m);
  return m;
}

/** Build one route.  Returns its sampled centre line (for placing buildings). */
function buildRoute(ctx, route, gaps) {
  const M = mats();
  const samples = sample(route.pts);
  const w = route.width;
  const inGap = (s_) => gaps.some((j) => (s_.u - j.u) ** 2 + (s_.z - j.z) ** 2 < j.r * j.r);

  /* A level crossing raises the carriageway over the railway band, with a ramp
   * on each side: the rails stand 0.42 m proud, so the deck must too. */
  const bump = (s_) => {
    let b = 0;
    for (const cx of route.crossings ?? []) {
      b = Math.max(b, RAIL_DECK_TOP * (1 - sm(Math.abs(s_.z - cx.z), 3.2, 6.2)));
    }
    return b;
  };
  const any = () => true;
  const clear = (s_) => !inGap(s_);

  addMesh(ctx, ribbon(ctx, samples, -w / 2, w / 2, 0.012, any, bump), M.road, `road_${route.name}`);

  // edge lines
  const edgeA = ribbon(ctx, samples, -w / 2 + 0.2, -w / 2 + 0.34, 0.024, clear, bump);
  const edgeB = ribbon(ctx, samples, w / 2 - 0.34, w / 2 - 0.2, 0.024, clear, bump);
  addMesh(ctx, edgeA, M.line, `edge_${route.name}`, false);
  addMesh(ctx, edgeB, M.line, `edge_${route.name}`, false);

  // dashed centre line on highways
  if (route.dash) {
    const dash = (s_, i) => clear(s_) && (i % 5 === 0 || i % 5 === 1 || i % 5 === 2);
    addMesh(ctx, ribbon(ctx, samples, -0.08, 0.08, 0.024, dash, bump), M.line, `dash_${route.name}`, false);
  }

  // kerbed pavement on village streets
  if (route.walks) {
    for (const sgn of [-1, 1]) {
      const o0 = w / 2 + 0.14;
      const lo = sgn < 0 ? -(o0 + 1.55) : o0;
      const hi = sgn < 0 ? -o0 : o0 + 1.55;
      addMesh(ctx, ribbon(ctx, samples, lo, hi, 0.135, clear, () => 0), M.walk, `walk_${route.name}`);
      addMesh(ctx, wall(ctx, samples, sgn * o0, 0.012, 0.135, clear, () => 0), M.kerb, `kerb_${route.name}`, false);
    }
  }

  /* A step up for the player: platforms are what `heightAt` reads.  One per
   * separate crossing (a route can cross the railway more than once). */
  for (const cx of route.crossings ?? []) {
    let lastU = -1e9;
    for (const sm_ of samples) {
      if (Math.abs(sm_.z - cx.z) < 0.9 && Math.abs(sm_.u - lastU) > 8) {
        const x = toFlat(sm_.u);
        ctx.platform({ x0: x - w / 2, x1: x + w / 2, z0: cx.z - 3.2, z1: cx.z + 3.2, top: RAIL_DECK_TOP });
        lastU = sm_.u;
      }
    }
  }
  return samples;
}

export function buildRoads(ctx) {
  const list = routes();
  const gaps = junctions();
  const built = {};
  for (const r of list) built[r.name] = buildRoute(ctx, r, gaps);
  return { built, list };
}
