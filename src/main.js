import * as THREE from 'three';
import { PAL } from './core/palette.js';
import { Pipeline } from './core/post.js';
import { buildSky } from './core/sky.js';
import { TIERS, PRESETS, Governor, loadQuality, saveQuality, nextQuality, classifyDevice, saveAutoTier } from './core/quality.js';
import { R, CENTER, basisAt, positionAt, wrapDelta } from './world/planet.js';
import { setOutlineResolution } from './core/outline.js';
import { Player } from './core/player.js';
import { ThirdPersonCamera } from './core/thirdPersonCamera.js';
import { createHud } from './core/hud.js';
import { createMusic } from './core/audio.js';
import { buildWorld } from './world/index.js';
import { batchStaticMeshes, rechunkInstances } from './world/batcher.js';
import { createVisibility } from './world/visibility.js';
import { createEbike } from './world/ebike.js';
import { createCharacter } from './world/character.js';
import { InputManager } from './core/input.js';
import { createEnvironmentController } from './core/environment.js';

/* ------------------------------------------------------------------ *
 * Sakura Crossing -- entry point.
 *
 * Lighting is the classic two-light anime setup: one warm quantised key
 * for the sun, one cool bounce fill from the opposite side, and a
 * hemisphere with a violet ground colour so nothing in shadow ever goes
 * black.  The shadow camera follows the player on a snapped grid to keep
 * cast shadows crisp without shimmering.
 * ------------------------------------------------------------------ */

const canvas = document.getElementById('view');
const gameRoot = document.getElementById('game-root') || document.body;
const startupStartedAt = performance.now();
const startupProfile = [];
const startupTimed = (label, fn) => {
  const start = performance.now();
  const result = fn();
  startupProfile.push({ label, duration: +(performance.now() - start).toFixed(2) });
  return result;
};
const bootLoader = document.getElementById('boot-loader');
const bootProgress = document.getElementById('boot-progress');
const bootStatus = document.getElementById('boot-status');
const bootEnter = document.getElementById('boot-enter');
let bootReady = false;
const bootFail = (error) => {
  console.error('Sakura Crossing failed during startup:', error);
  bootLoader?.classList.add('has-error');
  bootLoader?.classList.remove('is-ready');
};
const bootStep = (percent, message) => {
  if (bootProgress) bootProgress.style.width = `${Math.max(3, Math.min(100, percent))}%`;
  if (bootStatus) bootStatus.textContent = message;
};
bootEnter?.addEventListener('click', () => {
  if (!bootReady) return;
  bootLoader?.classList.add('is-entered');
  hud?.onStart?.();
});
window.addEventListener('error', (event) => {
  if (!window.__sakuraReady) bootFail(event.error || new Error(event.message));
});
window.addEventListener('unhandledrejection', (event) => {
  if (!window.__sakuraReady) bootFail(event.reason || new Error('Startup promise rejected'));
});
bootStep(5, 'Starting the renderer…');
window.__startupProfile = startupProfile;

const renderer = startupTimed('renderer initialization', () => new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: 'high-performance',
  stencil: false,
}));
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const normalShadowMapEnabled = renderer.shadowMap.enabled;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = normalShadowMapEnabled;
renderer.info.autoReset = false;
renderer.setClearColor(new THREE.Color(PAL.fog), 1);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(PAL.fog, 44, 205);
const FOG_NEAR = 44;
const FOG_FAR = 205;
const worldFog = scene.fog;

const camera = new THREE.PerspectiveCamera(46, 1, 0.25, 600);
camera.rotation.order = 'YXZ';

/* --------------------------------- light --------------------------------- */
const sun = new THREE.DirectionalLight(PAL.sun, 2.25);
sun.position.set(-52, 62, 56);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -34;
sun.shadow.camera.right = 34;
sun.shadow.camera.top = 34;
sun.shadow.camera.bottom = -34;
sun.shadow.camera.near = 1;
/* The sun is ~98 m from the shadow anchor and the receiving footprint is +-34 m,
 * so nothing deeper than ~150 m can shadow anything visible.  (Was 200, which
 * dragged ~100 m of casters *behind* the player into every shadow pass.) */
const SHADOW_FAR = 150;
sun.shadow.camera.far = SHADOW_FAR;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.035;
scene.add(sun);
scene.add(sun.target);

// Cool bounce from the opposite quarter.  This carries most of the shadow
// side of every surface, so it is deliberately strong: an anime background
// has *coloured* shadows, not dark ones.
const fill = new THREE.DirectionalLight(PAL.fill, 1.08);
fill.position.set(48, 26, -44);
scene.add(fill);
scene.add(fill.target);

// a second, weaker bounce from below-front stops undersides going flat black
const bounce = new THREE.DirectionalLight(0xd8cbe8, 0.34);
bounce.position.set(10, -18, 40);
scene.add(bounce);
scene.add(bounce.target);

const hemi = new THREE.HemisphereLight(PAL.hemiSky, PAL.hemiGround, 1.12);
scene.add(hemi);

/* --------------------------------- world --------------------------------- */
bootStep(10, 'Building the town…');
const sky = buildSky(scene, 500);
const world = startupTimed('buildWorld total', () => buildWorld(scene));
startupProfile.push(...(world.startupProfile ?? []).map((entry) => ({
  label: `world/${entry.label}`,
  duration: entry.duration,
})));
if (world.bakeStats?.profile) {
  startupProfile.push({ label: 'world/bakeToPlanet internal profile', profile: world.bakeStats.profile });
}
bootStep(58, 'Preparing the world…');

