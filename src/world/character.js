import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { basisAt, positionAt, wrapDelta } from './planet.js';
import { createCharacterAnimation } from './characterAnimation.js';
import { buildRetargetedClip } from './characterRetarget.js';

const MODEL_URL = '/models/character/player.vrm';
const MIN_HEIGHT = 1.5;
const MAX_HEIGHT = 1.8;
const DEFAULT_HEIGHT = 1.65;
const CHARACTER_FORWARD_OFFSET = Math.PI;
/* The scooter is authored with its nose along +x, while the VRM faces +z in
 * the character-root frame after VRM 0.0 rotation. A rider on the bike must
 * therefore face the nose, so the rider root gets an extra +90 degree yaw. */
const RIDE_FORWARD_OFFSET = Math.PI / 2;

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _up = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _surfaceQ = new THREE.Quaternion();
const _localQ = new THREE.Quaternion();
const _localE = new THREE.Euler();

function sceneStats(root) {
  let meshes = 0;
  let materials = 0;
  const seenMaterials = new Set();
  root.traverse((object) => {
    if (!object.isMesh) return;
    meshes++;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material) seenMaterials.add(material);
    }
  });
  materials = seenMaterials.size;
  return { meshes, materials };
}

function loadVRM() {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    loader.load(MODEL_URL, (gltf) => {
      if (!gltf.userData.vrm) {
        reject(new Error(`VRM metadata was not found in ${MODEL_URL}`));
        return;
      }
      resolve({ gltf, vrm: gltf.userData.vrm });
    }, undefined, reject);
  });
}

function normalizeHeight(root) {
  root.updateMatrixWorld(true);
  _box.setFromObject(root);
  const sourceHeight = _box.max.y - _box.min.y;
  if (!Number.isFinite(sourceHeight) || sourceHeight <= 0) {
    throw new Error('VRM character has no measurable height');
  }

  const targetHeight = THREE.MathUtils.clamp(sourceHeight, MIN_HEIGHT, MAX_HEIGHT);
  const scale = targetHeight / sourceHeight;
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  _box.setFromObject(root);
  _box.getCenter(_center);
  const footOffset = -_box.min.y;
  root.position.set(0, 0, 0);

  return { sourceHeight, height: targetHeight, scale, footOffset };
}

function createCharacterRoot(vrm) {
  const root = new THREE.Group();
  root.name = 'playerCharacter';
  root.add(vrm.scene);
  return root;
}


  /**
   * The flying character.  It is pivoted about the HIPS, not the feet, so
   * tilting it forward banks it through the air around its centre of mass
   * instead of swinging the head out on a lever.  The tilt follows the actual
   * direction of travel (level flight is nearly prone, a climb is upright, a dive
   * is head-down) and relaxes toward a slight lean when hovering; the bank follows
   * the player's turn rate; the facing follows the view.  The limbs are posed in
   * the body frame by `characterAnimation.updateFlying`.
   */
