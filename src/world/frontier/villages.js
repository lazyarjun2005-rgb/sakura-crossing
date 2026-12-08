import * as THREE from 'three';
import { rngKit } from '../../core/util.js';
import { PAL } from '../../core/palette.js';
import { cel } from '../../core/toon.js';
import { box } from '../../core/util.js';
import { R } from '../planet.js';
import { makeHouse } from '../buildings.js';
import { makeShop } from '../shops.js';
import { addVending } from '../vending.js';
import { parkVehicle, makeBusStop } from '../vehicles.js';
import {
  makePostBox, makeBench, makeBicycle, makeBins, makePlanter, makeNoticeBoard, makeShrine,
  makeSignPost, makeBikeRack,
} from '../props.js';
import { toFlat } from './roads.js';
import { coastZ } from './layout.js';

/* ------------------------------------------------------------------ *
 * Settlements.
 *
 * Three small towns and a scatter of farmsteads along the ring road, all made
 * from the same parts as the original town -- `makeHouse`, `makeShop`, the
 * vending machine, parked cars, bus stops, post boxes -- so they look and
 * behave like it: every building has a collider, every vending machine
 * dispenses a can, every street is kerbed and lit.
 *
 *   East hamlet      houses on a crossroads            u 362 .. 440
 *   Harbour town     a shopping street down to the sea  u 534 .. 626
 *   Hillside village houses climbing toward the range   u 726 .. 800
 *
 * Lots are laid out along axis-aligned streets (the house generator faces
 * along an axis), both sides, skipping the mouths of cross streets.
 * ------------------------------------------------------------------ */

const SHOP_KINDS = ['bakery', 'ramen', 'hana', 'wagashi', 'bento', 'kosho', 'record', 'yakkyoku',
  'laundry', 'denki', 'kokuya', 'sozai', 'cleaning', 'bunbo'];
const CAR_KINDS = ['kei', 'hatch', 'kei', 'sedan', 'wagon', 'keivan', 'minivan', 'hatch'];

/** Street definitions.  `at` is u (ns) or z (ew); `cuts` are cross-street mouths along the axis. */
function streets() {
  return [
    // East hamlet
    { id: 'hamletMain', area: 'hamlet', axis: 'ns', at: 395, from: -22, to: -66, width: 5.6, walks: true,
      cuts: [{ at: -44, half: 4.8 }], style: 'houses' },
    { id: 'hamletCross', area: 'hamlet', axis: 'ew', at: -44, from: 364, to: 438, width: 5.2, walks: true,
      cuts: [{ at: 395, half: 4.8 }], style: 'houses' },
    // Hillside village
    { id: 'villageMain', area: 'village', axis: 'ns', at: 762, from: -20, to: -68, width: 5.6, walks: true,
      cuts: [{ at: -42, half: 4.8 }], style: 'houses' },
    { id: 'villageCross', area: 'village', axis: 'ew', at: -42, from: 728, to: 798, width: 5.2, walks: true,
      cuts: [{ at: 762, half: 4.8 }], style: 'houses' },
    // Harbour town: shops on the main street, houses behind
    { id: 'harbourMain', area: 'harbour', axis: 'ns', at: 580, from: -22, to: -74, width: 6.0, walks: true,
      cuts: [{ at: -36, half: 4.6 }, { at: -58, half: 4.6 }], style: 'shops' },
    { id: 'harbourA', area: 'harbour', axis: 'ew', at: -36, from: 536, to: 624, width: 5.4, walks: true,
      cuts: [{ at: 580, half: 5.0 }], style: 'shops' },
    { id: 'harbourB', area: 'harbour', axis: 'ew', at: -58, from: 548, to: 612, width: 5.4, walks: true,
      cuts: [{ at: 580, half: 5.0 }], style: 'houses' },
  ];
}

const WALK = 1.69;     // kerb + pavement