/* Fold the ~20,000 static meshes into a few hundred spatial chunks (see
 * batcher.js).  Window panes wait for the environment controller, which gives
 * them shared per-class materials; they are folded in a second pass. */
const isTrain = (o) => o === world.train?.group;
const BATCH_CELL = 64;   // metres; swept 24-96: below 64 costs draws, above it hurts culling
const rechunk = rechunkInstances(world.root, { cell: 40, exclude: isTrain });
const batchPass1 = batchStaticMeshes(scene, {
  root: world.root, cell: BATCH_CELL, exclude: isTrain, only: (m) => !m.userData.windowPane,
});
const environment = startupTimed('environment controller', () => createEnvironmentController({ scene, renderer, camera, sun, fill, bounce, hemi, sky }));
const batchPass2 = batchStaticMeshes(scene, {
  root: world.root, cell: BATCH_CELL, exclude: isTrain, canonicalize: false, only: (m) => !!m.userData.windowPane,
});
bootStep(76, 'Preparing lighting and controls…');
window.__batch = { rechunk, pass1: batchPass1, pass2: batchPass2 };

/* Planet-horizon + distance culling for the static world (see visibility.js). */
const visibility = createVisibility(world.root, { exclude: isTrain });
visibility.addDynamic(world.train.group, world.train.cars);
window.__vis = visibility;

const player = startupTimed('player initialization', () => new Player(camera, canvas, world));
const input = startupTimed('input initialization', () => new InputManager({ parent: gameRoot }));
player.setInputManager(input);
const character = startupTimed('character runtime initialization', () => createCharacter({ scene, player }));
let thirdPersonCamera = null;
let thirdPersonCameraError = null;
try {
  thirdPersonCamera = new ThirdPersonCamera(camera, player, world, canvas);
} catch (error) {
  thirdPersonCameraError = error;
  console.error('Failed to initialize third-person camera:', error);
}
const VOLUME_STORAGE_KEY = 'sakura-crossing-volume';
let initialVolume = 0.34;
try {
  const savedValue = localStorage.getItem(VOLUME_STORAGE_KEY);
  if (savedValue !== null) {
    const savedVolume = Number(savedValue);
    if (Number.isFinite(savedVolume)) initialVolume = Math.max(0, Math.min(1, savedVolume));
  }
} catch { /* storage is optional; the game works without it */ }

const hud = startupTimed('HUD and gameplay UI initialization', () => createHud({ volume: initialVolume, parent: gameRoot }));
let fullscreenStatus = 'idle';
const mobileHudDebug = () => {
  const fullscreenRoot = document.fullscreenElement;
  const selectors = {
    hud: '.hud',
    joystick: '.virtual-joystick',
    lookSurface: '.mobile-look-surface',
    actions: '.mobile-controls',
    run: '[data-action="run"]',
    bike: '[data-action="bike"]',
    camera: '[data-action="camera"]',
    interact: '[data-action="interact"]',
    reset: '[data-action="reset"]',
    planet: '[data-action="planet"]',
    quality: '[data-action="quality"]',
    music: '[data-action="music"]',
    coords: '[data-action="coords"]',
    help: '[data-action="help"]',
    fullscreen: '.fullscreen-controls',
    fullscreenExpand: '.fullscreen-controls button:first-child',
    fullscreenExit: '.fullscreen-controls button:last-child',
  };
  const describe = (element) => {
    if (!element) return { exists: false };
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const centerTarget = document.elementFromPoint(centerX, centerY);
    return {
      exists: true,
      descendantOfFullscreen: !!fullscreenRoot?.contains(element),
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      pointerEvents: style.pointerEvents,
      position: style.position,
      zIndex: style.zIndex,
      overflow: style.overflow,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      intersectsViewport: rect.right > 0 && rect.bottom > 0 && rect.left < viewport.width && rect.top < viewport.height,
      centerInsideFullscreen: !!fullscreenRoot && centerX >= 0 && centerY >= 0 && centerX <= fullscreenRoot.clientWidth && centerY <= fullscreenRoot.clientHeight,
      hitTarget: centerTarget ? (centerTarget.closest?.('[data-action]')?.dataset.action || centerTarget.className || centerTarget.tagName) : null,
    };
  };
  const result = {
    fullscreen: !!fullscreenRoot,
    fullscreenElement: fullscreenRoot?.id || fullscreenRoot?.className || null,
    fullscreenStatus,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    root: describe(gameRoot),
    canvas: describe(canvas),
    renderer: {
      size: renderer.getSize(new THREE.Vector2()).toArray(),
      drawingBuffer: renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),
      pixelRatio: renderer.getPixelRatio(),
    },
    pipeline: {
      renderTarget: [pipeline.size.x, pipeline.size.y],
      scale: pipeline.scale,
    },
    elements: Object.fromEntries(Object.entries(selectors).map(([name, selector]) => [name, describe(document.querySelector(selector))])),
  };
  return result;
};
window.__mobileHudDebug = mobileHudDebug;
input.onLook = (dx, dy) => player.handleLook(dx, dy);
input.onZoom = (delta) => thirdPersonCamera?.handleZoom(delta);
input.onCapabilitiesChange = () => hud.setTouchMode(input.usesTouchControls);
hud.setTouchMode(input.usesTouchControls);
hud.setMobileActionState({ interact: false, bike: true });
hud.setBikeLabel(false);
hud.setCameraState(false);
hud.setPlanetState(false);
const music = createMusic({ volume: initialVolume, fadeIn: 3.0 });
hud.setMuted(music.muted);
hud.setMusicState(music.muted);
hud.setEnvironmentState(environment.getMode());
const rememberVolume = () => {
  try { localStorage.setItem(VOLUME_STORAGE_KEY, String(music.volume)); } catch { /* optional */ }
};