function updateFlying(runtime, player, delta) {
    const dt = Math.min(delta, 0.05);
    const scale = runtime.root.scale.x;
    const hipH = runtime.hipOffset.y * scale;

    const turn = Math.atan2(Math.sin(player.yaw - runtime.facingYaw), Math.cos(player.yaw - runtime.facingYaw));
    runtime.facingYaw += turn * (1 - Math.exp(-10 * dt));

    const h = Math.hypot(player.vel.x, player.vel.z);
    const v = player.vel.y;
    const f = THREE.MathUtils.clamp(player.flightSpeed, 0, 1);
    const along = player.vel.x * -Math.sin(player.yaw) + player.vel.z * -Math.cos(player.yaw);
    const motion = Math.atan2(h, v);                       // 0 straight up, PI/2 level, >PI/2 diving
    const eased = f * f * (3 - 2 * f);
    let tilt = THREE.MathUtils.lerp(0.14, THREE.MathUtils.clamp(motion, 0.2, 1.75) * 0.94, eased);
    if (along < -0.5) tilt = -0.18;                        // backing up: lean back
    runtime.flyTilt = (runtime.flyTilt ?? 0) + (tilt - (runtime.flyTilt ?? 0)) * (1 - Math.exp(-5 * dt));
    const bankTarget = -player.roll * 1.35;
    runtime.flyBank = (runtime.flyBank ?? 0) + (bankTarget - (runtime.flyBank ?? 0)) * (1 - Math.exp(-6 * dt));

    _localE.set(runtime.flyTilt, runtime.facingYaw + CHARACTER_FORWARD_OFFSET, runtime.flyBank, 'YXZ');
    _localQ.setFromEuler(_localE);
    runtime.root.quaternion.copy(_surfaceQ).multiply(_localQ);

    const bob = Math.sin(performance.now() * 0.0017) * 0.03 * (1 - f);
    positionAt(
      player.pos.x,
      player.pos.y + (runtime.stats?.footOffset ?? 0) + hipH + bob,
      player.pos.z,
      runtime.root.position,
    );
    _center.copy(runtime.hipOffset).applyQuaternion(runtime.root.quaternion).multiplyScalar(scale);
    runtime.root.position.sub(_center);
    runtime.root.updateMatrixWorld(true);

    // the walk/run clip must not fight the pose
    if (runtime.currentAction) {
      runtime.currentAction.stop();
      runtime.currentAction = null;
    }
    runtime.currentLocomotion = 'idle';
    runtime.currentState = 'fly';
    if (!runtime.animationDisabled) {
      try {
        runtime.animation?.updateFlying(delta, f, THREE.MathUtils.clamp(v / 4.6, -1, 1));
      } catch (error) {
        runtime.animationDisabled = true;
        console.error('Character animation disabled after a flight pose error:', error);
      }
    }
    runtime.vrm.update(delta);
    try { runtime.animation?.applySecondary?.(); } catch { /* secondary motion is optional */ }
  }

