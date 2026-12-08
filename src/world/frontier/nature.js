import { rngKit } from '../../core/util.js';
import { R } from '../planet.js';
import { buildSakura, buildGrove, buildShrubs } from '../trees.js';
import { toFlat } from './roads.js';
import { coastZ } from './layout.js';

/* ------------------------------------------------------------------ *
 * Planting for the back arc: cherry trees along the roads, copses and
 * hedgerows across the meadows, and the shrubs that edge them.  Everything is
 * handed to the world's own tree builders, which merge the stems and instance
 * the canopies, so a few hundred trees cost a handful of draw calls.
 *
 * `occ` knows where roads, buildings, fields and the pier are; nothing is
 * planted on any of them.
 * ------------------------------------------------------------------ */

export function buildNature(ctx, occ, planting, roads) {
  const rng = rngKit(6161);
  const sakura = planting.sakura;
  const grove = planting.grove;
  const shrubs = [];

  /* blossom avenue along the ring road, alternating sides */
  const ring = roads.built.ringRoad ?? [];
  let side = 1;
  let lastS = -99;
  for (const s of ring) {
    if (s.s - lastS < 21) continue;
    const x0 = toFlat(s.u);
    // only the back arc: the home-arc legs already have their own planting
    if (x0 > -165 && x0 < 318) continue;
    const off = 4.9 * side;
    const nx = -s.tz;
    const nz = s.tx;
    const x = toFlat(s.u + (nx * off) / Math.max(0.5, Math.cos(s.z / R)));
    const z = s.z + nz * off;
    if (!occ.free(x, z, 1.4)) continue;
    sakura.push({
      x, z, y: ctx.groundAt(x, z), scale: rng.range(0.95, 1.3), seed: rng.int(1, 99999),
      lean: rng.range(0, 0.06),
    });
    occ.addCircle(x, z, 1.4);
    lastS = s.s;
    side = -side;
  }

  /* copses across the meadows: little clusters, sometimes with a pink tree */
  let copses = 0;
  const tries = 700;
  for (let i = 0; i < tries && copses < 90; i++) {
    const u = rng.range(335, 850);
    const x = toFlat(u);
    // keep out of the home arc's own edge
    if (x > -168 && x < 322) continue;
    const z = rng.chance(0.85) ? rng.range(-96, -24) : rng.range(6, 18);
    const south = z > 0;
    if (south && z > coastZ(x) - 28) continue;
    if (!occ.free(x, z, 5.5)) continue;
    const n = rng.int(4, 9);
    for (let k = 0; k < n; k++) {
      const a = rng.range(0, 6.28);
      const r = rng.range(0.5, 5.2);
      const tx = x + (Math.cos(a) * r) / Math.max(0.5, Math.cos(z / R));
      const tz = z + Math.sin(a) * r;
      if (!occ.free(tx, tz, 0.6)) continue;
      const spot = {
        x: tx, z: tz, y: ctx.groundAt(tx, tz), scale: rng.range(0.85, 1.55), seed: rng.int(1, 99999),
        lean: rng.range(0, 0.07),
      };
      if (k === 0 && rng.chance(0.35)) sakura.push({ ...spot, scale: spot.scale * 0.95 });
      else grove.push(spot);
    }
    occ.addCircle(x, z, 5.5);
    shrubs.push({ x: x + rng.range(-3, 3), z: z + rng.range(-3, 3), r: 0.5, count: rng.int(3, 6), spread: 2.2, seed: rng.int(1, 999), y: ctx.groundAt(x, z) });
    copses++;
  }

  /* dune scrub along the back of the beach */
  for (let i = 0; i < 70; i++) {
    const u = rng.range(335, 850);
    const x = toFlat(u);
    if (x > -168 && x < 322) continue;
    const z = coastZ(x) - rng.range(17, 23);
    if (!occ.free(x, z, 1.2)) continue;
    shrubs.push({ x, z, r: 0.4, count: rng.int(2, 4), spread: 1.6, seed: rng.int(1, 999), y: ctx.groundAt(x, z) });
  }

  if (sakura.length) buildSakura(ctx, sakura);
  if (grove.length) buildGrove(ctx, grove);
  if (shrubs.length) buildShrubs(ctx, shrubs);
  return { sakura: sakura.length, grove: grove.length, shrubs: shrubs.length, copses };
}
