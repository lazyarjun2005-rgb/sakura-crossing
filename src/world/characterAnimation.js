import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 * Humanoid posing for the VRM player.
 *
 * Body frame (calibrated, not guessed): after VRM 0.0 rotation the model
 * faces **root-local +Z**, so its anatomical right is root-local **-X**.
 * Getting that sign wrong is what made the arms and the scooter elbows cross
 * in earlier rounds.
 *
 *   _rootUp      = +Y
 *   _rootRight   = -X   (anatomical right)
 *   _rootForward = +Z   (anatomical forward)
 *
 * Limbs are aimed by direction from cached rest data (independent of the
 * T-pose rest), so the character stays upright and limbs never flip.
 *
 * Ownership:
 *   - idle / ride / procedural fallback : `update()` writes all bones.
 *   - walk / run with a clip            : the mixer writes torso+legs; only
 *                                         `applyArms()` writes the arms.
 *   - `applySecondary()` always writes the skirt (skinned to the thighs).
 * ------------------------------------------------------------------ */

const _rootQ = new THREE.Quaternion();
const _rootInvQ = new THREE.Quaternion();
const _restWorldQ = new THREE.Quaternion();
const _deltaQ = new THREE.Quaternion();
const _parentWorldQ = new THREE.Quaternion();
const _parentInvQ = new THREE.Quaternion();
const _offsetQ = new THREE.Quaternion();
const _desiredLocalQ = new THREE.Quaternion();
const _desiredWorldQ = new THREE.Quaternion();
const _tmpQa = new THREE.Quaternion();
const _tmpQb = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _rootUp = new THREE.Vector3();
const _rootRight = new THREE.Vector3();
const _rootForward = new THREE.Vector3();
const _restDir = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const _goal = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _reach = new THREE.Vector3();

/* Scooter bike-local targets, measured from makeScooter() (streetprops.js).
 * Bike is authored along +x (nose +x), up +y, rider-right +z. */
const GRIP_LOCAL = {
  left: new THREE.Vector3(0.38, 1.00, -0.22),
  right: new THREE.Vector3(0.38, 1.00, 0.22),
};
const FOOT_LOCAL = {
  left: new THREE.Vector3(0.06, 0.31, -0.12),
  right: new THREE.Vector3(0.06, 0.31, 0.12),
};

const RIDE = { lean: 0.39, armPoleOut: 0.4 };

const BONES = [
  ['hips', 'hips'],
  ['spine', 'spine'], ['chest', 'chest'], ['upperChest', 'upperChest'],
  ['neck', 'neck'], ['head', 'head'],
  ['leftShoulder', 'leftShoulder'], ['rightShoulder', 'rightShoulder'],
  ['leftUpperArm', 'leftUpperArm'], ['rightUpperArm', 'rightUpperArm'],
  ['leftLowerArm', 'leftLowerArm'], ['rightLowerArm', 'rightLowerArm'],
  ['leftHand', 'leftHand'], ['rightHand', 'rightHand'],
  ['leftUpperLeg', 'leftUpperLeg'], ['rightUpperLeg', 'rightUpperLeg'],
  ['leftLowerLeg', 'leftLowerLeg'], ['rightLowerLeg', 'rightLowerLeg'],
  ['leftFoot', 'leftFoot'], ['rightFoot', 'rightFoot'],
  ['leftToes', 'leftToes'], ['rightToes', 'rightToes'],
];

const CHAIN_CHILD = {
  hips: 'spine', spine: 'chest', chest: 'upperChest', upperChest: 'neck', neck: 'head',
  leftShoulder: 'leftUpperArm', leftUpperArm: 'leftLowerArm', leftLowerArm: 'leftHand',
  rightShoulder: 'rightUpperArm', rightUpperArm: 'rightLowerArm', rightLowerArm: 'rightHand',
  leftUpperLeg: 'leftLowerLeg', leftLowerLeg: 'leftFoot', leftFoot: 'leftToes',
  rightUpperLeg: 'rightLowerLeg', rightLowerLeg: 'rightFoot', rightFoot: 'rightToes',
};

