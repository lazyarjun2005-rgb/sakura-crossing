import * as THREE from 'three';
import { basisAt, positionAt } from '../world/planet.js';

const DEFAULT_DISTANCE = 4.0;
const MIN_DISTANCE = 2.4;
const MAX_DISTANCE = 7.5;
const TARGET_HEIGHT = 1.05;
const LOOK_SENSITIVITY = 0.0022;
const FOLLOW_RATE = 12;
const PITCH_MIN = -0.45;
const PITCH_MAX = 0.95;
const FLY_HIP = 0.95;          // pivot height of the flying character (matches FLY.hip)
const FLY_FOLLOW = 7;          // looser than the ground's 12: the camera trails a little at speed

const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _back = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();

export class ThirdPersonCamera {
  constructor(camera, player, world, domElement) {
    this.camera = camera;
    this.player = player;
    this.world = world;
    this.domElement = domElement;
    this.active = false;
    this.distance = DEFAULT_DISTANCE;
    this.pitch = 0.18;
    this.orbitYaw = 0;
    this.movementYaw = player.yaw;
    this.movementForward = new THREE.Vector3(0, 0, -1);
    this.movementRight = new THREE.Vector3(1, 0, 0);
    this.targetWorldPosition = new THREE.Vector3();
    this.cameraWorldPosition = new THREE.Vector3();
    this.desiredDistance = DEFAULT_DISTANCE;
    this.actualDistance = DEFAULT_DISTANCE;
    this.collisionBlocked = false;
    this.characterVisible = false;
    this._current = new THREE.Vector3();
    this._current.copy(camera.position);
    this._bindWheel();
  }

  _bindWheel() {
    this.domElement?.addEventListener('wheel', (event) => {
      if (!this.active || !this.player.locked) return;
      event.preventDefault();
      this.distance = THREE.MathUtils.clamp(
        this.distance + event.deltaY * 0.004,
        MIN_DISTANCE,
        MAX_DISTANCE,
      );
    }, { passive: false });
  }

  setActive(on) {
    this.active = on;
    if (on) {
      this.orbitYaw = 0;
      this.pitch = 0.18;
      this.movementYaw = this.player.yaw;
      this._current.copy(this.camera.position);
    }
  }

  handleLook(dx, dy) {
    if (!this.active) return;
    this.orbitYaw -= dx * LOOK_SENSITIVITY;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - dy * LOOK_SENSITIVITY,
      PITCH_MIN,
      PITCH_MAX,
    );
  }

  handleZoom(delta) {
    if (!this.active) return;
    this.distance = THREE.MathUtils.clamp(
      this.distance + delta * 0.012,
      MIN_DISTANCE,
      MAX_DISTANCE,
    );
  }

  /**
   * Flight chase camera.  The mouse steers the player (yaw and pitch) instead
   * of orbiting, so the camera simply sits behind the flight direction: look up
   * and it swings below you, dive and it rises above.  It pulls back and lags a
   * little with speed, looks slightly ahead of the character so you can see where
   * you are going, and rolls with the bank.
   */
  _updateFlight(dt) {
    const p = this.player;
    basisAt(p.pos.x, p.pos.z, _up, _east, _north);
    positionAt(p.pos.x, p.pos.y + FLY_HIP, p.pos.z, _target);
    this.targetWorldPosition.copy(_target);

    const cp = Math.cos(p.pitch);
    const sp = Math.sin(p.pitch);
    _forward.copy(_north).multiplyScalar(-Math.cos(p.yaw) * cp)
      .addScaledVector(_east, -Math.sin(p.yaw) * cp)
      .addScaledVector(_up, sp)
      .normalize();
    _right.crossVectors(_forward, _up).normalize();
    this.movementForward.copy(_forward);
    this.movementRight.copy(_right);

    const spd = Math.min(p.flightSpeed, 1.3);
    const dist = this.distance * (1.12 + 0.22 * spd);
    _desired.copy(_target)
      .addScaledVector(_forward, -dist)
      .addScaledVector(_up, 0.14 * dist + 0.2);

    this._current.lerp(_desired, 1 - Math.exp(-FLY_FOLLOW * Math.min(dt, 0.05)));
    this.camera.position.copy(this._current);
    this.camera.up.copy(_up);
    // aim a little ahead of the character, so it sits low in the frame
    _back.copy(_target).addScaledVector(_forward, 1.6 + 1.4 * spd);
    this.camera.lookAt(_back);
    this.camera.rotateZ(p.roll * 0.6);
    this.cameraWorldPosition.copy(this.camera.position);
    this.actualDistance = this.camera.position.distanceTo(_target);
    this.collisionBlocked = false;
  }

  update(dt, characterRoot = null) {
    if (!this.active) return;
    if (this.player.flying) {
      this._updateFlight(dt);
      this.characterVisible = !!characterRoot?.visible;
      return;
    }

    if (characterRoot) {
      characterRoot.updateMatrixWorld(true);
      characterRoot.getWorldPosition(_target);
      basisAt(this.player.pos.x, this.player.pos.z, _up, _east, _north);
    } else {
      basisAt(this.player.pos.x, this.player.pos.z, _up, _east, _north);
      positionAt(this.player.pos.x, this.player.pos.y + TARGET_HEIGHT, this.player.pos.z, _target);
    }

    _target.addScaledVector(_up, characterRoot ? TARGET_HEIGHT : 0);
    this.targetWorldPosition.copy(_target);

    const yaw = this.player.yaw + this.orbitYaw;
    this.movementYaw = yaw;
    _forward.copy(_north).multiplyScalar(-Math.cos(yaw))
      .addScaledVector(_east, -Math.sin(yaw)).normalize();
    _right.crossVectors(_forward, _up).normalize();
    this.movementForward.copy(_forward);
    this.movementRight.copy(_right);

    const aspectFraming = this.camera.aspect > 1
      ? THREE.MathUtils.clamp(1 - (this.camera.aspect - 1) * 0.12, 0.82, 1)
      : 1;
    const viewDistance = this.distance * aspectFraming;
    const horizontal = Math.cos(this.pitch) * viewDistance;
    _back.copy(_forward).multiplyScalar(-horizontal);
    _desired.copy(_target)
      .add(_back)
      .addScaledVector(_up, Math.sin(this.pitch) * viewDistance);

    this.desiredDistance = viewDistance;
    this.collisionBlocked = false;
    // Keep the boom conservative without treating flat authoring colliders as
    // world-space geometry. A later camera-collision pass can use render rays.
    const clearDistance = this.world.colliders.some((c) =>
      Math.abs(this.player.pos.x - (c.x0 + c.x1) * 0.5) < 0.8 &&
      Math.abs(this.player.pos.z - (c.z0 + c.z1) * 0.5) < 0.8
    ) ? MIN_DISTANCE * aspectFraming : viewDistance;
    if (clearDistance !== viewDistance) {
      this.collisionBlocked = true;
      _desired.lerp(_target, 1 - clearDistance / viewDistance);
    }

    this._current.lerp(_desired, 1 - Math.exp(-FOLLOW_RATE * Math.min(dt, 0.05)));
    this.camera.position.copy(this._current);
    this.camera.up.copy(_up);
    this.camera.lookAt(_target);
    this.cameraWorldPosition.copy(this.camera.position);
    this.actualDistance = this.camera.position.distanceTo(_target);
    this.characterVisible = !!characterRoot?.visible;
  }
}
