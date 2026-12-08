import * as THREE from 'three';
import { clamp } from './util.js';
import { R, basisAt, positionAt, wrapX } from '../world/planet.js';

/* ------------------------------------------------------------------ *
 * First-person walker.
 *
 * Pointer-lock look, accelerated WASD movement, axis-separated AABB
 * collision against the street's colliders, and a terrain height query so
 * the player steps up onto kerbs and follows the slope beyond the
 * crossing.  Deliberately no jump, no crouch, no third person.
 *
 * It also *rides*: `mount()` puts the walker on the e-bike, which swaps four
 * things and leaves everything else alone -- see `RIDE` below.  The vehicle
 * itself lives in `world/ebike.js`; the walker never looks inside it.
 * ------------------------------------------------------------------ */

const EYE = 1.62;
const RADIUS = 0.34;
const STEP = 0.38;

/**
 * Flight.  Deliberately ordinary: a stroll through the air, not a rocket.  The
 * cruise speed is 1.7x a run, vertical speed is slower than horizontal, and the
 * velocity is damped rather than set, so it drifts and settles instead of
 * stopping dead.  `hip` is the pivot height the character rotates about.
 */
export const FLY = {
  cruise: 8.5,        // m/s, about 30 km/h
  boost: 13,          // Shift
  back: 3.6,          // S
  strafe: 5.0,        // A / D in first person
  climb: 4.6,         // Space / Q
  steer: 1.9,         // rad/s on A / D in third person
  accel: 3.0,
  brake: 2.2,         // hover drift: the velocity decays over ~1 s
  maxAlt: 95,         // metres above the ground
  clear: 0.9,         // minimum height above the ground while flying
  pitchMax: 1.32,     // rad: look almost straight up or down
  fov: 7.5,           // degrees added at full cruise
  hip: 0.95,
};

/**
 * Riding a machine.
 *
 * Four things change when the player is on the e-bike and deliberately only
 * four: the eye drops to the seat, the speed is a flat 1.5x a run, A and D
 * steer instead of strafing, and the collision footprint grows a nose.
 *
 * The nose is the one that is not cosmetic.  The scooter is 1.65 m long and
 * the rider sits over the seat, so 1.25 m of machine is *in front of* the
 * point the walker collides at -- ride into a wall with the walker's single
 * 0.34 m disc and the handlebars, which are the bottom third of the frame,
 * end up inside it.  A second probe at the front axle, pushed out and then
 * translated back into the body, keeps the whole machine out of the render.
 *
 * `seatFwd` is the other half of the same arithmetic and `ebike.js` reads it:
 * `makeScooter` authors its seat at local x = -0.46, so the machine has to be
 * drawn that far *ahead* of the player for the camera to be sitting on it.
 * Get the two out of step and the rider is either straddling the headstock or
 * floating behind the carrier.
 */
export const RIDE = {
  eye: 1.40,        // eye above the ground, seated: 0.62 m seat plus a torso
  seatFwd: 0.46,    // machine origin ahead of the rider
  nose: 0.92,       // second collision probe, ahead of the rider
  noseR: 0.30,
  reverse: 1.7,     // walking pace, backwards, which is what S is for
  steer: 1.75,      // rad/s on A / D
};

