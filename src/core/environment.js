import * as THREE from 'three';

const STORAGE_KEY = 'sakura-crossing-environment';
const NIGHT = {
  sunColor: 0xa9c8ff,
  sunIntensity: 0.34,
  fillColor: 0x667db8,
  fillIntensity: 0.62,
  bounceColor: 0x8492ce,
  bounceIntensity: 0.12,
  hemiSky: 0x263866,
  hemiGround: 0x252540,
  hemiIntensity: 0.72,
  fog: 0x222b52,
  clear: 0x182244,
  skyTop: 0x172451,
  skyMid: 0x354b80,
  skyHaze: 0x6b6e9b,
};
const NIGHT_COLORS = Object.fromEntries(Object.entries(NIGHT)
  .filter(([, value]) => typeof value === 'number')
  .map(([key, value]) => [key, new THREE.Color(value)]));
const NIGHT_WINDOW_EMISSIVE = new THREE.Color(0xffb45f);
const NIGHT_WINDOW_DARK = new THREE.Color(0x34415f);
const NIGHT_WINDOW_WARM = new THREE.Color(0xffe3ad);
const NIGHT_WINDOW_AMBER = new THREE.Color(0xffbd70);

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const hash = (value) => {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
};

export function loadEnvironmentMode() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'night' ? 'night' : 'day';
  } catch { return 'day'; }
}

function saveEnvironmentMode(mode) {
  try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* storage is optional */ }
}

