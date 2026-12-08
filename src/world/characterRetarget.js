import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/* ------------------------------------------------------------------ *
 * One-off retarget of a free (CC0) humanoid clip onto this VRM.
 *
 * Source: Quaternius Universal Animation Library (CC0, via KinemiQ). Its
 * rest pose is an A-pose (measured: upper-arm->forearm ≈ (0.31,-0.90,-0.30)),
 * while this VRM's rest is a T-pose. A rest-delta transfer would therefore
 * leave the VRM arms horizontal. Instead this bake transfers each bone's
 * *world direction* from the sampled clip:
 *
 *   srcDirWorld  = normalize(srcChildPos - srcBonePos)
 *   destDirWorld = R * srcDirWorld            (R maps source world -> target world)
 *   delta        = setFromUnitVectors(targetRestChildDirWorld, destDirWorld)
 *   targetWorldQ = delta * targetRestWorldQ
 *   targetLocal  = inverse(parentTargetWorldQ) * targetWorldQ
 *
 * Aiming by direction is independent of the two different rest poses and
 * avoids the arbitrary bone roll a full orientation copy would introduce.
 * Only rotations are baked (translation dropped), so the player controller
 * stays authoritative and the animation is in-place.
 *
 * Everything runs once at load. Any failure throws; the caller keeps the
 * procedural fallback.
 * ------------------------------------------------------------------ */

/* segment: [sourceBone, sourceChild, targetBoneKey, targetChildKey].
 * Aiming `targetBoneKey` so its child points along the source bone's
 * child direction. */
const SEGMENTS = [
  ['pelvis', 'spine_01', 'hips', 'spine'],
  ['spine_01', 'spine_02', 'spine', 'chest'],
  ['spine_02', 'spine_03', 'chest', 'upperChest'],
  ['spine_03', 'neck_01', 'upperChest', 'neck'],
  ['neck_01', 'Head', 'neck', 'head'],
  ['clavicle_l', 'upperarm_l', 'leftShoulder', 'leftUpperArm'],
  ['upperarm_l', 'lowerarm_l', 'leftUpperArm', 'leftLowerArm'],
  ['lowerarm_l', 'hand_l', 'leftLowerArm', 'leftHand'],
  ['clavicle_r', 'upperarm_r', 'rightShoulder', 'rightUpperArm'],
  ['upperarm_r', 'lowerarm_r', 'rightUpperArm', 'rightLowerArm'],
  ['lowerarm_r', 'hand_r', 'rightLowerArm', 'rightHand'],
  ['thigh_l', 'calf_l', 'leftUpperLeg', 'leftLowerLeg'],
  ['calf_l', 'foot_l', 'leftLowerLeg', 'leftFoot'],
  ['thigh_r', 'calf_r', 'rightUpperLeg', 'rightLowerLeg'],
  ['calf_r', 'foot_r', 'rightLowerLeg', 'rightFoot'],
];

function depthOf(object) {
  let d = 0;
  for (let p = object.parent; p; p = p.parent) d++;
  return d;
}

/**
 * Load `url` and retarget its first animation onto the VRM normalized
 * humanoid bones. Returns a THREE.AnimationClip, or throws on any problem.
 */