function measure(vrm, root) {
  const humanoid = vrm.humanoid;
  if (!humanoid) return new Map();
  root.updateMatrixWorld(true);
  root.getWorldQuaternion(_rootQ);
  _rootInvQ.copy(_rootQ).invert();

  const nodes = new Map();
  for (const [name, key] of BONES) {
    const node = humanoid.getNormalizedBoneNode(key);
    if (node) nodes.set(name, node);
  }

  const result = new Map();
  for (const [name, node] of nodes) {
    const worldQ = node.getWorldQuaternion(new THREE.Quaternion());
    result.set(name, {
      node,
      rest: node.quaternion.clone(),
      restLocalQ: _rootInvQ.clone().multiply(worldQ),
      restDirectionLocal: new THREE.Vector3(0, 1, 0),
      length: 0,
    });
  }
  for (const name of Object.keys(CHAIN_CHILD)) {
    const entry = result.get(name);
    const child = result.get(CHAIN_CHILD[name]);
    if (!entry || !child) continue;
    const a = entry.node.getWorldPosition(new THREE.Vector3());
    const b = child.node.getWorldPosition(new THREE.Vector3());
    entry.length = a.distanceTo(b);
    entry.restDirectionLocal.copy(b).sub(a).applyQuaternion(_rootInvQ).normalize();
  }
  return result;
}

function finite(v) {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
    && Number.isFinite(v.w ?? 0);
}

function aimBone(entry, worldDir, rootQ, strength) {
  if (!entry || !entry.node) return false;
  if (!finite(worldDir)) return false;
  const len = worldDir.length();
  if (len < 1e-6) return false;
  _restDir.copy(entry.restDirectionLocal).applyQuaternion(rootQ).normalize();
  _dir.copy(worldDir).multiplyScalar(1 / len);
  _deltaQ.setFromUnitVectors(_restDir, _dir);
  _restWorldQ.copy(rootQ).multiply(entry.restLocalQ);
  _desiredLocalQ.copy(_deltaQ).multiply(_restWorldQ);
  entry.node.parent.getWorldQuaternion(_parentWorldQ);
  _parentInvQ.copy(_parentWorldQ).invert();
  _desiredLocalQ.premultiply(_parentInvQ);
  if (!finite(_desiredLocalQ)) return false;
  entry.node.quaternion.slerp(_desiredLocalQ, strength);
  return true;
}

function offsetBone(entry, axis, amount, strength = 0.2) {
  if (!entry || !entry.node) return;
  _offsetQ.setFromAxisAngle(axis, amount);
  _desiredLocalQ.copy(entry.rest).multiply(_offsetQ);
  entry.node.quaternion.slerp(_desiredLocalQ, strength);
}

function restore(entry) {
  if (entry && entry.node) entry.node.quaternion.copy(entry.rest);
}

/* Tilt a bone UP by `angle` about the calibrated anatomical right axis.
 * Sign is derived from the body frame (the same _rootRight the arms rely on),
 * not guessed from a bone-local axis: a positive rotation lifts the face
 * toward horizontal. */
function pitchUp(entry, angle, strength = 0.2) {
  if (!entry || !entry.node) return;
  _restDir.copy(entry.restDirectionLocal).applyQuaternion(_rootQ).normalize();
  _dir.copy(_restDir).applyAxisAngle(_rootRight, angle);
  if (!aimBone(entry, _dir, _rootQ, strength)) restore(entry);
}