export function createEnvironmentController({ scene, renderer, camera, sun, fill, bounce, hemi, sky }) {
  const day = {
    sunColor: sun.color.clone(), sunIntensity: sun.intensity,
    fillColor: fill.color.clone(), fillIntensity: fill.intensity,
    bounceColor: bounce.color.clone(), bounceIntensity: bounce.intensity,
    hemiSky: hemi.color.clone(), hemiGround: hemi.groundColor.clone(), hemiIntensity: hemi.intensity,
    fog: scene.fog?.color?.clone() ?? new THREE.Color(0xe6ecf7),
    clear: renderer.getClearColor(new THREE.Color()).clone(),
    skyTop: sky?.dome?.material?.uniforms?.uTop?.value?.clone(),
    skyMid: sky?.dome?.material?.uniforms?.uMid?.value?.clone(),
    skyHaze: sky?.dome?.material?.uniforms?.uHaze?.value?.clone(),
  };
  const emissive = [];
  const windows = [];
  const seenEmissive = new Set();
  /* One managed material per (source material, lit-class) instead of one clone
   * per pane.  A town has ~2,000 panes but only a handful of classes -- warm,
   * amber, dark -- so sharing them cuts the material count by ~100x, which is
   * what lets the batcher fold all of the panes into a few draw calls, and
   * shrinks the per-frame window loop below from thousands of entries to a few. */
  const windowClasses = new Map();
  scene.traverse((object) => {
    const materials = object.isMesh ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
    for (const material of materials) {
      if (!material?.emissive || material.emissive.getHex() === 0) continue;
      if (seenEmissive.has(material)) continue;
      seenEmissive.add(material);
      emissive.push({ material, color: material.emissive.clone(), intensity: material.emissiveIntensity ?? 1 });
    }
    if (!object.userData?.windowPane || !object.material) return;
    const sourceMaterials = Array.isArray(object.material) ? object.material : [object.material];
    const managed = sourceMaterials.map((source, index) => {
      const lit = hash(`${object.uuid}:${index}`) > 0.25;
      const cls = !lit ? 'dark' : (hash(`${object.uuid}:${index}:warm`) > 0.72 ? 'amber' : 'warm');
      const key = `${source.uuid}:${cls}`;
      let entry = windowClasses.get(key);
      if (!entry) {
        const material = source.clone();
        const nightColor = cls === 'dark' ? NIGHT_WINDOW_DARK : (cls === 'amber' ? NIGHT_WINDOW_AMBER : NIGHT_WINDOW_WARM);
        entry = {
          material,
          dayColor: material.color?.clone?.() ?? new THREE.Color(0x53627a),
          nightColor,
          dayEmissive: material.emissive?.clone?.() ?? new THREE.Color(0x000000),
          dayIntensity: material.emissiveIntensity ?? 0,
          lit,
        };
        windowClasses.set(key, entry);
        windows.push(entry);
      }
      return entry;
    });
    object.material = Array.isArray(object.material) ? managed.map((entry) => entry.material) : managed[0].material;
  });

  const stars = new THREE.Points(
    (() => {
      const positions = [];
      for (let i = 0; i < 96; i += 1) {
        const a = (i * 2.399963) % (Math.PI * 2);
        const y = 0.15 + ((i * 0.618033) % 0.8);
        const r = 330;
        const h = Math.sqrt(Math.max(0, 1 - y * y));
        positions.push(Math.cos(a) * h * r, y * r, Math.sin(a) * h * r);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      return geometry;
    })(),
    new THREE.PointsMaterial({ color: 0xe7ecff, size: 1.25, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }),
  );
  stars.frustumCulled = false;
  scene.add(stars);
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(11, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0xd7e0ff, transparent: true, opacity: 0, fog: false }),
  );
  moon.position.set(-210, 210, -260);
  moon.frustumCulled = false;
  scene.add(moon);

  let mode = 'day';
  let target = 'day';
  let blend = 0;
  let planetView = false;
  const skyColors = {
    top: NIGHT_COLORS.skyTop, mid: NIGHT_COLORS.skyMid, haze: NIGHT_COLORS.skyHaze,
    fog: NIGHT_COLORS.fog, clear: NIGHT_COLORS.clear,
  };
  const moonOffset = new THREE.Vector3(-210, 210, -260);
  const clearColor = new THREE.Color();

  const apply = (t) => {
    const color = (object, key) => object.color.lerpColors(day[key], NIGHT_COLORS[key], t);
    color(sun, 'sunColor'); sun.intensity = THREE.MathUtils.lerp(day.sunIntensity, NIGHT.sunIntensity, t);
    color(fill, 'fillColor'); fill.intensity = THREE.MathUtils.lerp(day.fillIntensity, NIGHT.fillIntensity, t);
    color(bounce, 'bounceColor'); bounce.intensity = THREE.MathUtils.lerp(day.bounceIntensity, NIGHT.bounceIntensity, t);
    hemi.color.lerpColors(day.hemiSky, NIGHT_COLORS.hemiSky, t);
    hemi.groundColor.lerpColors(day.hemiGround, NIGHT_COLORS.hemiGround, t);
    hemi.intensity = THREE.MathUtils.lerp(day.hemiIntensity, NIGHT.hemiIntensity, t);
    if (scene.fog && !planetView) scene.fog.color.lerpColors(day.fog, skyColors.fog, t);
    clearColor.lerpColors(day.clear, skyColors.clear, t);
    renderer.setClearColor(clearColor);
    const uniforms = sky?.dome?.material?.uniforms;
    if (uniforms) {
      uniforms.uTop.value.lerpColors(day.skyTop, skyColors.top, t);
      uniforms.uMid.value.lerpColors(day.skyMid, skyColors.mid, t);
      uniforms.uHaze.value.lerpColors(day.skyHaze, skyColors.haze, t);
    }
    for (const item of emissive) item.material.emissiveIntensity = item.intensity * THREE.MathUtils.lerp(1, 1.45, t);
    for (const item of windows) {
      item.material.color.lerpColors(item.dayColor, item.nightColor, item.lit ? t : t * 0.18);
      if (item.material.emissive) {
        item.material.emissive.lerpColors(item.dayEmissive, item.lit ? NIGHT_WINDOW_EMISSIVE : item.dayEmissive, t);
        item.material.emissiveIntensity = THREE.MathUtils.lerp(item.dayIntensity, item.lit ? 0.58 : item.dayIntensity, t);
      }
    }
    stars.material.opacity = t * 0.72;
    moon.material.opacity = t * 0.82;
    stars.visible = moon.visible = t > 0.002;   // no draw calls at all in daylight
    follow();
  };

  const follow = () => {
    if (camera && stars.visible) stars.position.copy(camera.position), moon.position.copy(camera.position).add(moonOffset);
  };
  let applied = -1;   // blend value last pushed to the scene

  const controller = {
    setMode(next, immediate = false) {
      target = next === 'night' ? 'night' : 'day';
      mode = target;
      saveEnvironmentMode(target);
      if (immediate) { blend = target === 'night' ? 1 : 0; apply(blend); applied = blend; }
    },
    toggle() { controller.setMode(mode === 'day' ? 'night' : 'day'); },
    update(dt) {
      const desired = target === 'night' ? 1 : 0;
      blend += (desired - blend) * (1 - Math.exp(-dt / 0.55));
      if (Math.abs(desired - blend) < 0.001) blend = desired;
      /* Previously `apply` ran every frame, even in settled daylight: it looped
       * over every emissive material and window and reset the clear colour.
       * Now it only runs while the blend is actually moving. */
      if (blend !== applied) { apply(clamp01(blend)); applied = blend; } else follow();
    },
    setPlanetView(on) { planetView = on; applied = -1; if (!on) apply(blend); },
    getMode() { return target; },
    isTransitioning() { return Math.abs((target === 'night' ? 1 : 0) - blend) > 0.001; },
    getWindowStats() { return { registered: windows.length, illuminated: windows.filter((item) => item.lit).length }; },
  };
  controller.setMode(loadEnvironmentMode(), true);
  return controller;
}