export function buildVillages(ctx, occ, planting) {
  const rng = rngKit(5151);
  const stats = { houses: 0, shops: 0, vending: 0, cars: 0 };
  const placed = [];

  const free = (x, z, w, d) => occ.freeRect(x, z, w, d, 0.4);

  /* ----------------------------- one building ----------------------------- */
  const putHouse = (x, z, w, d, face, shop) => {
    const y = ctx.groundAt(x, z);
    if (shop) {
      makeShop(ctx, {
        x, z, y, w, d, face, kind: shop, floors: rng.chance(0.55) ? 2 : 1,
        wall: rng.int(0, 5), roof: rng.int(0, 3), roofKind: rng.pick(['flat', 'gable', 'flat']),
        awning: rng.chance(0.7) ? rng.int(0, 4) : false, seed: rng.int(1, 9999), h1: 3.4,
      });
      stats.shops += 1;
    } else {
      const floors = rng.chance(0.5) ? 2 : 1;
      const h = makeHouse({
        x, z, y, w, d, face, floors, seed: rng.int(1, 9999), wall: rng.int(0, 5), roof: rng.int(0, 3),
        roofKind: rng.pick(['gable', 'hip', 'gable', 'hip', 'flat']),
      });
      ctx.add(h);
      ctx.collide(x - w / 2 - 0.1, z - d / 2 - 0.1, x + w / 2 + 0.1, z + d / 2 + 0.1, y + 2.72 * floors);
      stats.houses += 1;
    }
    occ.addRect(x, z, w, d, 0.3);
    placed.push({ x, z, w, d, face });
  };

  /* ------------------------------ lot rows ------------------------------ */
  const lotRows = (st) => {
    const lo = Math.min(st.from, st.to);
    const hi = Math.max(st.from, st.to);
    const half = st.width / 2 + (st.walks ? WALK : 0.4);
    for (const side of [-1, 1]) {
      let s = lo + rng.range(1.5, 3);
      while (s < hi - 4) {
        const fw = rng.range(5.6, 8.4);           // frontage along the street
        const dp = rng.range(6.4, 8.0);           // depth away from it
        const c = s + fw / 2;
        const blocked = (st.cuts ?? []).some((k) => c + fw / 2 + 0.9 > k.at - k.half && c - fw / 2 - 0.9 < k.at + k.half);
        // the harbour shops are 2-floor terraces: tighter spacing
        const gap = st.style === 'shops' ? rng.range(0.15, 0.5) : rng.range(0.8, 3.2);
        if (blocked) { s = c + fw / 2 + 1; continue; }
        const off = half + rng.range(1.0, 1.9) + dp / 2;

        let x; let z; let w; let d; let face;
        if (st.axis === 'ns') {
          const cosLat = Math.max(0.5, Math.cos(c / R));
          x = toFlat(st.at) + (side * off) / cosLat;
          z = c;
          w = dp; d = fw;
          face = side > 0 ? 'x-' : 'x+';
        } else {
          x = toFlat(c);
          z = st.at + side * off;
          w = fw; d = dp;
          face = side > 0 ? 'z-' : 'z+';
        }
        if (free(x, z, w, d)) {
          let shop = null;
          if (st.style === 'shops' && (st.id !== 'harbourA' || rng.chance(0.7))) shop = rng.pick(SHOP_KINDS);
          putHouse(x, z, w, d, face, shop);
          // a parked car at the kerb in front of roughly one lot in four
          if (rng.chance(0.28)) {
            const kind = rng.pick(CAR_KINDS);
            const lat = st.width / 2 - 1.15;
            if (st.axis === 'ns') {
              const cx = toFlat(st.at) + (side * lat) / cosLat_(c);
              parkVehicle(ctx, { kind, x: cx, z: c, y: ctx.groundAt(cx, c), ry: Math.PI / 2, seed: rng.int(1, 999) });
            } else {
              const cz = st.at + side * lat;
              parkVehicle(ctx, { kind, x: toFlat(c), z: cz, y: ctx.groundAt(toFlat(c), cz), ry: 0, seed: rng.int(1, 999) });
            }
            stats.cars += 1;
          }
          // front-door clutter
          dress(st, side, c, fw, dp, off);
          // street tree on the pavement
          if (rng.chance(0.45)) {
            const tx = st.axis === 'ns' ? toFlat(st.at) + (side * (st.width / 2 + 0.9)) / cosLat_(c) : toFlat(c);
            const tz = st.axis === 'ns' ? c : st.at + side * (st.width / 2 + 0.9);
            planting.sakura.push({ x: tx, z: tz, y: ctx.groundAt(tx, tz) + 0.135, scale: rng.range(0.85, 1.15), seed: rng.int(1, 9999), lean: rng.range(0, 0.05) });
            occ.addCircle(tx, tz, 0.9);
          }
          // garden shrubs and a back-garden tree
          if (rng.chance(0.55)) {
            const bx = st.axis === 'ns' ? x + side * (dp / 2 + 3.2) / cosLat_(c) : x;
            const bz = st.axis === 'ns' ? z : z + side * (dp / 2 + 3.2);
            if (occ.free(bx, bz, 1.4)) {
              planting.grove.push({ x: bx, z: bz, y: ctx.groundAt(bx, bz), scale: rng.range(0.8, 1.3), seed: rng.int(1, 9999), lean: rng.range(0, 0.06) });
              occ.addCircle(bx, bz, 1.6);
            }
          }
        }
        s = c + fw / 2 + gap;
      }
    }
  };

  const cosLat_ = (z) => Math.max(0.5, Math.cos(z / R));

  /** Front-door clutter: a bike, a planter, a post box. */
  const dress = (st, side, c, fw, dp, off) => {
    const inward = off - dp / 2 - 0.45;       // just in front of the door, towards the street
    const place = (lat, along) => {
      if (st.axis === 'ns') return { x: toFlat(st.at) + (side * lat) / cosLat_(c), z: c + along, ry: side > 0 ? -Math.PI / 2 : Math.PI / 2 };
      return { x: toFlat(c + along), z: st.at + side * lat, ry: side > 0 ? Math.PI : 0 };
    };
    if (rng.chance(0.4)) {
      const p = place(inward, rng.range(-fw / 3, fw / 3));
      const g = makeBicycle({ x: p.x, y: ctx.groundAt(p.x, p.z), z: p.z, ry: p.ry + rng.range(-0.5, 0.5), seed: rng.int(1, 99) });
      ctx.add(g);
    }
    if (rng.chance(0.35)) {
      const p = place(inward, rng.range(-fw / 3, fw / 3));
      ctx.add(makePlanter({ x: p.x, y: ctx.groundAt(p.x, p.z), z: p.z, ry: p.ry, seed: rng.int(1, 99) }));
    }
    if (rng.chance(0.18)) {
      const p = place(inward - 0.3, fw / 2 - 0.5);
      ctx.add(makePostBox({ x: p.x, y: ctx.groundAt(p.x, p.z), z: p.z, ry: p.ry, seed: rng.int(1, 99) }));
    }
  };

  for (const st of streets()) lotRows(st);

  /* --------------------------- street furniture --------------------------- */
  const vend = (x, z, ry, variant) => {
    addVending(ctx, { x, z, y: ctx.groundAt(x, z), ry, variant, seed: rng.int(1, 99) });
    occ.addCircle(x, z, 1.0);
    stats.vending += 1;
  };
  const bench = (x, z, ry) => { ctx.add(makeBench({ x, y: ctx.groundAt(x, z), z, ry })); occ.addCircle(x, z, 1.0); };
  const busStop = (x, z, ry, variant) => {
    ctx.add(makeBusStop({ x, y: ctx.groundAt(x, z), z, ry, variant }));
    occ.addCircle(x, z, 0.8);
  };

  // hamlet: bus stop and a vending machine by the crossroads
  {
    const x0 = toFlat(395);
    busStop(x0 + 4.3, -30, -Math.PI / 2, 3);
    bench(x0 + 4.6, -33.2, -Math.PI / 2);
    vend(x0 - 4.4, -50.5, Math.PI / 2, 1);
  }
  // hillside village
  {
    const x0 = toFlat(762);
    busStop(x0 - 4.3, -30, Math.PI / 2, 4);
    vend(x0 + 4.4, -48.5, -Math.PI / 2, 2);
    bench(x0 - 4.6, -36, Math.PI / 2);
    ctx.add(makeNoticeBoard({ x: x0 + 4.6, y: ctx.groundAt(x0 + 4.6, -30), z: -30, ry: -Math.PI / 2 }));
  }
  // harbour town: the head of the main street and the promenade
  {
    const x0 = toFlat(580);
    busStop(x0 + 4.3, -25, -Math.PI / 2, 5);
    vend(x0 - 4.4, -29.2, Math.PI / 2, 0);
    vend(x0 - 4.4, -29.2 - 1.2, Math.PI / 2, 2);
    ctx.add(makeBikeRack({ x: x0 + 4.5, y: ctx.groundAt(x0 + 4.5, -63), z: -63, ry: -Math.PI / 2 }));
    const pz = coastZ(x0) - 13;
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      bench(x0 + i * 12, pz + 2.6, Math.PI);          // facing the sea
      if (i % 2 === 0) ctx.add(makeBins({ x: x0 + i * 12 + 2.2, y: ctx.groundAt(x0 + i * 12 + 2.2, pz + 2.6), z: pz + 2.6, ry: Math.PI }));
    }
    vend(x0 + 6.2, pz - 2.8, 0, 1);
    vend(x0 + 7.4, pz - 2.8, 0, 0);
    ctx.add(makeSignPost({ x: x0 - 3.4, y: ctx.groundAt(x0 - 3.4, pz - 2.6), z: pz - 2.6, ry: 0 }));
  }
  // bus stops on the long rural stretches of the ring road
  for (const [x, z, ry, v] of [[150, 56.6, Math.PI, 6], [262, 49.6, 0, 7]]) {
    busStop(x, z, ry, v);
    bench(x + 1.6, z, ry);
    occ.addCircle(x, z, 2.5);
  }

  /* ------------------------------- farmsteads ------------------------------- */
  const farmUs = [452, 506, 664, 706, 812];
  const soil = cel({ color: PAL.hillEarth, bands: 3, tint: 0x6f6790 });
  const rows = cel({ color: PAL.hillGrassDeep, bands: 3, tint: 0x5b6f8c });
  let farms = 0;
  for (const u of farmUs) {
    const x = toFlat(u) + rng.range(-5, 5);
    const z = -33 - rng.range(0, 6);
    const w = rng.range(7, 9);
    const d = rng.range(7, 8.5);
    if (!free(x, z, w, d)) continue;
    putHouse(x, z, w, d, 'z+', null);
    // a kitchen garden with crop rows behind it
    const fx = x;
    const fz = z - d / 2 - 12;
    const fw = rng.range(16, 22);
    const fd = rng.range(11, 14);
    if (occ.freeRect(fx, fz, fw, fd, 0.5)) {
      const y = ctx.groundAt(fx, fz);
      const pad = box(fw, 0.06, fd, soil, fx, y + 0.03, fz);
      pad.receiveShadow = true;
      ctx.add(pad);
      for (let k = 0; k < 7; k++) {
        const r = box(fw - 1.6, 0.16, 0.7, rows, fx, y + 0.1, fz - fd / 2 + 1.1 + k * ((fd - 2.2) / 6));
        r.receiveShadow = true;
        ctx.add(r);
      }
      occ.addRect(fx, fz, fw, fd, 0.8);
    }
    // a kei truck-ish parked car by the gate
    parkVehicle(ctx, { kind: 'keivan', x: x + w / 2 + 3, z: z + 1.2, y: ctx.groundAt(x + w / 2 + 3, z + 1.2), ry: Math.PI / 2 + 0.1, seed: rng.int(1, 99) });
    // a track to the highway
    farms += 1;
  }

  /* --------------------------- the mountain shrine --------------------------- */
  {
    const sx = toFlat(470) + 0.5;
    const sz = -81;
    ctx.add(makeShrine({ x: sx, y: ctx.groundAt(sx, sz), z: sz, ry: 0 }));
    occ.addCircle(sx, sz, 1.6);
    ctx.add(makeNoticeBoard({ x: sx + 3.4, y: ctx.groundAt(sx + 3.4, sz + 2), z: sz + 2, ry: -0.4 }));
    bench(sx - 3.2, sz + 2.2, 0.3);
    vend(sx + 4.4, sz + 4.2, 0, 2);
  }

  stats.farms = farms;
  return stats;
}