export class Player {
  constructor(camera, domElement, world, opts = {}) {
    this.camera = camera;
    this.dom = domElement;
    this.world = world;

    this.spawn = {
      pos: new THREE.Vector3(1.85, 0, 13.6),
      yaw: opts.yaw ?? 0.20,
      pitch: opts.pitch ?? -0.008,
    };
    if (opts.pos) this.spawn.pos.copy(opts.pos);

    this.pos = this.spawn.pos.clone();
    this.yaw = this.spawn.yaw;
    this.pitch = this.spawn.pitch;
    this.vel = new THREE.Vector3();
    this.bob = 0;
    this.locked = false;
    /* Set while an overlay owns the keyboard (currently the H guide).  It is
     * separate from `locked` because the guide can also be opened from the
     * pause card, and on touch there is no pointer lock to release. */
    this.uiBlocked = false;
    this.keys = new Set();
    this.input = null;
    this._analogMove = { forward: 0, side: 0 };
    this.walkSpeed = 2.55;
    this.runSpeed = 5.1;
    /** On the machine: a flat 1.5x a run, 7.65 m/s -- about 27 km/h. */
    this.rideSpeed = this.runSpeed * 1.5;
    this.sensitivity = 0.0022;

    /* Riding state.  `ride` is whatever was handed to `mount()` -- the walker
     * never looks inside it, it only asks whether it is there. */
    this.ride = null;
    /* Flight state.  `flightPhase` is 'off' | 'takeoff' | 'fly' | 'land'. */
    this.flying = false;
    this.flightPhase = 'off';
    this.flightT = 0;
    this.flightSpeed = 0;      // 0..~1.5, speed as a fraction of cruise
    this.altitude = 0;         // metres above the ground while flying
    this.baseFov = camera.fov;
    this.onFlightMessage = null;
    this._flyBob = 0;

    this.thirdPerson = false;
    this.thirdPersonCamera = null;
    this.thirdPersonMoveYaw = this.yaw;
    this.roll = 0;        // camera bank, driven by the turn rate
    this.yawRate = 0;     // smoothed: the mouse delivers yaw in spikes
    this._prevYaw = this.yaw;

    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._wish = new THREE.Vector3();
    this._probe = new THREE.Vector3();

    // scratch for the spherical camera frame
    this._up = new THREE.Vector3();
    this._east = new THREE.Vector3();
    this._north = new THREE.Vector3();
    this._basis = new THREE.Matrix4();
    this._surfaceQ = new THREE.Quaternion();
    this._localQ = new THREE.Quaternion();
    this._localE = new THREE.Euler();

    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = 3.0;
    this._pickMeshes = [];
    this.hovered = null;
    this.onInteract = null;
    this.onLockChange = null;

    this._bind();
    this.applyCamera(0);
  }

