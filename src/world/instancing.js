import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 * Static-prop batch consolidation.
 *
 * Props that are placed dozens of times as a little Group (a bicycle is six
 * meshes: four baked parts plus two spoke discs) cost six draw calls each,
 * because `ctx.add` does not merge anything.  When those parts share their
 * geometry and material across every placement -- which `bicycleGeometry()`
 * and the cached `cel()` materials guarantee -- the groups can be replaced by
 * chunked `InstancedMesh`es: one draw call per (geometry, material, chunk).
 *
 * Runs on the flat authoring scene, *before* `bakeToPlanet`, so the baker's
 * existing InstancedMesh branch re-seats each instance rigidly on the sphere
 * (exactly as it already does for bike racks, sleeper ties and tree crowns).
 * `userData.cullInstances` makes the baker compute a per-chunk bounding sphere
 * and leave frustum culling on, so a distant cluster is never submitted.
 *
 * Only props explicitly tagged `userData.instancedProp` are touched; anything
 * animated or interactive is left alone.
 * ------------------------------------------------------------------ */

const DEFAULT_CHUNK = 40;   // metres; one InstancedMesh per block per material

export function consolidateInstancedProps(root, { chunk = DEFAULT_CHUNK } = {}) {
  root.updateMatrixWorld(true);

  const groups = [];
  root.traverse((o) => {
    if (o.userData && o.userData.instancedProp) groups.push(o);
  });
  if (groups.length === 0) {
    return { groups: 0, meshes: 0, instancedMeshes: 0, instances: 0, chunks: 0, tags: [] };
  }

  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const rel = new THREE.Matrix4();
  const groupRel = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const buckets = new Map();
  const tags = new Set();
  let meshes = 0;

  for (const group of groups) {
    const tag = group.userData.instancedProp;
    tags.add(tag);
    /* Chunk by the *prop's* origin, not each part's centroid, so all six parts
     * of a bicycle land in the same chunk instead of straddling a seam. */
    groupRel.copy(rootInv).multiply(group.matrixWorld);
    pos.setFromMatrixPosition(groupRel);
    const cx = Math.floor(pos.x / chunk);
    const cz = Math.floor(pos.z / chunk);
    group.traverse((m) => {
      if (!m.isMesh || m.isInstancedMesh) return;
      const material = m.material;
      if (!material || Array.isArray(material) || !m.geometry) return;
      // root-local, so chunk coordinates are in authoring space
      rel.copy(rootInv).multiply(m.matrixWorld);
      const key = `${material.uuid}|${m.geometry.uuid}|${cx}|${cz}`;
      let b = buckets.get(key);
      if (!b) {
        b = { geometry: m.geometry, material, list: [], cast: false, receive: false, tag };
        buckets.set(key, b);
      }
      b.list.push(rel.clone());
      b.cast = b.cast || m.castShadow;
      b.receive = b.receive || m.receiveShadow;
      meshes += 1;
    });
  }

  // Capture complete; now drop the originals.
  for (const group of groups) if (group.parent) group.parent.remove(group);

  let instancedMeshes = 0;
  let instances = 0;
  const chunks = new Set();
  for (const b of buckets.values()) {
    const im = new THREE.InstancedMesh(b.geometry, b.material, b.list.length);
    for (let i = 0; i < b.list.length; i += 1) im.setMatrixAt(i, b.list[i]);
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = b.cast;
    im.receiveShadow = b.receive;
    im.userData.cullInstances = true;
    im.name = `instanced:${b.tag}`;
    root.add(im);
    instancedMeshes += 1;
    instances += b.list.length;
  }
  for (const key of buckets.keys()) chunks.add(key.split('|').slice(2).join('|'));

  return {
    groups: groups.length,
    meshes,
    instancedMeshes,
    instances,
    chunks: chunks.size,
    tags: [...tags],
  };
}