import * as THREE from 'three';
import { R, CENTER } from './planet.js';

/* ------------------------------------------------------------------ *
 * Horizon + distance culling for the static world.
 *
 * The world is a small sphere (R = 160 m).  From eye height the ground curves
 * away after only ~25 m, so most of the ring is *behind the planet* -- but
 * three.js only frustum-culls, so all of it was still being drawn (every
 * building and prop within the 600 m far plane that fell inside the view
 * cone).  That is why landscape, whose view cone is ~3x wider than portrait,
 * drew ~2.2x the draw calls and was the slow orientation.
 *
 * A static chunk can be skipped when even its tallest point, at its nearest
 * angle, is below the horizon line from the camera:
 *
 *      theta_min(chunk)  >  acos(Ro / rCam)  +  acos(Ro / (Ro + hTop))
 *
 *  theta_min : angle between camera and chunk (about the planet centre) minus
 *              the chunk's own angular half-width
 *  Ro        : the occluding ground sphere.  Deliberately a few metres BELOW R
 *              so dips (canal, road cuttings) can only make us keep more.
 *  hTop      : height of the chunk's highest point above Ro
 *
 * It errs on the side of drawing: tall buildings stay visible well past the
 * ground horizon, and the cull is off whenever the camera is not on the ground
 * (orbit view).  A distance limit is applied on top (tied to the fog, beyond
 * which everything is flat fog colour anyway), with a shorter limit for ink
 * hull shells, whose thin outlines are invisible far away.
 * ------------------------------------------------------------------ */

const OCCLUDER = R - 4;
const MOVE_EPS2 = 0.6 * 0.6;