  _bind() {
    const onMove = (e) => {
      if (!this.locked) return;
      if (this.thirdPerson && !this.flying) {
        this.thirdPersonCamera?.handleLook(e.movementX, e.movementY);
        return;
      }
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      this.pitch = this.flying ? clamp(this.pitch, -FLY.pitchMax, FLY.pitchMax) : clamp(this.pitch, -1.15, 1.05);
    };
    document.addEventListener('mousemove', onMove);

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
      if (!this.locked) this.keys.clear();
      this.onLockChange?.(this.locked);
    });
    // A denied request (including the one that resumes after closing the guide)
    // has to bring the pause card back rather than leaving no UI at all.
    document.addEventListener('pointerlockerror', () => {
      this.locked = false;
      this.keys.clear();
      this.onLockChange?.(false);
    });

    window.addEventListener('keydown', (e) => {
      if (e.repeat || this.uiBlocked) return;
      const c = e.code;
      this.keys.add(c);
      if (c === 'KeyE' && this.locked) this.onInteract?.(this.hovered);
      if (c === 'KeyR' && this.locked) this.reset();
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].includes(c) && this.locked) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.keys.clear();
    });
  }

  lock() {
    if (this.uiBlocked) return undefined;
    return this.dom.requestPointerLock?.();
  }

  /**
   * Stop accepting game keys and drop any motion in progress.  Used while a
   * full-screen guide is open; it deliberately leaves flight mode and riding
   * state alone, so closing the guide returns to exactly the same situation.
   */
  setUiBlocked(blocked) {
    this.uiBlocked = !!blocked;
    if (!this.uiBlocked) return;
    this.keys.clear();
    this.vel.set(0, 0, 0);
    this.yawRate = 0;
    this._prevYaw = this.yaw;
  }

  beginTouchSession() {
    this.locked = true;
    this.keys.clear();
    this.onLockChange?.(true);
  }

  setInputManager(input) {
    this.input = input;
  }

  handleLook(dx, dy) {
    if (!this.locked || this.uiBlocked) return;
    if (this.thirdPerson && !this.flying) {
      this.thirdPersonCamera?.handleLook(dx, dy);
      return;
    }
    this.yaw -= dx * this.sensitivity;
    this.pitch = this.flying
      ? clamp(this.pitch - dy * this.sensitivity, -FLY.pitchMax, FLY.pitchMax)
      : clamp(this.pitch - dy * this.sensitivity, -1.15, 1.05);
  }

  reset() {
    this.flying = false;
    this.flightPhase = 'off';
    this.flightSpeed = 0;
    this.altitude = 0;
    this.pos.copy(this.spawn.pos);
    this.yaw = this.spawn.yaw;
    this.pitch = this.spawn.pitch;
    this.vel.set(0, 0, 0);
    this.bob = 0;
    this.thirdPersonMoveYaw = this.yaw;
  }

  setThirdPerson(on, cameraController = null) {
    this.thirdPerson = on;
    this.thirdPersonCamera = on ? cameraController : null;
    if (!on) this.applyCamera(0);
  }

  /** Get on / off a vehicle.  See the `RIDE` block at the top of the file. */
  mount(vehicle) {
    this.ride = vehicle;
    this.vel.set(0, 0, 0);
    this.bob = 0;
    this._prevYaw = this.yaw;
  }

  unmount() {
    this.ride = null;
    this.vel.set(0, 0, 0);
    this.roll = 0;
    this.yawRate = 0;
    this._prevYaw = this.yaw;
  }

  /**
   * L: take off, or start landing.  Returns what happened so the caller can say
   * so: 'takeoff' | 'land' | 'resume' | 'blocked' | 'ride'.
   */
  toggleFlight() {
    if (this.ride) return 'ride';
    if (!this.flying) {
      this.flying = true;
      this.flightPhase = 'takeoff';
      this.flightT = 0;
      this.vel.y = 3.6;
      /* In third person the mouse orbited the camera around you.  In flight the
       * mouse steers, so fold the orbit into the heading rather than snapping. */
      const tp = this.thirdPersonCamera;
      if (this.thirdPerson && tp) {
        this.yaw += tp.orbitYaw;
        tp.orbitYaw = 0;
        this.pitch = 0.12;
      }
      return 'takeoff';
    }
    if (this.flightPhase === 'land') {
      this.flightPhase = 'fly';
      return 'resume';
    }
    // you cannot land in deep water or inside a mountain: keep hovering
    if (this.world.blockedAt?.(this.pos.x, this.pos.z)) return 'blocked';
    this.flightPhase = 'land';
    return 'land';
  }

  /** Ease the field of view toward `target` (flight widens it with speed). */
  _easeFov(dt, target) {
    const f = this.camera.fov;
    if (Math.abs(f - target) < 0.01) return;
    this.camera.fov = f + (target - f) * (1 - Math.exp(-4 * dt));
    this.camera.updateProjectionMatrix();
  }

  _updateFlight(dt) {
    const k = this.keys;
    const boost = k.has('ShiftLeft') || k.has('ShiftRight') || !!this.input?.run;
    let fwd = 0, side = 0, lift = 0;
    if (this.locked && !this.uiBlocked) {
      if (k.has('KeyW') || k.has('ArrowUp')) fwd += 1;
      if (k.has('KeyS') || k.has('ArrowDown')) fwd -= 1;
      if (k.has('KeyD') || k.has('ArrowRight')) side += 1;
      if (k.has('KeyA') || k.has('ArrowLeft')) side -= 1;
      if (k.has('Space')) lift += 1;
      if (k.has('KeyQ')) lift -= 1;
      if (this.input) {
        this.input.readMove(this._analogMove);
        fwd += this._analogMove.forward;
        side += this._analogMove.side;
        if (this.input.flyUp) lift += 1;
        if (this.input.flyDown) lift -= 1;
      }
      fwd = clamp(fwd, -1, 1);
      side = clamp(side, -1, 1);
      lift = clamp(lift, -1, 1);
    }
    // third person steers like the ground does: A and D turn
    if (this.thirdPerson && side) this.yaw -= side * FLY.steer * dt;

    /* W flies where you are LOOKING, pitch included: look up and climb, look
     * down and dive.  That is what makes the camera and the flight one thing in
     * both views, and it needs no separate "up" control to see the world. */
    const cp = Math.cos(this.pitch);
    const dirX = -Math.sin(this.yaw) * cp;
    const dirY = Math.sin(this.pitch);
    const dirZ = -Math.cos(this.yaw) * cp;
    const sgn = fwd > 0 ? 1 : fwd < 0 ? -1 : 0;
    const speed = sgn > 0 ? (boost ? FLY.boost : FLY.cruise) : FLY.back;
    let wx = dirX * sgn * speed;
    let wy = dirY * sgn * speed + lift * FLY.climb;
    let wz = dirZ * sgn * speed;
    if (!this.thirdPerson && side) {
      wx += Math.cos(this.yaw) * side * FLY.strafe;
      wz += -Math.sin(this.yaw) * side * FLY.strafe;
    }

    this.flightT += dt;
    if (this.flightPhase === 'takeoff') {
      wy = Math.max(wy, 2.6 * (1 - this.flightT / 0.7));
      if (this.flightT > 0.7) this.flightPhase = 'fly';
    } else if (this.flightPhase === 'land') {
      // a flare: fast while high, soft at the end
      wy = lift > 0 ? wy : -clamp(this.altitude * 1.6, 0.9, 3.4);
    }

    const moving = wx * wx + wy * wy + wz * wz > 1e-4;
    const a = 1 - Math.exp(-(moving ? FLY.accel : FLY.brake) * dt);
    this.vel.x += (wx - this.vel.x) * a;
    this.vel.y += (wy - this.vel.y) * a;
    this.vel.z += (wz - this.vel.z) * a;

    const colliders = this.world.colliders;
    const lonScale = 1 / Math.max(0.25, Math.cos(this.pos.z / R));
    const stepX = this.vel.x * dt * lonScale;
    const stepZ = this.vel.z * dt;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(stepX), Math.abs(stepZ)) / 0.25));
    for (let i = 0; i < n; i++) {
      this.pos.x += stepX / n;
      this._resolve(colliders, this.pos.y);      // feet above a roof: it is not in the way
      this.pos.z += stepZ / n;
      this._resolve(colliders, this.pos.y);
    }
    this.pos.x = wrapX(this.pos.x);
    const bounds = this.world.bounds;
    this.pos.z = clamp(this.pos.z, bounds.z0, bounds.z1);
    this.pos.y += this.vel.y * dt;

    /* Floors and ceiling.  The ground is the terrain; over a mountain it is the
     * mountain's surface, so you glide up and over a ridge.  Landing drops the
     * clearance to zero. */
    const terrain = this.world.heightAt(this.pos.x, this.pos.z);
    const ground = this.world.heightAt(this.pos.x, this.pos.z, this.pos.y);
    const mtn = this.world.mountainAt ? this.world.mountainAt(this.pos.x, this.pos.z) : 0;
    const floor = Math.max(ground, terrain + mtn + (mtn > 0 ? 0.8 : 0));
    const minY = floor + (this.flightPhase === 'land' ? 0 : FLY.clear);
    if (this.pos.y < minY) {
      this.pos.y = minY;
      if (this.vel.y < 0) this.vel.y = 0;
    }
    const maxY = terrain + FLY.maxAlt;
    if (this.pos.y > maxY) {
      this.pos.y = maxY;
      if (this.vel.y > 0) this.vel.y = 0;
    }
    this.altitude = this.pos.y - terrain;

    if (this.flightPhase === 'land') {
      if (this.world.blockedAt?.(this.pos.x, this.pos.z)) {
        this.flightPhase = 'fly';                       // drifted over water: no landing here
        this.onFlightMessage?.('blocked');
      } else if (this.pos.y <= ground + 0.06) {
        this.flying = false;
        this.flightPhase = 'off';
        this.vel.y = 0;
        this.flightSpeed = 0;
        this.altitude = 0;
        if (this.thirdPersonCamera) this.thirdPersonCamera.orbitYaw = 0;
        this.onFlightMessage?.('landed');
      }
    }

    // bank into turns, widen the view with speed, hover gently when slow
    const spd = Math.hypot(this.vel.x, this.vel.y, this.vel.z);
    this.flightSpeed = spd / FLY.cruise;
    const raw = (this.yaw - this._prevYaw) / Math.max(dt, 1e-4);
    this._prevYaw = this.yaw;
    this.yawRate += (raw - this.yawRate) * (1 - Math.exp(-9 * dt));
    const bank = clamp(this.yawRate, -2.6, 2.6) * 0.11 * (0.35 + 0.65 * Math.min(this.flightSpeed, 1));
    this.roll += (bank - this.roll) * (1 - Math.exp(-6 * dt));
    this._flyBob += dt;
    this._easeFov(dt, this.baseFov + FLY.fov * clamp((this.flightSpeed - 0.45) / 0.9, 0, 1));
    this.applyCamera(0);
  }

  /** Push the player out of any collider it overlaps, one axis at a time. */
  _resolve(colliders, feetY) {
    this._resolveAt(this.pos, colliders, feetY, RADIUS);
  }

  /**
   * The same push-out for an arbitrary point and radius, which is what the
   * machine's nose probe needs -- see `RIDE`.
   */
  _resolveAt(p, colliders, feetY, r) {
    for (const c of colliders) {
      if (c.top !== undefined && c.top <= feetY + STEP) continue;
      if (c.bottom !== undefined && c.bottom > feetY + 1.9) continue;
      const x0 = c.x0 - r, x1 = c.x1 + r;
      const z0 = c.z0 - r, z1 = c.z1 + r;
      if (p.x <= x0 || p.x >= x1 || p.z <= z0 || p.z >= z1) continue;
      // smallest push-out wins
      const dxL = p.x - x0, dxR = x1 - p.x;
      const dzL = p.z - z0, dzR = z1 - p.z;
      const m = Math.min(dxL, dxR, dzL, dzR);
      if (m === dxL) p.x = x0;
      else if (m === dxR) p.x = x1;
      else if (m === dzL) p.z = z0;
      else p.z = z1;
    }
  }

  update(dt) {
    if (this.flying) {
      this._updateFlight(dt);
      return;
    }
    this._easeFov(dt, this.baseFov);
    const k = this.keys;
    const riding = this.ride !== null;
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight') || !!this.input?.run;
    const speed = riding ? this.rideSpeed : (sprint ? this.runSpeed : this.walkSpeed);

    let fwd = 0, side = 0;
    if (this.locked && !this.uiBlocked) {
      if (k.has('KeyW') || k.has('ArrowUp')) fwd += 1;
      if (k.has('KeyS') || k.has('ArrowDown')) fwd -= 1;
      if (k.has('KeyD') || k.has('ArrowRight')) side += 1;
      if (k.has('KeyA') || k.has('ArrowLeft')) side -= 1;
      if (this.input) {
        this.input.readMove(this._analogMove);
        fwd += this._analogMove.forward;
        side += this._analogMove.side;
      }
      fwd = clamp(fwd, -1, 1);
      side = clamp(side, -1, 1);
    }

    /* On the machine A and D steer rather than strafe.  A scooter that slides
     * sideways at 7.65 m/s is the one artifact a first-person ride cannot get
     * away with: the machine is *in* the frame, so it is unmissable -- and the
     * heading is the yaw, so there is nowhere to hide it either.  The mouse
     * still steers; this is the second way, for turning without swinging the
     * whole view round. */
    if ((riding || this.thirdPerson) && side) this.yaw -= side * RIDE.steer * dt;

    this._forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    if (riding) {
      // no lateral component at all: the machine only goes where it points
      this._wish.copy(this._forward)
        .multiplyScalar(fwd > 0 ? speed : fwd < 0 ? -RIDE.reverse : 0);
    } else if (this.thirdPerson) {
      this._wish.copy(this._forward)
        .multiplyScalar(fwd > 0 ? speed : fwd < 0 ? -speed : 0);
    } else {
      this._wish
        .copy(this._forward).multiplyScalar(fwd)
        .addScaledVector(this._right, side);
      if (this._wish.lengthSq() > 1e-6) this._wish.normalize().multiplyScalar(speed);
    }

    /* Critically-damped approach to the wish velocity: responsive but never
     * twitchy.  The walker's 13 would take the machine to 27 km/h in about a
     * tenth of a second, which is a teleport rather than a throttle, so riding
     * ramps far more gently -- and brakes harder than it coasts, because S has
     * to be able to stop you before the thing you are looking at. */
    const accel = riding
      ? (fwd > 0 ? 5.0 : fwd < 0 ? 9.0 : 3.6)
      : (this._wish.lengthSq() > 1e-6 ? 13 : 16);
    const a = 1 - Math.exp(-accel * dt);
    this.vel.x += (this._wish.x - this.vel.x) * a;
    this.vel.z += (this._wish.z - this.vel.z) * a;

    const feetY = this.world.heightAt(this.pos.x, this.pos.z);
    const colliders = this.world.colliders;

    // Longitude lines converge toward the poles, so a metre of x is only
    // cos(lat) metres of ground. Scale it back up to keep walking speed even.
    const lonScale = 1 / Math.max(0.25, Math.cos(this.pos.z / R));
    const stepX = this.vel.x * dt * lonScale;
    const stepZ = this.vel.z * dt;
    // sub-step so fast sprinting can't tunnel through thin walls
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(stepX), Math.abs(stepZ)) / 0.18));
    const blockedAt = this.world.blockedAt;
    for (let i = 0; i < n; i++) {
      const px = this.pos.x;
      this.pos.x += stepX / n;
      this._resolve(colliders, feetY);
      // deep water and mountainsides stop the step, one axis at a time so you slide along them
      if (blockedAt && blockedAt(this.pos.x, this.pos.z)) this.pos.x = px;
      const pz = this.pos.z;
      this.pos.z += stepZ / n;
      this._resolve(colliders, feetY);
      if (blockedAt && blockedAt(this.pos.x, this.pos.z)) this.pos.z = pz;
    }

    /* The machine's nose.  Pushed out of anything the seat is already clear
     * of, and the push translated back into the body -- a slide, not a pivot,
     * which is stable where turning the machine out of a corner would not be.
     * The seat is then re-resolved, because moving it can have put it back
     * inside something. */
    if (riding) {
      const p = this._probe.copy(this.pos).addScaledVector(this._forward, RIDE.nose);
      const px = p.x, pz = p.z;
      this._resolveAt(p, colliders, feetY, RIDE.noseR);
      this.pos.x += p.x - px;
      this.pos.z += p.z - pz;
      this._resolve(colliders, feetY);
    }

    // x wraps forever: walk far enough east and you come back to the crossing
    this.pos.x = wrapX(this.pos.x);
    const bounds = this.world.bounds;
    this.pos.z = clamp(this.pos.z, bounds.z0, bounds.z1);

    /* Passing the current feet height is what lets an elevated platform be
     * walked under as well as on: `heightAt` only offers a platform within a
     * step of where you already are. */
    const targetY = this.world.heightAt(this.pos.x, this.pos.z, this.pos.y);
    this.pos.y += (targetY - this.pos.y) * (1 - Math.exp(-18 * dt));

    const moving = Math.hypot(this.vel.x, this.vel.z);

    /* Bank into the turn.
     *
     * `rotation.z` on the camera is a rotation about its own backward axis, so
     * a positive one tilts the head *left* -- and yaw grows to the left too,
     * which is why the sign here is not inverted.  Smoothed, because the mouse
     * arrives in spikes and an unsmoothed bank flickers; scaled by how fast the
     * machine is actually going, because leaning while stationary is a stunt.
     * `ebike.js` reads `roll` back off the player to lean the machine with it. */
    const raw = (this.yaw - this._prevYaw) / Math.max(dt, 1e-4);
    this._prevYaw = this.yaw;
    this.yawRate += (raw - this.yawRate) * (1 - Math.exp(-9 * dt));
    const bank = riding
      ? clamp(this.yawRate, -2.6, 2.6) * 0.05 * Math.min(moving / this.rideSpeed, 1)
      : 0;
    this.roll += (bank - this.roll) * (1 - Math.exp(-7 * dt));

    this.bob += dt * moving * (sprint ? 8.2 : 6.4);
    this.applyCamera(moving);
  }

  /**
   * Place the camera on the planet surface.
   *
   * The simulation stays in flat (x, z) authoring space -- collision, height
   * queries and the street centreline all work unchanged. Only the presentation
   * is spherical: the flat point becomes a surface point, and the tangent frame
   * becomes the camera's basis, so "up" is always away from the planet centre.
   */
  applyCamera(moving) {
    if (this.thirdPerson) return;
    /* No head bob on the machine: the walk cycle is a walk cycle, and at three
     * times walking pace it reads as a lurch rather than as footsteps. */
    const riding = this.ride !== null;
    const amp = riding ? 0 : Math.min(moving / this.walkSpeed, 1) * 0.014;
    /* Flying: no footsteps, but a slow float while hovering and a faint sway. */
    const hover = this.flying ? Math.max(0, 1 - this.flightSpeed) : 0;
    const eye = this.pos.y + (riding ? RIDE.eye : EYE) + Math.sin(this.bob) * amp
      + (this.flying ? Math.sin(this._flyBob * 1.7) * 0.035 * hover : 0);

    const b = basisAt(this.pos.x, this.pos.z, this._up, this._east, this._north);
    this._basis.makeBasis(this._east, this._up, this._north);
    this._surfaceQ.setFromRotationMatrix(this._basis);

    this._localE.set(this.pitch, this.yaw, this.roll + Math.sin(this.bob * 0.5) * amp * 0.35
      + (this.flying ? Math.sin(this._flyBob * 0.8) * 0.012 * (0.4 + hover) : 0), 'YXZ');
    this._localQ.setFromEuler(this._localE);

    positionAt(this.pos.x, eye, this.pos.z, this.camera.position);
    this.camera.quaternion.copy(this._surfaceQ).multiply(this._localQ);
    // up follows the surface, so the whole frame rolls as you walk round
    this.camera.up.copy(b.up);
  }

  /** Ray-test the interactable list; returns the closest one in range. */
  pick(interactables) {
    if (!interactables.length) {
      this.hovered = null;
      return null;
    }
    this.raycaster.set(
      this.camera.position,
      this._forward.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
    );
    this._pickMeshes.length = interactables.length;
    for (let i = 0; i < interactables.length; i += 1) this._pickMeshes[i] = interactables[i].hitbox;
    const hits = this.raycaster.intersectObjects(this._pickMeshes, false);
    this.hovered = hits.length ? interactables[this._pickMeshes.indexOf(hits[0].object)] : null;
    return this.hovered;
  }
}