export async function buildRetargetedClip(vrm, url, name = 'retargeted', opts = {}) {
  if (!vrm || !vrm.humanoid) throw new Error('retarget: no VRM humanoid');
  const wantLegs = opts.legs !== false;
  const wantHips = opts.hips !== false;
  const wantArms = opts.arms !== false;
  /* Scales how far each leg segment deviates from its rest direction, so a
   * stride can be shortened by a few percent without touching its timing. */
  const legSwing = Number.isFinite(opts.legSwing) ? opts.legSwing : 1;

  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  const sourceClip = gltf.animations && gltf.animations[0];
  if (!sourceClip) throw new Error(`retarget: ${url} has no animation clip`);

  const srcScene = gltf.scene;
  srcScene.updateMatrixWorld(true);
  vrm.scene.updateMatrixWorld(true);

  const srcRootQ = srcScene.getWorldQuaternion(new THREE.Quaternion());
  const tgtRootQ = vrm.scene.getWorldQuaternion(new THREE.Quaternion());

  /* Map source-world directions into target-world directions using each
   * skeleton's own anatomical frame, NOT the two scene-root quaternions.
   * The target scene carries two non-anatomical yaws -- the character root's
   * CHARACTER_FORWARD_OFFSET and VRMUtils.rotateVRM0 on vrm.scene -- which
   * cancel each other in `tgtRootQ * srcRootQ^-1`, silently dropping the 180
   * degrees the source actually needs. That reversed the baked fore/aft (the
   * walking legs and the torso lean) while the procedural path, which reads
   * the root frame, stayed correct. Forward is measured off each foot so the
   * mapping is convention-proof; both skeletons are upright, so world +Y is up. */
  const _worldPos = (obj) => obj.getWorldPosition(new THREE.Vector3());
  const srcBasis = new THREE.Matrix4();
  const tgtBasis = new THREE.Matrix4();
  const buildBasis = (getObj, out) => {
    const up = new THREE.Vector3(0, 1, 0);
    /* Forward from the foot first; a VRM without toe bones falls back to the
     * shoulder line (right = rightArm - leftArm, forward = up x right). */
    const foot = getObj('foot_l') || getObj('leftFoot');
    const toe = getObj('ball_l') || getObj('leftToes');
    let fwd = null;
    if (foot && toe) {
      fwd = _worldPos(toe).sub(_worldPos(foot));
      fwd.y = 0;
    }
    if (!fwd || fwd.lengthSq() < 1e-8) {
      const lArm = getObj('upperarm_l') || getObj('leftUpperArm');
      const rArm = getObj('upperarm_r') || getObj('rightUpperArm');
      if (!lArm || !rArm) return false;
      const right0 = _worldPos(rArm).sub(_worldPos(lArm));
      right0.y = 0;
      if (right0.lengthSq() < 1e-8) return false;
      right0.normalize();
      fwd = new THREE.Vector3().crossVectors(up, right0);
    }
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    out.makeBasis(fwd, up, right);
    return true;
  };
  const srcLookup = (n) => srcScene.getObjectByName(n);
  const tgtLookup = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  let R;
  if (buildBasis(srcLookup, srcBasis) && buildBasis(tgtLookup, tgtBasis)) {
    R = new THREE.Quaternion().setFromRotationMatrix(
      tgtBasis.clone().multiply(srcBasis.clone().invert()),
    );
  } else {
    R = tgtRootQ.clone().multiply(srcRootQ.clone().invert());
  }

  const srcPos = new THREE.Vector3();
  const srcPos2 = new THREE.Vector3();
  const tgtPos = new THREE.Vector3();
  const tgtPos2 = new THREE.Vector3();
  const dirScratch = new THREE.Vector3();

  const jobs = [];
  for (const [srcBoneName, srcChildName, tgtKey, tgtChildKey] of SEGMENTS) {
    /* A generic idle clip often has a narrow, staggered stance that reads as
     * crossed legs. For a neutral standing idle we keep the VRM's own rest
     * lower body and drive only the torso, arms and head from the clip. */
    if (!wantHips && tgtKey === 'hips') continue;
    if (!wantLegs && /Leg|Foot/.test(tgtKey)) continue;
    if (!wantArms && /Shoulder|Arm|Hand/.test(tgtKey)) continue;
    const srcBone = srcScene.getObjectByName(srcBoneName);
    const srcChild = srcScene.getObjectByName(srcChildName);
    const tgtBone = vrm.humanoid.getNormalizedBoneNode(tgtKey);
    const tgtChild = vrm.humanoid.getNormalizedBoneNode(tgtChildKey);
    if (!srcBone || !srcChild || !tgtBone || !tgtChild) continue;

    tgtBone.updateWorldMatrix(true, false);
    tgtChild.updateWorldMatrix(true, false);
    const tgtRestW = tgtBone.getWorldQuaternion(new THREE.Quaternion());
    tgtBone.getWorldPosition(tgtPos);
    tgtChild.getWorldPosition(tgtPos2);
    const tgtRestDirW = tgtPos2.clone().sub(tgtPos);
    if (tgtRestDirW.lengthSq() < 1e-10) continue;
    tgtRestDirW.normalize();

    jobs.push({
      srcBone,
      srcChild,
      tgtBone,
      tgtRestW,
      tgtRestDirW,
      isLeg: /Leg|Foot/.test(tgtKey),
      depth: depthOf(tgtBone),
    });
  }
  if (jobs.length < 8) throw new Error('retarget: not enough mapped segments');
  jobs.sort((a, b) => a.depth - b.depth);

  const mixer = new THREE.AnimationMixer(srcScene);
  const action = mixer.clipAction(sourceClip);
  action.play();

  const duration = sourceClip.duration > 0 ? sourceClip.duration : 1 / 30;
  const frames = Math.max(2, Math.ceil(duration * 30));
  const times = new Float32Array(frames + 1);
  const values = jobs.map(() => new Float32Array((frames + 1) * 4));
  const tgtWorld = new Map();

  const qDelta = new THREE.Quaternion();
  const qWorld = new THREE.Quaternion();
  const qParent = new THREE.Quaternion();
  const qLocal = new THREE.Quaternion();

  for (let f = 0; f <= frames; f++) {
    const t = (duration * f) / frames;
    times[f] = t;
    mixer.setTime(t);
    srcScene.updateMatrixWorld(true);

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      job.srcBone.getWorldPosition(srcPos);
      job.srcChild.getWorldPosition(srcPos2);
      dirScratch.copy(srcPos2).sub(srcPos);
      if (dirScratch.lengthSq() < 1e-10) continue;
      dirScratch.normalize().applyQuaternion(R); // source world -> target world
      if (job.isLeg && legSwing !== 1) {
        dirScratch.sub(job.tgtRestDirW).multiplyScalar(legSwing).add(job.tgtRestDirW).normalize();
      }

      qDelta.setFromUnitVectors(job.tgtRestDirW, dirScratch);
      qWorld.copy(qDelta).multiply(job.tgtRestW);

      const parent = job.tgtBone.parent;
      const parentWorld = tgtWorld.get(parent);
      if (parentWorld) qParent.copy(parentWorld);
      else parent.getWorldQuaternion(qParent);

      qLocal.copy(qParent).invert().multiply(qWorld);
      qLocal.toArray(values[i], f * 4);
      tgtWorld.set(job.tgtBone, qWorld.clone());
    }
  }

  const tracks = jobs.map((job, i) => new THREE.QuaternionKeyframeTrack(
    `${job.tgtBone.name}.quaternion`,
    Array.from(times),
    Array.from(values[i]),
  ));

  return new THREE.AnimationClip(name, duration, tracks);
}