export function createVisibility(root, { exclude = null, maxChunkRadius = 80 } = {}) {
  const entries = [];
  const sphere = new THREE.Sphere();
  root.updateMatrixWorld(true);

  const consider = (o) => {
    let radius;
    if (o.isInstancedMesh) {
      if (o.userData.dynamicInstances || !o.userData.cullInstances) return;
      if (!o.boundingSphere) o.computeBoundingSphere();
      sphere.copy(o.boundingSphere).applyMatrix4(o.matrixWorld);
    } else if (o.isMesh) {
      const g = o.geometry;
      if (!g || !g.attributes.position || Array.isArray(o.material)) return;
      if (!g.boundingSphere) g.computeBoundingSphere();
      sphere.copy(g.boundingSphere).applyMatrix4(o.matrixWorld);
    } else return;
    radius = sphere.radius;
    if (!Number.isFinite(radius) || radius > maxChunkRadius) return;

    const dx = sphere.center.x - CENTER.x;
    const dy = sphere.center.y - CENTER.y;
    const dz = sphere.center.z - CENTER.z;
    const rho = Math.hypot(dx, dy, dz);
    if (rho < 1) return;
    const top = Math.max(0, rho + radius - OCCLUDER);          // highest point above Ro
    entries.push({
      obj: o,
      cx: sphere.center.x, cy: sphere.center.y, cz: sphere.center.z,
      r: radius,
      ux: dx / rho, uy: dy / rho, uz: dz / rho,
      a: Math.min(Math.PI, radius / rho),                       // angular half-width
      tp: Math.acos(Math.min(1, OCCLUDER / (OCCLUDER + top))),  // horizon angle of its top
      hull: !!(o.material && o.material.isShaderMaterial),
      inst: !!o.isInstancedMesh,
      cast: !!o.castShadow,
      casting: !!o.castShadow,
      shown: true,
    });
  };

  const visit = (o) => {
    if (!o.visible) return;
    if (exclude && exclude(o)) return;
    if (o.userData.planetRigid) return;                          // rigs move
    if (o.isMesh) {
      if (o.matrixAutoUpdate === false) consider(o);
      return;                                                   // hull children ride along
    }
    if (o.matrixAutoUpdate !== false) return;                   // moving container
    for (const c of o.children) visit(c);
  };
  for (const c of root.children) visit(c);

  const dynamics = [];
  const dv = new THREE.Vector3();
  let enabled = true;
  let maxDist = Infinity;
  let hullDist = 70;
  let propDist = Infinity;
  let castDist = Infinity;
  let lastX = NaN;
  let lastY = NaN;
  let lastZ = NaN;
  let shown = entries.length;

  const showAll = () => {
    for (const e of entries) {
      if (!e.shown) { e.obj.visible = true; e.shown = true; }
    }
    shown = entries.length;
  };

  return {
    count: entries.length,

    /**
     * Cull moving rigs (the train's cars) as whole units.  Their bounds are
     * stored in `parent`-local space once and re-projected each frame, since
     * the parent group is spun around the planet by its own update().
     */
    addDynamic(parent, objects) {
      root.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert();
      const box = new THREE.Box3();
      for (const o of objects) {
        box.setFromObject(o);
        box.getCenter(dv).applyMatrix4(inv);
        dynamics.push({ obj: o, parent, lx: dv.x, ly: dv.y, lz: dv.z, r: box.getSize(new THREE.Vector3()).length() / 2 + 2, shown: true });
      }
    },

    /** Turn the cull on/off (off for orbit view). */
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      lastX = NaN;
      if (!on) {
        showAll();
        for (const d of dynamics) { if (!d.shown) { d.obj.visible = true; d.shown = true; } }
      }
    },

    /** dist: general draw distance; hull: ink-shell draw distance. Metres. */
    setLimits({ dist = Infinity, hull = 70, prop = Infinity, cast = Infinity } = {}) {
      maxDist = dist;
      hullDist = hull;
      propDist = Math.min(prop, dist);
      castDist = cast;
      lastX = NaN;
    },

    update(camera) {
      if (!enabled) return;
      const p = camera.position;
      const vx = p.x - CENTER.x;
      const vy = p.y - CENTER.y;
      const vz = p.z - CENTER.z;
      const rc = Math.hypot(vx, vy, vz);
      const ground = rc > OCCLUDER + 0.05;
      const ux = vx / rc;
      const uy = vy / rc;
      const uz = vz / rc;
      const camHorizon = ground ? Math.acos(OCCLUDER / rc) + 0.02 : Infinity;

      /* moving rigs: every frame, there are only a few */
      for (let i = 0; i < dynamics.length; i += 1) {
        const d = dynamics[i];
        dv.set(d.lx, d.ly, d.lz).applyMatrix4(d.parent.matrix);
        let vis = true;
        if (ground) {
          const ddx = dv.x - CENTER.x;
          const ddy = dv.y - CENTER.y;
          const ddz = dv.z - CENTER.z;
          const rho = Math.hypot(ddx, ddy, ddz);
          let dot = (ux * ddx + uy * ddy + uz * ddz) / rho;
          dot = dot > 1 ? 1 : dot < -1 ? -1 : dot;
          const top = Math.max(0, rho + d.r - OCCLUDER);
          const tp = Math.acos(Math.min(1, OCCLUDER / (OCCLUDER + top)));
          vis = Math.acos(dot) - d.r / rho <= camHorizon + tp;
          if (vis) {
            const ex = p.x - dv.x; const ey = p.y - dv.y; const ez = p.z - dv.z;
            vis = Math.sqrt(ex * ex + ey * ey + ez * ez) - d.r <= maxDist;
          }
        }
        if (vis !== d.shown) { d.obj.visible = vis; d.shown = vis; }
      }

      const mx = p.x - lastX;
      const my = p.y - lastY;
      const mz = p.z - lastZ;
      if (mx * mx + my * my + mz * mz < MOVE_EPS2) return;
      lastX = p.x; lastY = p.y; lastZ = p.z;
      if (!ground) { showAll(); return; }          // below the occluder: do not cull

      let n = 0;
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        let dot = ux * e.ux + uy * e.uy + uz * e.uz;
        dot = dot > 1 ? 1 : dot < -1 ? -1 : dot;
        let vis = Math.acos(dot) - e.a <= camHorizon + e.tp;
        if (vis) {
          const ddx = p.x - e.cx;
          const ddy = p.y - e.cy;
          const ddz = p.z - e.cz;
          const d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) - e.r;
          vis = d <= (e.hull ? hullDist : e.inst ? propDist : maxDist);
          /* far casters cannot shadow anything inside the +-34 m shadow footprint */
          if (vis && e.cast) {
            const want = d <= castDist;
            if (want !== e.casting) { e.obj.castShadow = want; e.casting = want; }
          }
        }
        if (vis) n += 1;
        if (vis !== e.shown) { e.obj.visible = vis; e.shown = vis; }
      }
      shown = n;
    },

    stats() { return { registered: entries.length, shown, hidden: entries.length - shown }; },
  };
}