function solveTwoBone(upper, lower, endTarget, pole, rootQ, strength) {
  if (!upper || !lower || upper.length <= 0 || lower.length <= 0) return null;
  upper.node.getWorldPosition(_shoulder);
  _reach.copy(endTarget).sub(_shoulder);
  const total = upper.length + lower.length;
  const dist = _reach.length();
  if (!(dist > 1e-5)) return null;
  const clamped = Math.min(dist, total * 0.985);
  _reach.multiplyScalar(clamped / dist);
  _wrist.copy(_shoulder).add(_reach);
  _dir.copy(_reach).multiplyScalar(1 / clamped);
  _pole.copy(pole).addScaledVector(_dir, -pole.dot(_dir));
  if (_pole.lengthSq() < 1e-6) _pole.copy(_rootUp);
  _pole.normalize();
  const cos = THREE.MathUtils.clamp(
    (upper.length ** 2 + clamped ** 2 - lower.length ** 2) / (2 * upper.length * clamped), -1, 1,
  );
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
  _elbow.copy(_shoulder).addScaledVector(_dir, cos * upper.length)
    .addScaledVector(_pole, sin * upper.length);
  _tmpA.copy(_elbow).sub(_shoulder);
  if (!aimBone(upper, _tmpA, rootQ, strength)) { restore(upper); return null; }
  upper.node.updateMatrixWorld(true);
  _tmpB.copy(_wrist).sub(_elbow);
  aimBone(lower, _tmpB, rootQ, strength);
  return { dist, reachable: dist <= total };
}

/* Skirt is skinned to the upper legs; keep each strand's standing orientation
 * so it does not lift with a raised thigh. */
const SKIRT_PARTS = ['Front', 'Back', 'Side'];
function measureSkirt(vrm, root) {
  if (!vrm.scene) return [];
  root.updateMatrixWorld(true);
  const rq = root.getWorldQuaternion(new THREE.Quaternion());
  const rqi = rq.clone().invert();
  const out = [];
  const add = (node) => {
    if (!node) return;
    const wq = node.getWorldQuaternion(new THREE.Quaternion());
    out.push({ node, rest: node.quaternion.clone(), restLocalQ: rqi.clone().multiply(wq) });
  };
  for (const s of ['L', 'R']) {
    for (const part of SKIRT_PARTS) {
      /* Each strand is a two-bone chain; the `_end` tip lifts the most when a
       * thigh flexes, so it must be held too. Parent before child. */
      add(vrm.scene.getObjectByName(`J_Sec_${s}_Skirt${part}_01`));
      add(vrm.scene.getObjectByName(`J_Sec_${s}_Skirt${part}_end_01`));
    }
  }
  return out;
}

function lockWorldOrientation(entry, rootQ, strength) {
  if (!entry || !entry.node) return;
  _restWorldQ.copy(rootQ).multiply(entry.restLocalQ);
  entry.node.parent.getWorldQuaternion(_parentWorldQ);
  _parentInvQ.copy(_parentWorldQ).invert();
  _desiredLocalQ.copy(_parentInvQ).multiply(_restWorldQ);
  entry.node.quaternion.slerp(_desiredLocalQ, strength);
  /* Keep the chain fresh so a child tip (Skirt…_end) reads this frame's parent. */
  entry.node.updateMatrixWorld(true);
}

/* Pose a bone from its rest by a world-space pitch (about anatomical right),
 * yaw (about world up) and roll (about anatomical forward), then slerp. */
function poseBone(entry, pitch, yaw, roll, strength) {
  if (!entry || !entry.node) return;
  _restWorldQ.copy(_rootQ).multiply(entry.restLocalQ);
  _deltaQ.setFromAxisAngle(_rootUp, yaw);
  _tmpQa.setFromAxisAngle(_rootRight, pitch);
  _deltaQ.multiply(_tmpQa);
  _tmpQb.setFromAxisAngle(_rootForward, roll);
  _deltaQ.multiply(_tmpQb);
  _desiredWorldQ.copy(_deltaQ).multiply(_restWorldQ);
  entry.node.parent.getWorldQuaternion(_parentWorldQ);
  _desiredLocalQ.copy(_parentWorldQ).invert().multiply(_desiredWorldQ);
  entry.node.quaternion.slerp(_desiredLocalQ, strength);
}

/* Rotate a bone `angle` about the world up axis, preserving whatever lean it
 * already has. Used for the subtle chest counter-rotation in a stride. */
function twistWorld(entry, angle, strength) {
  if (!entry || !entry.node) return;
  entry.node.getWorldQuaternion(_desiredWorldQ);
  _deltaQ.setFromAxisAngle(_rootUp, angle);
  _desiredWorldQ.premultiply(_deltaQ);
  entry.node.parent.getWorldQuaternion(_parentWorldQ);
  _desiredLocalQ.copy(_parentWorldQ).invert().multiply(_desiredWorldQ);
  entry.node.quaternion.slerp(_desiredLocalQ, strength);
}

