/* ------------------------------------------------------------------ *
 * Quality tiers + the adaptive governor.
 *
 * The scene is draw-call heavy and the post chain is fill heavy, so no single
 * knob fixes every device.  Instead there is a ladder of tiers, best (0) to
 * cheapest (5), that trade the things players notice least first:
 *
 *   render scale  ->  shadow resolution / refresh rate  ->  FXAA  ->
 *   16-bit scene buffer  ->  ink pass
 *
 * `auto` (the default) starts from a guess about the device and then lets the
 * Governor move along the ladder using the *measured* frame time, aiming at a
 * steady 60 fps.  It drops fast when frames run long and climbs back slowly,
 * with exponential back-off after a climb that did not hold.  The manual
 * presets (F key) pin one tier and switch the governor off.
 *
 * `scale` multiplies the window in each axis, so 1.0 = 1 render pixel per CSS
 * pixel and 0.5 = a quarter of the pixels.
 * ------------------------------------------------------------------ */

const KEY = 'sakura-crossing-quality-v2';
const TIER_KEY = 'sakura-crossing-auto-tier';

/* Shadows are never switched off: toggling them changes every material's
 * shader program and would cause a compile hitch.  The low tiers just use a
 * small map that is redrawn rarely. */
export const TIERS = [
  { name: 'ultra', scale: 1.0, shadowMap: 2048, shadowGrid: 2, shadowInterval: 0.10, fxaa: true, ink: true, half: true, fog: 1.00, hull: 80, prop: Infinity, cast: Infinity },
  { name: 'high', scale: 0.9, shadowMap: 1536, shadowGrid: 3, shadowInterval: 0.15, fxaa: true, ink: true, half: true, fog: 0.94, hull: 70, prop: 150, cast: 95 },
  { name: 'medium', scale: 0.8, shadowMap: 1024, shadowGrid: 4, shadowInterval: 0.20, fxaa: true, ink: true, half: false, fog: 0.85, hull: 60, prop: 120, cast: 80 },
  { name: 'low', scale: 0.7, shadowMap: 1024, shadowGrid: 5, shadowInterval: 0.30, fxaa: false, ink: true, half: false, fog: 0.75, hull: 50, prop: 100, cast: 68 },
  { name: 'lower', scale: 0.6, shadowMap: 512, shadowGrid: 6, shadowInterval: 0.50, fxaa: false, ink: true, half: false, fog: 0.60, hull: 40, prop: 85, cast: 58 },
  { name: 'minimum', scale: 0.5, shadowMap: 512, shadowGrid: 8, shadowInterval: 0.80, fxaa: false, ink: false, half: false, fog: 0.48, hull: 30, prop: 70, cast: 48 },
];

/** What the F key cycles through. `tier` is the fixed tier, or null for auto. */
export const PRESETS = {
  auto: { tier: null },
  quality: { tier: 0 },
  balanced: { tier: 2 },
  performance: { tier: 4 },
};
export const QUALITY_ORDER = ['auto', 'quality', 'balanced', 'performance'];

export function loadQuality() {
  try {
    const v = localStorage.getItem(KEY);
    if (v && PRESETS[v]) return v;
  } catch { /* storage is optional */ }
  return 'auto';
}

export function saveQuality(name) {
  try { localStorage.setItem(KEY, name); } catch { /* optional */ }
}

export function nextQuality(name) {
  const i = QUALITY_ORDER.indexOf(name);
  return QUALITY_ORDER[(i + 1) % QUALITY_ORDER.length];
}

export function loadAutoTier() {
  try {
    const raw = localStorage.getItem(TIER_KEY);
    if (raw === null || raw === '') return null;   // Number(null) is 0: don't read "nothing saved" as tier 0
    const v = Number(raw);
    if (Number.isInteger(v) && v >= 0 && v < TIERS.length) return v;
  } catch { /* optional */ }
  return null;
}

export function saveAutoTier(t) {
  try { localStorage.setItem(TIER_KEY, String(t)); } catch { /* optional */ }
}

/**
 * What kind of GPU is this?  Returns the tier `auto` starts from and the BEST
 * tier it may ever climb to (`min`, since tier 0 is the best), so a 2012 laptop
 * or a mid-range phone is never asked to try ultra settings and spend seconds
 * stuttering to find out it cannot hold them.
 *
 *   software / very old iGPU     start 5, never better than tier 3
 *   Intel HD 2000-4000, GMA      start 4, never better than tier 2
 *   mid/low mobile GPU           start 3-4, never better than tier 1-2
 *   everything else              start 2, may climb to tier 0
 */