hud.onVolumeChange = (value) => {
  hud.setMuted(music.setVolume(value));
  rememberVolume();
};
/* ----------------------------------- flight -----------------------------------
 * L (or the FLY button) takes off; pressing it again lands.  The player owns the
 * physics; this just says what happened.  Flight and the e-bike are exclusive. */
function toggleFlight() {
  const result = player.toggleFlight();
  if (result === 'takeoff') {
    hud.setFlyState(true);
    hud.flash(input.usesTouchControls
      ? 'flying  ·  tap Fly to land'
      : 'flying  ·  W fly where you look  ·  Space up  ·  Q down  ·  L land', 2600);
  } else if (result === 'land') {
    hud.flash('landing…');
  } else if (result === 'resume') {
    hud.flash('flying');
  } else if (result === 'blocked') {
    hud.flash('nowhere to land here  ·  water or mountain');
  } else if (result === 'ride') {
    hud.flash('get off the bike first  ·  V');
  }
}
player.onFlightMessage = (what) => {
  if (what === 'landed') {
    hud.setFlyState(false);
    hud.flash('landed');
  } else if (what === 'blocked') {
    hud.flash('nowhere to land here  ·  water or mountain');
  }
};
function toggleBike() {
  if (player.flying) hud.flash('land first  ·  L');
  else ebike.toggle();
}

hud.onMobileAction = (action) => {
  if (!input.usesTouchControls || !player.locked) return;
  // The guide covers the touch controls, but keep the guard here as well: a
  // stray tap must not toggle the world behind an open overlay.
  if (hud.helpOpen) return;
  if (action === 'run-start') input.setRun(true);
  if (action === 'run-end') input.setRun(false);
  if (action === 'interact') player.onInteract?.(hovered);
  if (action === 'bike') toggleBike();
  if (action === 'fly') toggleFlight();
  if (action === 'flyup-start') input.flyUp = true;
  if (action === 'flyup-end') input.flyUp = false;
  if (action === 'flydown-start') input.flyDown = true;
  if (action === 'flydown-end') input.flyDown = false;
  if (action === 'camera' && thirdPersonCamera) {
    const on = !player.thirdPerson;
    thirdPersonCamera.setActive(on);
    player.setThirdPerson(on, thirdPersonCamera);
    character.setVisible(on);
    hud.setCameraState(on);
  }
  if (action === 'reset') player.reset();
  if (action === 'planet') {
    setPlanetView(!planetView);
    hud.setPlanetState(!planetView);
  }
  if (action === 'quality') {
    applyQuality(nextQuality(qualityName), true);
  }
  if (action === 'music') {
    const off = music.toggle();
    hud.setMuted(off);
    hud.setVolume(music.volume);
    hud.setMusicState(off);
    rememberVolume();
  }
  if (action === 'coords') hud.toggleCoords();
  if (action === 'help') hud.toggleHelp();
  if (action === 'environment') {
    environment.toggle();
    hud.setEnvironmentState(environment.getMode());
  }
};
hud.onFullscreen = (enter) => {
  if (enter) {
    if (!document.fullscreenEnabled || !gameRoot.requestFullscreen) {
      fullscreenStatus = 'rejected';
      hud.flash('fullscreen unavailable');
      return;
    }
    fullscreenStatus = 'requesting';
    console.info('[fullscreen] Request initiated');
    const request = gameRoot.requestFullscreen();
    request?.catch((error) => {
      fullscreenStatus = 'rejected';
      console.warn('[fullscreen] Request rejected:', error);
      hud.flash('fullscreen unavailable');
    });
    return;
  }
  if (document.fullscreenElement && document.exitFullscreen) {
    const request = document.exitFullscreen();
    request?.catch((error) => {
      console.warn('[fullscreen] Exit failed:', error);
      hud.flash('fullscreen exit unavailable');
    });
  }
};
document.addEventListener('fullscreenchange', () => {
  const active = document.fullscreenElement;
  if (active) {
    fullscreenStatus = 'entered';
    console.info('[fullscreen] Entered:', active);
  } else {
    fullscreenStatus = 'exited';
    console.info('[fullscreen] Exited');
  }
  hud.setFullscreenState(!!active);
});

async function requestMobilePresentation() {
  if (!input.usesTouchControls) return;
  try {
    if (document.fullscreenEnabled && !document.fullscreenElement) await gameRoot.requestFullscreen?.();
  } catch { /* fullscreen requires a supported user gesture */ }
  try {
    await screen.orientation?.lock?.('landscape');
  } catch { /* orientation lock is unavailable outside supported fullscreen contexts */ }
}

// Autoplay needs a user gesture, so the music starts on the same click that
// takes the pointer lock rather than on load.
hud.onStart = () => {
  music.start();
  requestMobilePresentation();
  if (input.usesTouchControls && !input.usesPointerLock) player.beginTouchSession();
  else player.lock();
};
player.onLockChange = (locked) => {
  hud.setLocked(locked);
  input.setPlaying(locked);
};