export function createCharacterAnimation(vrm) {
  const root = vrm.scene.parent || vrm.scene;
  const bones = measure(vrm, root);
  const skirts = measureSkirt(vrm, root);
  const get = (n) => bones.get(n);
  const state = { current: 'idle', speed: 0 };
  const diagnostics = {
    ride: { handGrip: { left: null, right: null }, footBoard: { left: null, right: null }, pelvisToSeat: null },
  };
  let time = 0;

  function frame() {
    root.getWorldQuaternion(_rootQ);
    _rootUp.set(0, 1, 0).applyQuaternion(_rootQ);
    _rootRight.set(-1, 0, 0).applyQuaternion(_rootQ);   // anatomical right
    _rootForward.set(0, 0, 1).applyQuaternion(_rootQ);   // anatomical forward
  }

  /* + = the named thigh points forward relative to the body (swing phase). */
  function legForward(k) {
    const t = get(`${k}UpperLeg`)?.node;
    const c = get(`${k}LowerLeg`)?.node;
    if (!t || !c) return 0;
    c.getWorldPosition(_tmpA);
    t.getWorldPosition(_tmpB);
    _tmpA.sub(_tmpB);
    if (_tmpA.lengthSq() < 1e-8) return 0;
    return _tmpA.normalize().dot(_rootForward);
  }

  /* The thigh's forward swing as an ANGLE from straight down (radians,
   * + = forward). Unlike the raw dot this stays meaningful at the stride
   * extremes, so it drives a visible arm swing. */
  function legAngle(k) {
    const t = get(`${k}UpperLeg`)?.node;
    const c = get(`${k}LowerLeg`)?.node;
    if (!t || !c) return 0;
    c.getWorldPosition(_tmpA);
    t.getWorldPosition(_tmpB);
    _tmpA.sub(_tmpB);
    if (_tmpA.lengthSq() < 1e-8) return 0;
    _tmpA.normalize();
    return Math.atan2(_tmpA.dot(_rootForward), -_tmpA.dot(_rootUp));
  }

  function aimLeg(side, thighAngle, kneeBend, strength = 0.3) {
    const upper = get(`${side}UpperLeg`);
    const lower = get(`${side}LowerLeg`);
    const foot = get(`${side}Foot`);
    if (!upper || !lower) return;
    _tmpA.copy(_rootForward).multiplyScalar(Math.sin(thighAngle))
      .addScaledVector(_rootUp, -Math.cos(thighAngle));
    if (!aimBone(upper, _tmpA, _rootQ, strength)) restore(upper);
    upper.node.updateMatrixWorld(true);
    const shinAngle = thighAngle - kneeBend;
    _tmpB.copy(_rootForward).multiplyScalar(Math.sin(shinAngle))
      .addScaledVector(_rootUp, -Math.cos(shinAngle));
    if (!aimBone(lower, _tmpB, _rootQ, strength)) restore(lower);
    if (foot) {
      _tmpB.copy(_rootForward).addScaledVector(_rootUp, -0.15);
      aimBone(foot, _tmpB, _rootQ, 0.5);
    }
  }

  function aimArm(side, o, strength = 0.3) {
    const upper = get(`${side}UpperArm`);
    const lower = get(`${side}LowerArm`);
    if (!upper || !lower) return;
    const s = side === 'left' ? -1 : 1;   // -right == anatomical left
    _tmpA.copy(_rootUp).multiplyScalar(-o.down)
      .addScaledVector(_rootRight, s * o.out)
      .addScaledVector(_rootForward, o.swing);
    if (!aimBone(upper, _tmpA, _rootQ, strength)) restore(upper);
    upper.node.updateMatrixWorld(true);
    if (o.elbow != null) {
      /* Held elbow: bend the forearm a fixed angle forward of the upper arm,
       * so the elbow stays ~75-100 deg while the upper arm pumps. */
      _tmpB.copy(_tmpA).normalize().applyAxisAngle(_rootRight, o.elbow);
      if (!aimBone(lower, _tmpB, _rootQ, strength)) restore(lower);
    } else {
      _tmpB.copy(_rootUp).multiplyScalar(-o.down * 0.9)
        .addScaledVector(_rootRight, s * o.out * 0.6)
        .addScaledVector(_rootForward, o.fore + o.swing * 0.3);
      if (!aimBone(lower, _tmpB, _rootQ, strength)) restore(lower);
    }
  }

  function aimTorso(lean) {
    _tmpA.copy(_rootUp).multiplyScalar(Math.cos(lean))
      .addScaledVector(_rootForward, Math.sin(lean));
    for (const n of ['spine', 'chest', 'upperChest']) {
      const e = get(n);
      if (e && !aimBone(e, _tmpA, _rootQ, 0.25)) restore(e);
    }
  }

  function poseIdle() {
    const sway = Math.sin(time * 1.3);            // slow weight shift (~4.8 s)
    const weight = (sway + 1) * 0.5;             // 1 = right support
    const hips = get('hips');
    if (hips) {
      _tmpA.copy(_rootUp).addScaledVector(_rootRight, sway * 0.06).normalize();
      if (!aimBone(hips, _tmpA, _rootQ, 0.2)) restore(hips);
    }
    for (const side of ['left', 'right']) {
      const w = side === 'right' ? weight : 1 - weight;  // support weight
      aimLeg(side, 0.13 * (1 - w), 0.05 + 0.2 * (1 - w), 0.2);
    }
    const breathe = Math.sin(time * 1.5) * 0.012;
    aimTorso(0.03 + breathe);
    aimArm('left', { out: 0.21 + breathe, down: 1.0, fore: 0.24, swing: 0.03 });
    aimArm('right', { out: 0.23 + breathe, down: 1.0, fore: 0.30, swing: 0.03 });
    /* Look horizontally forward: raise neck+head a few degrees. */
    pitchUp(get('neck'), 0.025, 0.3);
    pitchUp(get('head'), 0.035, 0.3);
  }

  function poseGait(run) {
    const freq = run ? 8.6 : 5.9;
    const cycle = time * freq;
    const phase = Math.sin(cycle);
    const thighAmp = run ? 0.5 : 0.3;
    const kneeBase = run ? 0.45 : 0.14;
    const kneeAmp = run ? 0.85 : 0.5;
    for (const side of ['left', 'right']) {
      const ph = side === 'left' ? 1 : -1;
      const thigh = ph * phase * thighAmp;
      const swingKnee = Math.max(0, Math.cos(cycle) * ph);
      aimLeg(side, thigh, kneeBase + kneeAmp * swingKnee, 0.3);
    }
    const armAmp = run ? 0.6 : 0.35;
    const down = run ? 0.75 : 1.0;
    const fore = run ? 1.2 : 0.34;
    aimArm('left', { out: 0.16, down, fore, swing: -phase * armAmp });
    aimArm('right', { out: 0.16, down, fore, swing: phase * armAmp });
    aimTorso(run ? 0.14 : 0.05);
    /* Keep the gaze level against the torso's forward lean. */
    pitchUp(get('neck'), 0.02, 0.2);
    pitchUp(get('head'), run ? 0.08 : 0.04, 0.2);
  }


  /**
   * Flying.  The character root has already been pitched forward by the caller,
   * so everything here is in the BODY's own frame: "up" is toward the head, and
   * "forward" is the way the chest faces.  That is what makes one pose serve the
   * whole range --
   *
   *   hover  (thrust 0)  upright, legs dangling with a slow sway, arms floating
   *                      out a little from the sides, like treading air
   *   cruise (thrust 1)  body prone: arms reach along the body axis (which, with
   *                      the root pitched, is straight ahead), legs trail
   *                      straight back with a small flutter, a slight arch in
   *                      the back, and the head lifted to look at the horizon
   *
   * `climb` (-1..1) opens the arms a little more when rising and tucks them when
   * diving.
   */
  function poseFly(thrust, climb) {
    const f = THREE.MathUtils.clamp(thrust, 0, 1);
    const hover = 1 - f;
    const sway = Math.sin(time * 1.7);
    const flutter = Math.sin(time * 6.2) * 0.07 * f;

    for (const side of ['left', 'right']) {
      const s = side === 'left' ? -1 : 1;
      // + = thigh forward of straight-down; trailing legs are straight (0), a touch back
      const thigh = THREE.MathUtils.lerp(0.12 + 0.07 * sway * s, -0.05, f) + flutter * s;
      const knee = THREE.MathUtils.lerp(0.34 + 0.06 * Math.sin(time * 2.3 + (s > 0 ? 1.1 : 0)), 0.1, f)
        + Math.max(0, flutter * s) * 1.4;
      aimLeg(side, thigh, knee, 0.35);
    }

    const down = THREE.MathUtils.lerp(0.86 - 0.1 * sway, -1.0, f);           // -1 = overhead / ahead
    const out = THREE.MathUtils.lerp(0.40 + 0.05 * sway, 0.2 - 0.05 * climb, f);
    const fore = THREE.MathUtils.lerp(0.18, 0.1, f);
    aimArm('left', { out, down, fore, swing: 0.02 * sway * hover }, 0.38);
    aimArm('right', { out, down, fore, swing: -0.02 * sway * hover }, 0.38);

    aimTorso(THREE.MathUtils.lerp(0.04 + 0.01 * sway, -0.14, f));            // arch at speed
    pitchUp(get('neck'), THREE.MathUtils.lerp(0.03, 0.34, f), 0.3);
    pitchUp(get('head'), THREE.MathUtils.lerp(0.04, 0.46, f), 0.3);
    twistWorld(get('chest'), 0.05 * sway * hover, 0.2);
  }

  function poseRide(riderAnchor) {
    const bike = riderAnchor.parent;
    bike.updateMatrixWorld(true);
    aimTorso(RIDE.lean);
    for (const side of ['left', 'right']) {
      const s = side === 'left' ? -1 : 1;
      const upper = get(`${side}UpperArm`);
      const lower = get(`${side}LowerArm`);
      if (upper && lower) {
        _goal.copy(GRIP_LOCAL[side]); bike.localToWorld(_goal);
        _pole.copy(_rootRight).multiplyScalar(s * RIDE.armPoleOut)
          .addScaledVector(_rootUp, -0.6).normalize();
        solveTwoBone(upper, lower, _goal, _pole, _rootQ, 0.85);
        const hand = get(`${side}Hand`)?.node;
        if (hand) { hand.getWorldPosition(_tmpA); diagnostics.ride.handGrip[side] = +_tmpA.distanceTo(_goal).toFixed(3); }
      }
      const upperLeg = get(`${side}UpperLeg`);
      const lowerLeg = get(`${side}LowerLeg`);
      const foot = get(`${side}Foot`);
      if (upperLeg && lowerLeg) {
        _goal.copy(FOOT_LOCAL[side]); bike.localToWorld(_goal);
        _tmpB.copy(_rootForward).addScaledVector(_rootUp, -0.6).normalize();
        solveTwoBone(upperLeg, lowerLeg, _goal, _tmpB, _rootQ, 0.85);
        const fn = foot?.node;
        if (fn) { fn.getWorldPosition(_tmpB); diagnostics.ride.footBoard[side] = +_tmpB.distanceTo(_goal).toFixed(3); }
        if (foot) { _tmpB.copy(_rootForward).addScaledVector(_rootUp, -0.15); aimBone(foot, _tmpB, _rootQ, 0.6); }
      }
    }
    const head = get('head');
    if (head) offsetBone(head, _axisX, -0.12, 0.2);
    /* The root already inherits the machine's roll (riderAnchor is a child of
     * the leaning `inner`), so the rider follows the lean. Give the upperChest
     * and head a small opposite roll so she reads as balancing, not bolted on. */
    const lean = bike.rotation.x;
    poseBone(get('upperChest'), 0, 0, -lean * 0.25, 0.2);
  }

  return {
    state,
    diagnostics,
    tune: RIDE,
    boneNames: [...bones.keys()],

    /** Flying pose: thrust 0..1 (speed fraction), climb -1..1 (vertical speed fraction). */
    updateFlying(delta, thrust, climb) {
      const dt = Math.min(delta, 0.05);
      time += dt;
      state.speed = thrust;
      state.current = 'fly';
      frame();
      poseFly(thrust, climb);
    },

    update(delta, speed, riding = false, forwardSpeed = speed, riderAnchor = null) {
      const dt = Math.min(delta, 0.05);
      time += dt;
      state.speed = speed;
      frame();
      if (riding && riderAnchor?.parent) {
        state.current = speed < 0.05 ? 'rideIdle' : 'rideMove';
        poseRide(riderAnchor);
      } else if (!riding && speed < 0.08) {
        state.current = 'idle';
        poseIdle();
      } else {
        const run = speed >= 3.8;
        state.current = run ? 'run' : (forwardSpeed < -0.05 ? 'walkBackward' : 'walkForward');
        poseGait(run);
      }
    },

    /* Walk/run with a clip: the mixer owns torso+legs, this owns the arms.
     * Leg phase is read back from the posed normalized thighs so the arms are
     * always opposite the legs, not just phase-guessed. */
    applyArms(mode, speed) {
      frame();
      const run = mode === 'run';
      if (run) {
        /* Jog arm pump with a held ~86 deg elbow, swinging opposite the legs. */
        const lf = legForward('left');
        const rf = legForward('right');
        aimArm('left', { out: 0.16, down: 0.75, elbow: 1.5, swing: (-lf) * 1.4 }, 0.35);
        aimArm('right', { out: 0.16, down: 0.75, elbow: 1.5, swing: (-rf) * 1.4 }, 0.35);
      } else {
        /* Walk: swing off the real posed thigh ANGLE so the arms visibly
         * counter the legs (a raw dot is tiny because the thigh points down). */
        const la = legAngle('left');
        const ra = legAngle('right');
        aimArm('left', { out: 0.18, down: 1.0, fore: 0.36, swing: (-la) * 1.25 }, 0.4);
        aimArm('right', { out: 0.18, down: 1.0, fore: 0.36, swing: (-ra) * 1.25 }, 0.4);
      }
      void speed;
    },

    /* Walk/run torso, pelvis and shoulders, all keyed to the posed leg phase.
     * The clip's torso lagged and its shoulders were static, so this drives
     * them; the run path keeps the lean-only behaviour it already had. */
    applyTorso(mode, speed) {
      frame();
      const run = mode === 'run';
      aimTorso(run ? 0.10 : 0.04);
      const lf = legForward('left');
      const rf = legForward('right');
      twistWorld(get('chest'), (rf - lf) * 0.06, 0.3);
      pitchUp(get('neck'), run ? 0.05 : 0.02, 0.25);
      pitchUp(get('head'), run ? 0.10 : 0.03, 0.25);
      if (!run) {
        const stride = THREE.MathUtils.clamp(legAngle('left') - legAngle('right'), -1.0, 1.0);
        /* Pelvis leads: forward pitch, a slight turn toward the leading leg and
         * a small drop toward the swing side. */
        const hips = get('hips');
        if (hips) {
          poseBone(hips, 0.03, -0.06 * stride, 0.03 * stride, 0.3);
          hips.node.updateMatrixWorld(true);
        }
        /* Shoulders counter the legs: leading leg forward -> opposite shoulder
         * forward, trailing shoulder back (same yaw sign on both bones). */
        poseBone(get('leftShoulder'), 0, -0.05 * stride, 0, 0.25);
        poseBone(get('rightShoulder'), 0, -0.05 * stride, 0, 0.25);
        root.updateMatrixWorld(true);
      }
      void speed;
    },

    applySecondary() {
      root.getWorldQuaternion(_rootQ);
      const seated = state.current === 'rideIdle' || state.current === 'rideMove';
      for (const sk of skirts) {
        /* While seated the flexed thighs drag the skirt up and expose the inner
         * garment; hold the front and side panels closer to their standing
         * orientation so they keep covering, but leave the back loose for folds. */
        const cover = seated && /Front|Side/.test(sk.node.name) ? 0.9 : 0.6;
        lockWorldOrientation(sk, _rootQ, cover);
      }
    },
  };
}