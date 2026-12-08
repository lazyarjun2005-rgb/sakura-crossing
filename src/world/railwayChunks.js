import * as THREE from 'three';
import { subdivideLongEdges } from './planet.js';

/*
 * Split only the long, static railway pieces before the planet bake. Meshes are
 * partitioned by complete triangles, while sleepers are partitioned by
 * complete instances. No triangle or instance is duplicated, so chunk seams
 * cannot change the authored railway.
 */

function materialIndexAt(groups, triangle) {
  const start = triangle * 3;
  for (const group of groups) {
    if (start >= group.start && start < group.start + group.count) return group.materialIndex;
  }
  return 0;
}

function makeAttribute(source, values) {
  const array = source.array.constructor.from(values);
  return new THREE.BufferAttribute(array, source.itemSize, source.normalized);
}

function splitMesh(mesh, tag, count) {
  mesh.updateMatrixWorld(true);
  const flat = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  const small = subdivideLongEdges(flat, 3.0);
  flat.dispose();

  const position = small.getAttribute('position');
  const attrNames = Object.keys(small.attributes);
  const attrs = attrNames.map((name) => ({ name, attribute: small.attributes[name] }));
  const positionItemSize = position.itemSize;
  const groups = small.groups;
  const buckets = Array.from({ length: count }, () => ({ values: attrs.map(() => []), groups: [] }));
  const bounds = new THREE.Box3().setFromBufferAttribute(position);
  const span = Math.max(bounds.max.x - bounds.min.x, 1e-6);

  for (let i = 0; i < position.count; i += 3) {
    const cx = (position.getX(i) + position.getX(i + 1) + position.getX(i + 2)) / 3;
    const bucketIndex = Math.min(count - 1, Math.max(0, Math.floor(((cx - bounds.min.x) / span) * count)));
    const bucket = buckets[bucketIndex];
    const materialIndex = materialIndexAt(groups, i / 3);
    const group = bucket.groups[bucket.groups.length - 1];
    if (!group || group.materialIndex !== materialIndex) {
      bucket.groups.push({ start: bucket.values[0].length / positionItemSize * 3, count: 0, materialIndex });
    }
    const current = bucket.groups[bucket.groups.length - 1];
    current.count += 3;
    for (let a = 0; a < attrs.length; a += 1) {
      const source = attrs[a].attribute;
      for (let v = 0; v < 3; v += 1) {
        const offset = (i + v) * source.itemSize;
      for (let k = 0; k < source.itemSize; k += 1) bucket.values[a].push(source.array[offset + k]);
      }
    }
  }

  const chunks = [];
  for (let i = 0; i < buckets.length; i += 1) {
    const bucket = buckets[i];
    if (bucket.values[0].length === 0) continue;
    const geometry = new THREE.BufferGeometry();
    for (let a = 0; a < attrs.length; a += 1) {
      geometry.setAttribute(attrs[a].name, makeAttribute(attrs[a].attribute, bucket.values[a]));
    }
    if (groups.length) {
      for (const group of bucket.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    }
    geometry.computeBoundingSphere();

    const chunk = new THREE.Mesh(geometry, mesh.material);
    chunk.name = `${mesh.name || tag}:chunk${i}`;
    chunk.castShadow = mesh.castShadow;
    chunk.receiveShadow = mesh.receiveShadow;
    chunk.userData = { ...mesh.userData };
    delete chunk.userData.railwayChunk;
    chunks.push(chunk);
  }
  small.dispose();
  return chunks;
}

function splitInstances(mesh, tag, count) {
  mesh.updateMatrixWorld(true);
  const world = mesh.matrixWorld.clone();
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const instances = [];
  let minX = Infinity;
  let maxX = -Infinity;

  for (let i = 0; i < mesh.count; i += 1) {
    mesh.getMatrixAt(i, matrix);
    matrix.premultiply(world);
    position.setFromMatrixPosition(matrix);
    minX = Math.min(minX, position.x);
    maxX = Math.max(maxX, position.x);
    instances.push({ x: position.x, matrix: matrix.clone() });
  }
  const span = Math.max(maxX - minX, 1e-6);
  const buckets = Array.from({ length: count }, () => []);
  for (const item of instances) {
    const i = Math.min(count - 1, Math.max(0, Math.floor(((item.x - minX) / span) * count)));
    buckets[i].push(item.matrix);
  }

  return buckets.map((items, i) => {
    if (items.length === 0) return null;
    const chunk = new THREE.InstancedMesh(mesh.geometry, mesh.material, items.length);
    for (let n = 0; n < items.length; n += 1) chunk.setMatrixAt(n, items[n]);
    chunk.instanceMatrix.needsUpdate = true;
    chunk.castShadow = mesh.castShadow;
    chunk.receiveShadow = mesh.receiveShadow;
    chunk.userData = { ...mesh.userData, cullInstances: true };
    delete chunk.userData.railwayChunk;
    chunk.name = `${mesh.name || tag}:chunk${i}`;
    return chunk;
  }).filter(Boolean);
}

export function chunkRailwayArcs(root) {
  root.updateMatrixWorld(true);
  const targets = [];
  root.traverse((object) => {
    if (object.userData?.railwayChunk) targets.push(object);
  });

  const counts = {};
  for (const object of targets) {
    const { tag, count } = object.userData.railwayChunk;
    const chunks = object.isInstancedMesh
      ? splitInstances(object, tag, count)
      : splitMesh(object, tag, count);
    if (!object.parent) continue;
    const parent = object.parent;
    parent.remove(object);
    if (!object.isInstancedMesh) object.geometry.dispose();
    for (const chunk of chunks) parent.add(chunk);
    counts[tag] = chunks.length;
  }
  return counts;
}