/* ------------------------------- help guide -------------------------------
 * H is handled inside the HUD (capture phase, so the game never sees it).
 * Opening the guide releases the pointer so the panel can be scrolled and its
 * buttons clicked, and remembers whether the game was actually locked so
 * closing it can hand the mouse back.  Escape is the exception: it closes the
 * guide and leaves the pointer free, which is the browser's existing behaviour.
 *
 * The world keeps rendering underneath.  Only the player's input is blocked,
 * so flight mode, the e-bike, day/night and the train all stay exactly where
 * they were. */
let helpWasPointerLocked = false;
hud.onHelpOpen = () => {
  helpWasPointerLocked = document.pointerLockElement === canvas;
  player.setUiBlocked(true);
  input.setPlaying(false);
  hud.setLocked(player.locked);
  if (helpWasPointerLocked) document.exitPointerLock?.();
};
hud.onHelpClose = (reason) => {
  player.setUiBlocked(false);
  if (reason === 'escape') {
    helpWasPointerLocked = false;
    // Escape is a request for the mouse, not a resume.  Leave it unlocked and
    // let the ordinary pause card take over.
    if (document.pointerLockElement) document.exitPointerLock?.();
    input.setPlaying(player.locked);
    hud.setLocked(player.locked);
    return;
  }
  if (helpWasPointerLocked) {
    helpWasPointerLocked = false;
    const request = player.lock();
    // The pointer-lock change (or error) restores the HUD; this catch only
    // covers browsers that reject the promise without firing the event.
    request?.catch?.(() => hud.setLocked(false));
    return;
  }
  input.setPlaying(player.locked);
  hud.setLocked(player.locked);
};

canvas.addEventListener('click', () => {
  music.start();
  if (!player.locked && (!input.usesTouchControls || input.usesPointerLock)) player.lock();
});

/* The one machine you can ride.  Built here rather than in `buildWorld`
 * because it is placed *after* the planet bake -- see the note in the file. */
const ebike = createEbike({ scene, world, player, hud });

player.onInteract = (target) => {
  // on the machine, E is the way off it, whatever you happen to be looking at
  if (ebike.riding) { ebike.dismount(); return; }
  if (target) target.action?.();
};

/* ------------------------------- pipeline ------------------------------- */
const pipeline = new Pipeline(renderer, scene, camera, { pixelBudget: input.usesTouchControls ? 2.6e6 : 4.6e6, halfFloat: true });
const shadowRender = renderer.shadowMap.render.bind(renderer.shadowMap);
const shadowStats = { calls: 0, tris: 0 };
function resetRenderStats() {
  renderer.info.reset();
  shadowStats.calls = 0;
  shadowStats.tris = 0;
}
renderer.shadowMap.render = (...args) => {
  const calls = renderer.info.render.calls;
  const tris = renderer.info.render.triangles;
  shadowRender(...args);
  shadowStats.calls += renderer.info.render.calls - calls;
  shadowStats.tris += renderer.info.render.triangles - tris;
};

function resize() {
  const rect = gameRoot.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width || gameRoot.clientWidth || window.innerWidth));
  const h = Math.max(1, Math.round(rect.height || gameRoot.clientHeight || window.innerHeight));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  pipeline.setSize(w, h);
  setOutlineResolution(pipeline.size.x, pipeline.size.y);
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', resize);
document.addEventListener('fullscreenchange', resize);
const rootResizeObserver = typeof ResizeObserver === 'function'
  ? new ResizeObserver(() => resize())
  : null;
rootResizeObserver?.observe(gameRoot);
resize();

/* --------------------------------- loop --------------------------------- */
const clock = new THREE.Clock();
const perf = {
  fps: 0, ms: 0,
  calls: 0, tris: 0,
  shadowCalls: 0, shadowTris: 0,
  postCalls: 0, postTris: 0,
  totalCalls: 0, totalTris: 0,
  scale: 1, quality: '',
  renderWidth: 0, renderHeight: 0,
  bufferWidth: 0, bufferHeight: 0, dpr: 1,
};
const drawingBufferSize = new THREE.Vector2();
window.__perf = perf;
let fpsAcc = 0;
let fpsFrames = 0;
const shadowTarget = new THREE.Vector3();
const playerLightOrigin = new THREE.Vector3();
const sunOffset = new THREE.Vector3();
/** Sun direction, expressed in the player's local surface frame. */
const SUN_LOCAL = new THREE.Vector3(-52, 62, 56);
const FILL_LOCAL = new THREE.Vector3(48, 26, -44);
const BOUNCE_LOCAL = new THREE.Vector3(10, -18, 40);
let shadowGrid = 3;            // set by the active quality preset
let shadowInterval = 0.1;      // min seconds between shadow-map redraws
let shadowWait = 0;
const SHADOW_TRAIN_RADIUS = 46;   // shadow footprint is +-34 m; a train further off cannot be seen in it
let shadowAnchorX = NaN;
let shadowAnchorZ = NaN;
let hovered = null;            // last raycast pick, refreshed on a timer
let lastPromptText = null;     // only touch the DOM when the prompt changes
let pickAcc = 0;
let mobileInteractState = false;
let mobileBikeState = false;

/* ---------------------------- quality + governor ----------------------------
 * `auto` (default) starts from a device guess and lets the Governor move along
 * the tier ladder using measured frame times, aiming at a steady 60 fps.  The
 * F key cycles auto -> quality -> balanced -> performance; the last three pin a
 * tier and switch the governor off.  See core/quality.js. */
let qualityName = loadQuality();
let tierIndex = 2;
let currentTier = TIERS[2];
let flightLodApplied = -1;      // 0..1, how far the altitude LOD below has been applied (-1: re-apply)