export function classifyDevice(renderer, { touch = false } = {}) {
  let gpu = '';
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  } catch { /* unknown */ }
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  let start = 2;
  let min = 0;
  let kind = 'desktop';

  if (/llvmpipe|SwiftShader|Software|Microsoft Basic/i.test(gpu)) {
    start = 5; min = 3; kind = 'software';
  } else if (/Intel/i.test(gpu) && /HD Graphics\s*(2\d{3}|3\d{3}|4\d{3}|5\d{2}|P?\d{0,3}\b)|GMA|Intel\(R\) HD Graphics(?!\s*\d)/i.test(gpu)
    && !/UHD|Iris|Xe|Arc/i.test(gpu)) {
    start = 4; min = 2; kind = 'old-igpu';
  } else if (touch || /Mali|Adreno|PowerVR|Apple GPU|Immortalis|Xclipse|Videocore|Tegra/i.test(gpu)) {
    kind = 'mobile';
    if (/Mali-(T|G[345]\d?\b)|Adreno \(?TM\)? ?[2345]\d\d|PowerVR|Videocore/i.test(gpu) || cores <= 4 || mem <= 3) {
      start = 4; min = 2;
    } else if (/Mali-G(5[2-9]|6\d|7[0-4])|Adreno \(?TM\)? ?6[0-3]\d/i.test(gpu) || mem <= 6) {
      start = 3; min = 1;          // mid-range (e.g. Dimensity 1080 / Mali-G68)
    } else {
      start = 2; min = 0;          // flagship
    }
  } else if (cores <= 2 || mem <= 2) {
    start = 4; min = 2; kind = 'low-end';
  } else if (cores <= 4 || mem <= 4) {
    start = 3; min = 1; kind = 'modest';
  }

  const saved = loadAutoTier();
  if (saved !== null) start = Math.max(min, saved);
  return { start, min, kind, gpu };
}

/**
 * Frame-time governor.  Feed it the wall-clock time of every *rendered* frame.
 *
 *  - Every `window` seconds it looks at the average frame time.
 *  - Slower than `slowMs`  -> step down (two steps if it is very slow).
 *  - Faster than `fastMs` for `upWait` seconds -> try one step up.  If that
 *    step has to be undone within `probeSec`, `upWait` doubles (up to 90 s), so
 *    a device that cannot hold a tier stops being asked to.
 */
export class Governor {
  constructor({
    start = 2, min = 0, max = TIERS.length - 1, onChange = () => {},
    slowMs = 20.0, fastMs = 18.0, verySlowMs = 28, windowSec = 0.6,
    settleSec = 0.6, upWait = 8, probeSec = 10,
  } = {}) {
    this.tier = start;
    this.min = min;
    this.max = max;
    this.onChange = onChange;
    this.slowMs = slowMs;
    this.fastMs = fastMs;
    this.verySlowMs = verySlowMs;
    this.windowSec = windowSec;
    this.settleSec = settleSec;
    this.baseUpWait = upWait;
    this.upWait = upWait;
    this.probeSec = probeSec;
    this.enabled = true;
    this._sum = 0;
    this._n = 0;
    this._t = 0;
    this._settle = 1.2;      // let the first frames (shader compile, uploads) go by
    this._fastFor = 0;
    this._lastUpAt = -Infinity;
    this._clock = 0;
  }

  setTier(t, silent = false) {
    this.tier = Math.max(this.min, Math.min(this.max, t));
    this._reset();
    if (!silent) this.onChange(this.tier);
  }

  _reset() {
    this._sum = 0;
    this._n = 0;
    this._t = 0;
    this._fastFor = 0;
    this._settle = this.settleSec;
  }

  /** @param ms wall-clock time since the previous rendered frame */
  sample(ms) {
    if (!this.enabled) return;
    const sec = ms / 1000;
    this._clock += sec;
    // tab switches, debugger pauses and the like say nothing about performance
    if (ms > 250) { this._reset(); return; }
    if (this._settle > 0) { this._settle -= sec; return; }

    this._sum += ms;
    this._n += 1;
    this._t += sec;
    if (this._t < this.windowSec) return;

    const avg = this._sum / this._n;
    const span = this._t;
    this._sum = 0;
    this._n = 0;
    this._t = 0;

    if (avg > this.slowMs && this.tier < this.max) {
      if (this._clock - this._lastUpAt < this.probeSec) {
        this.upWait = Math.min(90, this.upWait * 2);
      }
      const step = avg > this.verySlowMs ? 2 : 1;
      this.setTier(this.tier + step);
      return;
    }

    if (avg < this.fastMs && this.tier > this.min) {
      this._fastFor += span;
      if (this._fastFor >= this.upWait) {
        this._lastUpAt = this._clock;
        this.setTier(this.tier - 1);
      }
    } else {
      this._fastFor = 0;
      // a long stable stretch at a tier makes it safe to try cheaper back-off again
      if (this._clock - this._lastUpAt > 60) this.upWait = Math.max(this.baseUpWait, this.upWait / 2);
    }
  }
}