export function createCharacter({ scene, player }) {
  const runtime = {
    root: null,
    vrm: null,
    stats: null,
    animation: null,
    mixer: null,
    actions: { idle: null, walk: null, run: null },
    clips: { idle: null, walk: null, run: null },
    currentAction: null,
    currentState: 'idle',
    currentLocomotion: 'idle',
    idleAction: null,
    idleClip: null,
    idlePlaying: false,
    idleClipError: null,
    facingYaw: player.yaw,
    animationDisabled: false,
    hipOffset: new THREE.Vector3(0, 0.8, 0),
    ready: null,
    visible: false,
    disposed: false,
    async load() {
      const { vrm } = await loadVRM();
      if (runtime.disposed) return null;

      VRMUtils.rotateVRM0(vrm);
      const root = createCharacterRoot(vrm);
      root.visible = runtime.visible;
      const dimensions = normalizeHeight(root);
      const stats = sceneStats(root);
      const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
      if (hips) {
        root.updateMatrixWorld(true);
        hips.getWorldPosition(_center);
        root.worldToLocal(_center);
        runtime.hipOffset.copy(_center);
      }
      scene.add(root);

      runtime.root = root;
      runtime.vrm = vrm;
      runtime.stats = { ...dimensions, ...stats, model: MODEL_URL };
      runtime.animation = createCharacterAnimation(vrm);
      runtime.stats.normalizedBones = runtime.animation.boneNames;

      /* Clips are optional and loaded independently. Any failure leaves that
       * state on the procedural fallback; the world keeps rendering. */
      const mixer = new THREE.AnimationMixer(vrm.scene);
      runtime.mixer = mixer;
      const loadClip = async (url, opts, key) => {
        try {
          const clip = await buildRetargetedClip(vrm, url, `${key}_clip`, opts);
          const action = mixer.clipAction(clip);
          action.setLoop(THREE.LoopRepeat, Infinity);
          runtime.clips[key] = clip;
          runtime.actions[key] = action;
          return clip;
        } catch (error) {
          runtime.clips[key] = null;
          runtime.actions[key] = null;
          console.warn(`Animation clip "${key}" unavailable; procedural fallback for it:`, error);
          return null;
        }
      };
      /* Idle keeps the VRM rest lower body (neutral stance); walk and run drive
       * the legs too. horizontal root translation is dropped in the retarget. */
      await loadClip('/animations/character/idle.glb', { legs: false, hips: false }, 'idle');
      await loadClip('/animations/character/walk.glb', { hips: false, legs: true, arms: false, legSwing: 0.93 }, 'walk');
      await loadClip('/animations/character/run.glb', { hips: false, legs: true, arms: false }, 'run');
      runtime.idleAction = runtime.actions.idle;
      runtime.idleClip = runtime.clips.idle;
      if (!runtime.idleAction) runtime.idleClipError = 'idle clip unavailable';
      runtime.stats.clips = Object.keys(runtime.actions).filter((k) => runtime.actions[k]);

      runtime.update(0);
      return runtime;
    },
    update(delta, riderAnchor = null) {
      if (!runtime.root || !runtime.vrm) return;
      runtime.root.visible = runtime.visible;
      if (!runtime.visible) return;

      const b = basisAt(
        player.pos.x,
        player.pos.z,
        _up,
        _east,
        _north,
      );
      _basis.makeBasis(_east, _up, _north);
      _surfaceQ.setFromRotationMatrix(_basis);

      if (player.flying) {
        updateFlying(runtime, player, delta);
        return;
      }
      runtime.flyTilt = 0;
      runtime.flyBank = 0;
      const speed = Math.hypot(player.vel.x, player.vel.z);
      if (speed > 0.05) {
        const desired = Math.atan2(-player.vel.x, -player.vel.z);
        const turnDelta = Math.atan2(
          Math.sin(desired - runtime.facingYaw),
          Math.cos(desired - runtime.facingYaw),
        );
        runtime.facingYaw += turnDelta * (1 - Math.exp(-12 * Math.min(delta, 0.05)));
      }
      _localE.set(0, runtime.facingYaw + CHARACTER_FORWARD_OFFSET, 0, 'YXZ');
      _localQ.setFromEuler(_localE);

      if (riderAnchor && player.ride) {
        riderAnchor.updateMatrixWorld(true);
        riderAnchor.getWorldPosition(runtime.root.position);
        runtime.root.quaternion.copy(riderAnchor.getWorldQuaternion(_localQ));
        _localE.set(0, RIDE_FORWARD_OFFSET, 0, 'YXZ');
        runtime.root.quaternion.multiply(_localQ.setFromEuler(_localE));
        _center.copy(runtime.hipOffset)
          .applyQuaternion(runtime.root.quaternion)
          .multiplyScalar(runtime.root.scale.x);
        runtime.root.position.sub(_center);
      } else {
        positionAt(
          player.pos.x,
          player.pos.y + (runtime.stats?.footOffset ?? 0),
          player.pos.z,
          runtime.root.position,
        );
      runtime.root.quaternion.copy(_surfaceQ).multiply(_localQ);
      }
      runtime.root.updateMatrixWorld(true);
      const speedNow = Math.hypot(player.vel.x, player.vel.z);
      const forwardX = -Math.sin(player.yaw), forwardZ = -Math.cos(player.yaw);
      const forwardSpeed = player.vel.x * forwardX + player.vel.z * forwardZ;
      /* Measured displacement, not velocity, so holding against a wall does not
       * play a full-speed cycle. */
      if (runtime._lastX === undefined) { runtime._lastX = player.pos.x; runtime._lastZ = player.pos.z; }
      const moveDx = wrapDelta(player.pos.x, runtime._lastX);
      const moveDz = player.pos.z - runtime._lastZ;
      runtime._lastX = player.pos.x;
      runtime._lastZ = player.pos.z;
      const actualSpeed = delta > 0 ? Math.hypot(moveDx, moveDz) / delta : 0;

      /* Choose locomotion state with hysteresis so the clip does not flicker
       * between walk and run near the threshold. */
      let desired = 'idle';
      if (!player.ride && actualSpeed >= 0.08) {
        const wasRun = runtime.currentLocomotion === 'run';
        desired = wasRun
          ? (actualSpeed < 3.5 ? 'walk' : 'run')
          : (actualSpeed > 4.1 ? 'run' : 'walk');
      }

      /* Hybrid: walk/run use the mixer for torso+legs and procedural arms for
       * visible, correctly-opposed swing; idle and ride are fully procedural. */
      const wantedAction = (!player.ride && desired !== 'idle') ? runtime.actions[desired] : null;
      if (wantedAction) {
        if (runtime.currentAction !== wantedAction) {
          if (runtime.currentAction) runtime.currentAction.fadeOut(0.2);
          wantedAction.reset().setEffectiveWeight(1).fadeIn(0.2).play();
          runtime.currentAction = wantedAction;
        }
        const ref = desired === 'run' ? 5.1 : 2.55;
        const dir = (desired === 'walk' && forwardSpeed < -0.05) ? -1 : 1;
        wantedAction.timeScale = THREE.MathUtils.clamp(actualSpeed / ref, 0.6, 1.6) * dir;
        runtime.mixer.update(delta);
        runtime.animation?.applyTorso?.(desired, actualSpeed);
        runtime.animation?.applyArms?.(desired, actualSpeed);
        runtime.currentLocomotion = desired;
        runtime.currentState = desired;
        if (runtime.animation) runtime.animation.state.current = desired;
      } else {
        /* Entering ride (or a missing clip): stop the clip immediately so the
         * procedural poser is the only writer. */
        if (runtime.currentAction) {
          runtime.currentAction.stop();
          runtime.currentAction = null;
        }
        runtime.currentLocomotion = 'idle';
        runtime.currentState = player.ride
          ? (actualSpeed < 0.08 ? 'rideIdle' : 'rideMove')
          : 'idle';
        if (!runtime.animationDisabled) {
          try {
            runtime.animation?.update(
              delta,
              speedNow,
              player.ride !== null,
              forwardSpeed,
              riderAnchor,
            );
          } catch (error) {
            runtime.animationDisabled = true;
            runtime.animationError = error;
            console.error('Character animation disabled after an update error:', error);
          }
        }
      }
      runtime.vrm.update(delta);
      try {
        runtime.animation?.applySecondary?.();
      } catch (error) {
        /* Secondary motion is optional; never let it stop the frame. */
      }
    },
    setVisible(visible) {
      runtime.visible = visible;
      if (visible) runtime.ensureLoaded();
      if (runtime.root) runtime.root.visible = visible;
    },
    get animationState() {
      return runtime.currentState;
    },
    get clipInfo() {
      return {
        idle: !!runtime.actions.idle,
        walk: !!runtime.actions.walk,
        run: !!runtime.actions.run,
        tracks: {
          idle: runtime.clips.idle?.tracks?.length ?? 0,
          walk: runtime.clips.walk?.tracks?.length ?? 0,
          run: runtime.clips.run?.tracks?.length ?? 0,
        },
        state: runtime.currentState,
        locomotion: runtime.currentLocomotion,
      };
    },
    get animationDiagnostics() {
      return runtime.animation?.diagnostics ?? null;
    },
    get idleClipInfo() {
      return {
        ready: !!runtime.idleClip,
        playing: runtime.idlePlaying,
        tracks: runtime.idleClip?.tracks?.length ?? 0,
        duration: runtime.idleClip?.duration ?? 0,
        error: runtime.idleClipError ? String(runtime.idleClipError) : null,
      };
    },
    dispose() {
      if (runtime.disposed) return;
      runtime.disposed = true;
      if (runtime.root) {
        scene.remove(runtime.root);
        VRMUtils.deepDispose(runtime.root);
      }
      runtime.root = null;
      runtime.vrm = null;
    },
  };

  /* The VRM is ~16 MB and its decode + GPU upload is a visible hitch.  It is
   * only needed in third person, so it loads on demand (first toggle), or --
   * on desktop-class connections -- in idle time a few seconds after start so
   * the toggle is usually instant.  Phones and Save-Data users wait for the
   * toggle instead of paying for it up front. */
  runtime.ensureLoaded = () => {
    if (!runtime.ready) {
      runtime.ready = runtime.load().catch((error) => {
        runtime.error = error;
        console.error('Failed to load player VRM:', error);
        return null;
      });
    }
    return runtime.ready;
  };
  const saveData = navigator.connection?.saveData === true;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  if (!saveData && !coarse) {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    setTimeout(() => idle(() => runtime.ensureLoaded(), { timeout: 4000 }), 6000);
  }
  return runtime;
}