function applyTier(i) {
  tierIndex = Math.max(0, Math.min(TIERS.length - 1, i));
  const q = TIERS[tierIndex];
  currentTier = q;
  pipeline.setHalfFloat(q.half);
  pipeline.enabled.ink = q.ink;
  pipeline.enabled.fxaa = q.fxaa;
  shadowGrid = q.shadowGrid;
  shadowInterval = q.shadowInterval;
  shadowWait = 0;
  shadowAnchorX = NaN;
  shadowAnchorZ = NaN;
  const s = q.shadowMap;
  if (sun.shadow.mapSize.x !== s) {
    sun.shadow.mapSize.set(s, s);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  renderer.shadowMap.needsUpdate = normalShadowMapEnabled;
  /* Draw distance follows the fog: nothing past the fog's far plane is visible
   * anyway, so cheaper tiers pull the fog in and cull to match. Ink hull shells
   * are thin lines that vanish with distance, so they get a short limit. */
  worldFog.near = FOG_NEAR * q.fog;
  worldFog.far = FOG_FAR * q.fog;
  visibility.setLimits({ dist: worldFog.far + 4, hull: q.hull, prop: q.prop, cast: q.cast });
  flightLodApplied = -1;           // the flight LOD scales these limits: redo it for the new tier
  pipeline.setScale(q.scale);
  resize();
  if (qualityName === 'auto') saveAutoTier(tierIndex);
}

const device = classifyDevice(renderer, { touch: input.usesTouchControls });
window.__device = device;
const governor = new Governor({
  start: device.start,
  min: device.min,                 // weak GPUs are never asked to try the top tiers
  upWait: device.min >= 2 ? 14 : 8,
  onChange: (t) => applyTier(t),
});

function applyQuality(name, announce = false) {
  qualityName = PRESETS[name] ? name : 'auto';
  saveQuality(qualityName);
  const preset = PRESETS[qualityName];
  if (preset.tier === null) {
    governor.enabled = true;
    governor.setTier(governor.tier, true);
    applyTier(governor.tier);
  } else {
    governor.enabled = false;
    applyTier(preset.tier);
  }
  if (announce) {
    const q = currentTier;
    hud.flash(`${qualityName}${qualityName === 'auto' ? ' (' + q.name + ')' : ''}  ·  ${Math.round(q.scale * 100)}%  ·  shadow ${q.shadowMap}`, 1800);
  }
}
applyQuality(qualityName);
window.__setQuality = (name) => applyQuality(name, true);

/** Move a light so its direction stays fixed relative to the local surface. */
function seatLight(light, local, basis, origin) {
  sunOffset.set(0, 0, 0)
    .addScaledVector(basis.east, local.x)
    .addScaledVector(basis.up, local.y)
    .addScaledVector(basis.north, local.z);
  light.target.position.copy(origin);
  light.position.copy(origin).add(sunOffset);
}

/* ------------------------------ planet view ------------------------------ */
let planetView = false;
let orbit = 0.6;
const orbitDir = new THREE.Vector3();
const savedFog = scene.fog;
const savedFar = camera.far;

function setPlanetView(on) {
  planetView = on;
  visibility.setEnabled(!on);
  environment.setPlanetView(on);
  renderer.shadowMap.enabled = on ? false : normalShadowMapEnabled;
  if (!on) {
    shadowAnchorX = NaN;
    shadowAnchorZ = NaN;
    shadowWait = 0;
    renderer.shadowMap.needsUpdate = normalShadowMapEnabled;
  }
  scene.fog = on ? null : savedFog;
  camera.far = on ? 1600 : savedFar;
  camera.updateProjectionMatrix();
  const s = sun.shadow.camera;
  const half = on ? R * 1.15 : 34;
  s.left = -half; s.right = half; s.top = half; s.bottom = -half;
  s.far = on ? R * 6 : SHADOW_FAR;
  s.updateProjectionMatrix();
  hud.setPlanetView(on);
}

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  // The guide owns the keyboard while it is up.  H and Escape are handled in
  // its capture-phase listener, so nothing below can leak into the world.
  if (hud.helpOpen) return;
  if (e.code === 'KeyN' && !e.target?.matches?.('input, textarea, select, [contenteditable="true"]')) {
    environment.toggle();
    hud.setEnvironmentState(environment.getMode());
  }
  if (e.code === 'KeyM') {
    const off = music.toggle();
    hud.setMuted(off);
    hud.setVolume(music.volume);
    rememberVolume();
    if (music.available) hud.flash(off ? '♪  music off' : '♪  music on');
  }
  /* V summons the e-bike.  The orbit view moved to P to make room for it --
   * it is a thing you look at once, and this is a thing you use. */
  if (e.code === 'KeyV') {
    if (planetView) {
      setPlanetView(false);
      hud.flash('back on the ground');
    } else {
      toggleBike();
    }
  }
  if (e.code === 'KeyP') {
    setPlanetView(!planetView);
    hud.setPlanetState(planetView);
    hud.flash(planetView ? 'orbit view  ·  P to return' : 'back on the ground');
  }
  if (e.code === 'KeyL' && !planetView && player.locked) toggleFlight();
  if (e.code === 'KeyB' && !planetView && thirdPersonCamera) {
    const on = !player.thirdPerson;
    thirdPersonCamera.setActive(on);
    player.setThirdPerson(on, thirdPersonCamera);
    character.setVisible(on);
    hud.setCameraState(on);
    hud.flash(on ? 'third-person view' : 'first-person view');
  } else if (e.code === 'KeyB' && !planetView && thirdPersonCameraError) {
    hud.flash('third-person view unavailable');
  }
  // two quiet toggles, handy for seeing what the ink and grade passes do
  if (e.code === 'KeyO') pipeline.enabled.ink = !pipeline.enabled.ink;
  if (e.code === 'KeyG') pipeline.enabled.grade = !pipeline.enabled.grade;
  if (e.code === 'KeyF') applyQuality(nextQuality(qualityName), true);
});

