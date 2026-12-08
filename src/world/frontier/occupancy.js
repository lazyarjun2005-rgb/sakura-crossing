import { toFlat } from './roads.js';

/**
 * Remembers what already stands where, in flat (wrapped) x, z, so that the
 * things placed later -- trees, fields, parked cars, props -- never land on a
 * road or inside a building.  A coarse grid keeps lookups cheap; there are a
 * few hundred footprints and a couple of thousand road samples.
 */
export class Occupancy {
  constructor(cell = 12) {
    this.cell = cell;
    this.grid = new Map();
    this.items = [];
  }

  _cells(x0, z0, x1, z1) {
    const c = this.cell;
    const out = [];
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++) {
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) out.push(i * 100003 + j);
    }
    return out;
  }

  _insert(item, x0, z0, x1, z1) {
    this.items.push(item);
    for (const k of this._cells(x0, z0, x1, z1)) {
      let l = this.grid.get(k);
      if (!l) { l = []; this.grid.set(k, l); }
      l.push(item);
    }
  }

  /** An axis-aligned footprint centred on (x, z). */
  addRect(x, z, w, d, pad = 0) {
    const r = { t: 'r', x0: x - w / 2 - pad, x1: x + w / 2 + pad, z0: z - d / 2 - pad, z1: z + d / 2 + pad };
    this._insert(r, r.x0, r.z0, r.x1, r.z1);
  }

  addCircle(x, z, rad) {
    this._insert({ t: 'c', x, z, r: rad }, x - rad, z - rad, x + rad, z + rad);
  }

  /** A road: every sample gets a circle of `half` metres (carriageway + verge). */
  addRoad(samples, half) {
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      this.addCircle(toFlat(s.u), s.z, half);
    }
  }

  /** Is a disc of radius r at (x, z) clear of everything registered? */
  free(x, z, r = 0) {
    const seen = new Set();
    for (const k of this._cells(x - r, z - r, x + r, z + r)) {
      const l = this.grid.get(k);
      if (!l) continue;
      for (const it of l) {
        if (seen.has(it)) continue;
        seen.add(it);
        if (it.t === 'r') {
          if (x > it.x0 - r && x < it.x1 + r && z > it.z0 - r && z < it.z1 + r) return false;
        } else {
          const dx = x - it.x;
          const dz = z - it.z;
          const rr = it.r + r;
          if (dx * dx + dz * dz < rr * rr) return false;
        }
      }
    }
    return true;
  }

  /** Is a w x d rectangle centred on (x, z) clear? */
  freeRect(x, z, w, d, pad = 0) {
    return this.free(x, z, Math.hypot(w, d) / 2 * 0.72 + pad);
  }
}
