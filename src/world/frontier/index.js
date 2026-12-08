import * as THREE from 'three';
import { buildSea } from './sea.js';
import { buildMountains } from './mountains.js';
import { buildRoads, toFlat } from './roads.js';
import { buildVillages } from './villages.js';
import { buildSeaside } from './seaside.js';
import { buildNature } from './nature.js';
import { Occupancy } from './occupancy.js';
import { MOUNTAINS, PIER } from './layout.js';

/**
 * Everything on the planet that the hand-built town is not -- see layout.js for
 * the map.  Runs after every district has placed its props and before the
 * bake, so it is authored on the same flat plane as the rest of the world and
 * goes through the same consolidation, batching and horizon culling.
 *
 * Each part is isolated: if one throws, it is reported and skipped, and the rest
 * of the world (and the game) still comes up.
 */
export function buildFrontier(ctx) {
  const report = {};
  const safe = (name, fn) => {
    try {
      report[name] = fn();
    } catch (e) {
      console.error(`[frontier] ${name} failed`, e);
      report[name] = { error: String(e) };
    }
  };

  const occ = new Occupancy();
  const planting = { sakura: [], grove: [] };

  safe('sea', () => buildSea(ctx));
  safe('mountains', () => buildMountains(ctx));
  for (const m of MOUNTAINS) {
    if (m.kind === 'polar') continue;
    occ.addCircle(m.x, m.z, m.r * 0.95);
  }

  let roads = { built: {}, list: [] };
  safe('roads', () => {
    roads = buildRoads(ctx);
    for (const r of roads.list) occ.addRoad(roads.built[r.name], r.width / 2 + (r.walks ? 2.2 : 1.2));
    return Object.keys(roads.built).length;
  });

  safe('villages', () => buildVillages(ctx, occ, planting));
  safe('seaside', () => buildSeaside(ctx, occ, roads));
  safe('nature', () => buildNature(ctx, occ, planting, roads));
  return report;
}

export { THREE, toFlat, PIER };