/* ------------------------------- flight LOD -------------------------------
 * The higher you fly the more of the world is inside the view, and the less any
 * one small thing in it matters.  So detail is traded away with altitude, where
 * it is hardest to miss:
 *
 *   ink hull outlines   thin lines that are invisible from above: gone by ~26 m
 *   small props         instanced trees and street furniture: drawn out to a
 *                       shorter range (the fog hides most of the difference)
 *   shadow casters      only the ones near the player can shade anything seen
 *   shadow refresh      slower: from the air a shadow that is 0.3 s old is fine
 *
 * The draw distance itself (the fog) is NOT reduced, so flying still shows the
 * whole world.  `f` ramps from 0 at 4 m to 1 at 26 m. */
function updateFlightLod() {
  const f = player.flying ? THREE.MathUtils.clamp((player.altitude - 4) / 22, 0, 1) : 0;
  if (!(flightLodApplied < 0 || Math.abs(f - flightLodApplied) >= 0.06 || (f === 0 && flightLodApplied !== 0))) return;
  flightLodApplied = f;
  const q = currentTier;
  const mix = THREE.MathUtils.lerp;
  visibility.setLimits({
    dist: worldFog.far + 4,
    hull: q.hull * (1 - f),
    prop: q.prop === Infinity ? mix(260, 82, f) : mix(q.prop, q.prop * 0.55, f),
    cast: q.cast === Infinity ? mix(Infinity, 70, f) : mix(q.cast, Math.min(q.cast, 55), f),
  });
  shadowInterval = q.shadowInterval * (1 + 1.6 * f);
}

/* ------------------------------ frame pacing ------------------------------
 * Hard cap near 60 fps.  On a 120 Hz screen that is every 2nd refresh (exactly
 * 60); on 144 Hz it is every 2nd (72) because 60 does not divide evenly and
 * judder is worse than 12 extra frames.  The refresh period is measured from
 * the first rAF callbacks.  Rendering fewer frames also means less heat and
 * battery use on phones. */
const TARGET_MS = 1000 / 60;
let vsyncPeriod = 0;
let minInterval = 0;
const vsyncSamples = [];
let lastTick = 0;
let lastRender = 0;
let firstCompletedRenderRecorded = false;

function updateVsync(now) {
  if (vsyncPeriod || !lastTick) { lastTick = now; return; }
  const d = now - lastTick;
  lastTick = now;
  if (d > 3 && d < 40) vsyncSamples.push(d);
  if (vsyncSamples.length >= 40) {
    vsyncSamples.sort((a, b) => a - b);
    vsyncPeriod = vsyncSamples[Math.floor(vsyncSamples.length * 0.3)];
    const n = Math.max(1, Math.floor(TARGET_MS / vsyncPeriod + 0.15));
    minInterval = n > 1 ? n * vsyncPeriod - vsyncPeriod * 0.5 : 0;
  }
}

function frame(now = performance.now()) {
  requestAnimationFrame(frame);
  updateVsync(now);
  if (minInterval && lastRender && now - lastRender < minInterval) return;
  const sinceRender = lastRender ? now - lastRender : TARGET_MS;
  lastRender = now;
  governor.sample(sinceRender);
  renderFrame();
}

