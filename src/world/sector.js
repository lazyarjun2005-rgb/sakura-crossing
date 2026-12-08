import * as THREE from 'three';

/*
 * Adapt a local district builder to a pre-bake longitude sector. Geometry stays
 * in the builder's flat coordinates under a translated group; bakeToPlanet then
 * applies the real spherical basis exactly once. Registrations are translated
 * alongside the group, while updater closures remain local to their sector.
 */
export function createSectorContext(base, { id, offsetX = 0, offsetZ = 0 } = {}) {
  const group = new THREE.Group();
  group.name = `sector:${id}`;
  group.position.set(offsetX, 0, offsetZ);
  base.root.add(group);

  let interactionIndex = 0;
  const tx = (x) => x + offsetX;
  const tz = (z) => z + offsetZ;
  const copyBox = (x0, z0, x1, z1) => ({
    x0: tx(x0), x1: tx(x1), z0: tz(z0), z1: tz(z1),
  });

  return {
    group,
    ctx: {
      ...base,
      root: group,
      add: (...objects) => {
        for (const object of objects) group.add(object);
        return objects[objects.length - 1];
      },
      collide: (x0, z0, x1, z1, top, bottom) => {
        base.collide(tx(x0), tz(z0), tx(x1), tz(z1), top, bottom);
      },
      platform: (platform) => {
        base.platform({
          ...platform,
          x0: tx(platform.x0), x1: tx(platform.x1),
          z0: tz(platform.z0), z1: tz(platform.z1),
        });
      },
      cut: (cut) => {
        base.cut({
          ...cut,
          x0: tx(cut.x0), x1: tx(cut.x1),
          z0: tz(cut.z0), z1: tz(cut.z1),
        });
      },
      groundAt: (x, z) => base.groundAt(tx(x), tz(z)),
      interact: (interaction) => {
        base.interact({
          ...interaction,
          id: `${id}:${interactionIndex++}`,
        });
      },
      update: (fn) => base.update(fn),
      sector: { id, offsetX, offsetZ, translate: (x, z) => ({ x: tx(x), z: tz(z) }) },
    },
    translateSpots(spots = []) {
      return spots.map((spot) => ({ ...spot, x: tx(spot.x), z: tz(spot.z) }));
    },
    bounds: (x0, z0, x1, z1) => copyBox(x0, z0, x1, z1),
  };
}