function renderFrame() {
  const frameDt = clock.getDelta();
  const dt = Math.min(frameDt, 1 / 20);

  resetRenderStats();

  player.update(dt);
  ebike.update(dt);
  character.update(dt, ebike.riding ? ebike.riderAnchor : null);
  if (thirdPersonCamera) thirdPersonCamera.update(dt, character.root);
  world.update(dt);
  environment.update(dt);

  if (planetView) {
    orbit += dt * 0.09;
    // biased toward +Y so the district (which sits at the flat origin, the
    // top of the globe) stays in view while the camera drifts around it
    orbitDir.set(Math.sin(orbit) * 0.8, 1.0, Math.cos(orbit) * 0.8).normalize();
    camera.position.copy(CENTER).addScaledVector(orbitDir, R * 3.3);
    camera.up.set(0, 1, 0);
    camera.lookAt(CENTER);
    // a fixed sun so the whole globe is lit coherently from outside
    sun.target.position.copy(CENTER);
    sun.position.copy(CENTER).add(new THREE.Vector3(-1.05, 0.95, 0.75).multiplyScalar(R * 2.2));
    hemi.position.set(0, 1, 0);
    seatLight(fill, FILL_LOCAL, { east: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0), north: new THREE.Vector3(0, 0, 1) }, CENTER);
    bounce.visible = false;
  } else {
    bounce.visible = true;
    // Lighting is pinned to the local surface frame rather than to world
    // space: physically a cheat, but it keeps the district lit the same way
    // no matter how far round the planet you have walked.
    const b = basisAt(player.pos.x, player.pos.z);
    positionAt(player.pos.x, 0, player.pos.z, playerLightOrigin);
    seatLight(fill, FILL_LOCAL, b, playerLightOrigin);
    seatLight(bounce, BOUNCE_LOCAL, b, playerLightOrigin);
    hemi.position.copy(b.up);

    if (normalShadowMapEnabled) {
      const anchorX = Math.round(player.pos.x / shadowGrid) * shadowGrid;
      const anchorZ = Math.round(player.pos.z / shadowGrid) * shadowGrid;
      const anchorMoved = anchorX !== shadowAnchorX || anchorZ !== shadowAnchorZ;
      const trainNear = Math.abs(wrapDelta(world.train.x, player.pos.x)) < SHADOW_TRAIN_RADIUS;
      const gatesMoving = world.crossing.armT > 0.001 && world.crossing.armT < 0.999;

      /* Redraw at most once per `shadowInterval`.  Previously a nearby train
       * (within 80 m) forced a full 2048^2 shadow pass every single frame; the
       * sun is reseated in the same step so the light and the map never drift
       * apart.  Worst case the shadow lags ~100 ms, which is not visible. */
      shadowWait = Math.max(0, shadowWait - dt);
      if ((anchorMoved || trainNear || gatesMoving) && shadowWait === 0) {
        const anchorBasis = basisAt(anchorX, anchorZ);
        positionAt(anchorX, 0, anchorZ, shadowTarget);
        seatLight(sun, SUN_LOCAL, anchorBasis, shadowTarget);
        shadowAnchorX = anchorX;
        shadowAnchorZ = anchorZ;
        renderer.shadowMap.needsUpdate = true;
        shadowWait = shadowInterval;
      }
    }
  }

  // the sky dome is centred on the flat origin, so it has to trail the camera
  sky.dome.position.copy(camera.position);
  sky.clouds.position.copy(camera.position);

  /* The interaction raycast is only needed ~12 times a second, not every
   * frame; it also allocates a mesh array per call. */
  pickAcc += dt;
  if (pickAcc >= 0.08) {
    pickAcc = 0;
    hovered = (!planetView && player.locked && !player.uiBlocked) ? player.pick(world.interactables) : null;
  }
  const promptText = hovered ? `E  ·  ${hovered.label.replace(/^.*?·\s*/, '')}` : '';
  if (promptText !== lastPromptText) { lastPromptText = promptText; hud.setPrompt(promptText); }
  const nextInteractState = !!hovered;
  const nextBikeState = ebike.riding;
  if (nextInteractState !== mobileInteractState || nextBikeState !== mobileBikeState) {
    mobileInteractState = nextInteractState;
    mobileBikeState = nextBikeState;
    hud.setMobileActionState({ interact: nextInteractState, bike: true });
    hud.setBikeLabel(nextBikeState);
  }
  updateFlightLod();
  if (!planetView) visibility.update(camera);
  pipeline.render();
  if (!firstCompletedRenderRecorded) {
    firstCompletedRenderRecorded = true;
    startupProfile.push({ label: 'first completed render', duration: +(performance.now() - startupStartedAt).toFixed(2) });
    window.__startupProfile = startupProfile;
  }

  /* The pipeline samples the scene boundary before the fullscreen passes. The
   * shadow wrapper isolates the shadow-map work performed inside scene render. */
  fpsAcc += frameDt;
  fpsFrames += 1;
  if (fpsAcc >= 0.5) {
    perf.fps = Math.round(fpsFrames / fpsAcc);
    perf.ms = +(fpsAcc / fpsFrames * 1000).toFixed(1);
    fpsAcc = 0;
    fpsFrames = 0;
  }
  const stats = pipeline.stats;
  perf.calls = Math.max(0, stats.sceneCalls - shadowStats.calls);
  perf.tris = Math.max(0, stats.sceneTris - shadowStats.tris);
  perf.shadowCalls = shadowStats.calls;
  perf.shadowTris = shadowStats.tris;
  perf.postCalls = stats.postCalls;
  perf.postTris = stats.postTris;
  perf.totalCalls = stats.totalCalls;
  perf.totalTris = stats.totalTris;
  perf.scale = pipeline.scale;
  perf.quality = qualityName === 'auto' ? `auto:${currentTier.name}` : qualityName;
  const drawingBuffer = renderer.getDrawingBufferSize(drawingBufferSize);
  perf.renderWidth = pipeline.size.x;
  perf.renderHeight = pipeline.size.y;
  perf.bufferWidth = drawingBuffer.x;
  perf.bufferHeight = drawingBuffer.y;
  perf.dpr = window.devicePixelRatio || 1;
  window.__perf = perf;
  // flat authoring coordinates, so what the readout says is what the code uses
  hud.setCoords(player.pos, player.yaw, player.pitch, dt, perf);

}

/* Kick off shader compilation for everything in the scene now, against the
 * same render target and lights the real frames use, so the first time a
 * building or the night windows come into view does not hitch. */
try {
  renderer.setRenderTarget(pipeline.rtScene);
  const warm = renderer.compileAsync(scene, camera);
  renderer.setRenderTarget(null);
  warm?.catch?.(() => {});
} catch { renderer.setRenderTarget(null); }

requestAnimationFrame(frame);

/* Hide the HTML-only loader only after the first real frame has been submitted.
 * This keeps slow world construction and first-frame shader work from exposing
 * a white canvas, while avoiding any fake 100% progress claim. */
requestAnimationFrame(() => {
  window.__sakuraReady = true;
  startupProfile.push({ label: 'first render scheduled', duration: +(performance.now() - startupStartedAt).toFixed(2) });
  window.__startupProfile = startupProfile;
  if (import.meta.env?.DEV) console.table(startupProfile);
  bootReady = true;
  bootStep(100, 'Ready to explore');
  if (bootEnter) {
    bootEnter.disabled = false;
    bootEnter.textContent = 'ENTER TOWN';
  }
});

// expose a little for tuning from the console
window.__scene = {
  scene, camera, renderer, pipeline, world, player, ebike, character,
  thirdPersonCamera, thirdPersonCameraError, music, hud, input, sun, fill, bounce, hemi, THREE,
};
window.__scene.thirdPersonCamera = thirdPersonCamera;
window.__setOutlineRes = setOutlineResolution;
window.__setControlMode = (mode) => input.setControlMode(mode);
window.__sectorDebug = () => {
  const sector = world.sectorPrototype;
  const normal = new THREE.Vector3(...sector.surfaceNormal).normalize();
  const cameraDirection = camera.position.clone().sub(CENTER).normalize();
  return {
    id: sector.id,
    offsetX: sector.offsetX,
    longitudeDegrees: (sector.offsetX / R) * 180 / Math.PI,
    bounds: sector.bounds,
    sphericalCenter: sector.sphericalCenter,
    surfaceNormal: sector.surfaceNormal,
    cameraDot: normal.dot(cameraDirection),
    likelyBehindCamera: normal.dot(cameraDirection) < 0,
    beforeBake: sector.beforeBake,
    afterBake: sector.afterBake,
    interactionCount: world.interactables.filter((i) => i.id?.startsWith(`${sector.id}:`)).length,
    trainEntityCount: world.train ? 1 : 0,
  };
};
window.__planetCoverageDebug = () => ({
  sectorCount: world.sectorRecords.length,
  sectors: world.sectorRecords.map((sector) => ({
    id: sector.id,
    kind: sector.kind,
    offsetX: sector.offsetX,
    longitudeDegrees: sector.offsetX / R * 180 / Math.PI,
    bounds: sector.bounds,
    interactions: sector.interactions,
    beforeBake: sector.beforeBake,
    afterBake: sector.afterBake,
  })),
  playableSectorCount: world.sectorRecords.length,
  decorativeSectorCount: 0,
  interactionCount: world.interactables.length,
  trainCount: world.train ? 1 : 0,
  bake: world.bakeStats,
  instancing: world.propInstancing,
  railwayChunks: world.railwayChunks,
});

if (import.meta.env?.DEV) {
  /**
   * Dev capture: render one frame at a fixed size and post it to the dev
   * server, so framing and colour can be reviewed outside the browser.
   */
  window.__shot = async (name = 'shot', W = 1600, H = 900, opts = {}) => {
    if (opts.pos) player.pos.set(opts.pos[0], player.pos.y, opts.pos[2]);
    if (opts.y !== undefined) player.pos.y = opts.y;
    if (opts.yaw !== undefined) player.yaw = opts.yaw;
    if (opts.pitch !== undefined) player.pitch = opts.pitch;
    if (opts.orbit !== undefined) {
      // external view of the whole planet
      if (!planetView) setPlanetView(true);
      orbit = opts.orbit;
      orbitDir.set(Math.sin(orbit) * (opts.tilt ?? 0.8), 1.0, Math.cos(orbit) * (opts.tilt ?? 0.8)).normalize();
      camera.position.copy(CENTER).addScaledVector(orbitDir, R * (opts.dist ?? 3.3));
      camera.up.set(0, 1, 0);
      camera.lookAt(CENTER);
      sun.target.position.copy(CENTER);
      sun.position.copy(CENTER).add(new THREE.Vector3(-1.05, 0.95, 0.75).multiplyScalar(R * 2.2));
      hemi.position.set(0, 1, 0);
      bounce.visible = false;
    } else {
      if (planetView) setPlanetView(false);
      bounce.visible = true;
      // always resync the camera: the rAF loop is throttled when the page is
      // not compositing, so the camera cannot be assumed to match the player
      player.pos.y = world.heightAt(player.pos.x, player.pos.z);
      player.bob = 0;
      player.applyCamera(0);
    }
    if (opts.ink !== undefined) pipeline.enabled.ink = opts.ink;
    if (opts.grade !== undefined) pipeline.enabled.grade = opts.grade;
    pipeline.forceScale = opts.scale || 1;

    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    pipeline.setSize(W, H);
    setOutlineResolution(pipeline.size.x, pipeline.size.y);
    if (opts.orbit === undefined) {
      const b = basisAt(player.pos.x, player.pos.z);
      positionAt(player.pos.x, 0, player.pos.z, shadowTarget);
      seatLight(sun, SUN_LOCAL, b, shadowTarget);
      seatLight(fill, FILL_LOCAL, b, shadowTarget);
      seatLight(bounce, BOUNCE_LOCAL, b, shadowTarget);
      hemi.position.copy(b.up);
    }
    // in orbit the dome stays put so its gradient reads as a real sky
    if (!planetView) {
      sky.dome.position.copy(camera.position);
      sky.clouds.position.copy(camera.position);
    } else {
      sky.dome.position.set(0, 0, 0);
      sky.clouds.position.set(0, 0, 0);
    }
    resetRenderStats();
    pipeline.render();

    const off = document.createElement('canvas');
    const outW = opts.outW || W;
    off.width = outW;
    off.height = Math.round((outW * H) / W);
    off.getContext('2d').drawImage(canvas, 0, 0, off.width, off.height);
    const data = off.toDataURL('image/jpeg', opts.quality || 0.86);
    const r = await fetch('/__shot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, data }),
    });
    return r.json();
  };
}
