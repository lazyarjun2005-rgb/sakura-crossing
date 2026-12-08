/* ------------------------------------------------------------------ *
 * Minimal HUD: a start card, a small crosshair, an interaction prompt,
 * a compact control legend and the H key guide.  The legend is the only
 * permanently visible instruction block, so it stays small enough not to
 * compete with the frame.
 * ------------------------------------------------------------------ */

import { createHelp } from './help.js';

export function createHud({ volume = 0.34, parent = document.body } = {}) {
  const el = (tag, cls, parent, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    (parent || document.body).appendChild(n);
    return n;
  };

  const root = el('div', 'hud', parent);

  const crosshair = el('div', 'crosshair', root);
  const prompt = el('div', 'prompt', root, '');
  const toast = el('div', 'toast', root, '');

  /* ------------------------------------------------------------------ *
   * The bottom-left legend.  Three rows, each one wrapped in its own flex
   * container, so a narrow window wraps inside a row instead of dropping
   * instructions off the edge.  Built once; nothing here updates per frame.
   * ------------------------------------------------------------------ */
  const hudKey = (label, accent = false) => `<kbd class="hud-key${accent ? ' hud-key--accent' : ''}">${label}</kbd>`;
  const hudItem = (keys, label) => {
    // A key cap for each key reads as a keyboard; the description stays short
    // enough that three rows fit above a 1366 x 768 frame.
    const caps = keys.map((key) => hudKey(key, key === 'H')).join('');
    return `<span class="controls-item"><span class="controls-keys">${caps}</span><span class="controls-label">${label}</span></span>`;
  };
  const hudRow = (name, items) => `
    <div class="controls-row">
      <span class="controls-row-label">${name}</span>
      ${items.join('')}
    </div>`;

  const controlsHud = el('div', 'controls-hud', root, [
    hudRow('Move', [
      hudItem(['W', 'A', 'S', 'D'], 'Walk'),
      hudItem(['Shift'], 'Run'),
      hudItem(['Mouse'], 'Look'),
      hudItem(['E'], 'Interact'),
    ]),
    hudRow('World', [
      hudItem(['V'], 'E-bike'),
      hudItem(['P'], 'Planet View'),
      hudItem(['B'], '1st / 3rd Camera'),
      hudItem(['M'], 'Music'),
      hudItem(['C'], 'Coordinates'),
      hudItem(['R'], 'Reset'),
    ]),
    hudRow('System', [
      hudItem(['F'], 'Quality'),
      hudItem(['N'], 'Day / Night'),
      hudItem(['L'], 'Fly / Land'),
      hudItem(['Space'], 'Up'),
      hudItem(['Q'], 'Down'),
      hudItem(['H'], 'Help'),
      hudItem(['Esc'], 'Release'),
    ]),
  ].join(''));
  controlsHud.setAttribute('role', 'group');
  controlsHud.setAttribute('aria-label', 'Keyboard and mouse controls');

  /* Coordinate readout, off by default and toggled with C.
   *
   * It reports the *flat authoring* position, not the position on the sphere,
   * because that is the only coordinate system any of the builders, colliders
   * or camera calls use -- the planet projection is applied after everything is
   * placed.  The third line is a ready-made `__shot` argument, so a spot can be
   * quoted straight into a camera call or a bug report. */
  const coords = el('div', 'coords', root, '');
  let lastLine = '';

  const mobileControls = el('div', 'mobile-controls', root);
  const mobileActions = {};
  const ICONS = {
    run: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="14" cy="4" r="2"/><path d="m12 8 3 3-2 3m-1-6-3 3 2 2-2 6m6-5 3 4m-5-3-4 1"/></svg>',
    interact: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v7-3a1.5 1.5 0 0 1 3 0v5c0 4-2.5 6-6 6h-2c-2 0-3-1-4-3l-2-3a1.5 1.5 0 0 1 2-1.5Z"/></svg>',
    bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17 10 9h4l4 8m-7-8 2 8m-5-5h7"/></svg>',
    camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h4l2-2h4l2 2h4v11H4Z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    reset: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V4m0 0h4M4 4a8 8 0 1 1-1 10"/></svg>',
    planet: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16"/></svg>',
    quality: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="18" r="2"/></svg>',
    music: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l10-2v13M9 8l10-2"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>',
    coords: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>',
    fly: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 13c4 .5 7-1.5 10-7 3 5.5 6 7.5 10 7-3 1.4-5 1.6-7 4.2-1-2.4-2-3.2-3-3.2s-2 .8-3 3.2c-2-2.6-4-2.8-7-4.2Z"/></svg>',
    flyup: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>',
    flydown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m-6-6 6 6 6-6"/></svg>',
    environment: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
    help: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.4 9.2a2.7 2.7 0 0 1 5.2 1c0 1.9-2.6 2.1-2.6 4"/><circle cx="12" cy="17.4" r=".8" fill="currentColor" stroke="none"/></svg>',
  };
  const addMobileButton = (key, label, extra = '') => {
    const button = el('button', `mobile-button ${extra}`, mobileControls, `${ICONS[key] || ''}<span>${label}</span>`);
    button.type = 'button';
    button.dataset.action = key;
    button.setAttribute('aria-label', label);
    mobileActions[key] = button;
    return button;
  };
  const runButton = addMobileButton('run', 'Run', 'mobile-button--run');
  const interactButton = addMobileButton('interact', 'Use', 'mobile-button--interact');
  const bikeButton = addMobileButton('bike', 'Bike');
  const cameraButton = addMobileButton('camera', 'Cam');
  const resetButton = addMobileButton('reset', 'Reset', 'mobile-button--small');
  const planetButton = addMobileButton('planet', 'Planet', 'mobile-button--small');
  const qualityButton = addMobileButton('quality', 'Quality', 'mobile-button--small');
  const musicButton = addMobileButton('music', 'Music', 'mobile-button--small');
  const coordsButton = addMobileButton('coords', 'Coords', 'mobile-button--small');
  const environmentButton = addMobileButton('environment', 'Day', 'mobile-button--small');
  const flyButton = addMobileButton('fly', 'Fly', 'mobile-button--small');
  const helpButton = addMobileButton('help', 'Help', 'mobile-button--small');
  // climb / descend while flying: only shown in flight
  const flyUpButton = addMobileButton('flyup', 'Up', 'mobile-button--small is-hidden');
  const flyDownButton = addMobileButton('flydown', 'Down', 'mobile-button--small is-hidden');
  const fullscreen = el('div', 'fullscreen-controls', root);
  const expandButton = el('button', 'fullscreen-button', fullscreen, '↗');
  const exitButton = el('button', 'fullscreen-button', fullscreen, '↙');
  exitButton.classList.add('is-hidden');
  expandButton.type = exitButton.type = 'button';
  expandButton.setAttribute('aria-label', 'Enter fullscreen');
  exitButton.setAttribute('aria-label', 'Exit fullscreen');

  const overlay = el('div', 'overlay', root);
  overlay.dataset.mode = 'start';
  overlay.innerHTML = `
    <section class="menu-panel" role="dialog" aria-labelledby="menu-title">
      <div class="menu-art" aria-hidden="true">
        <div class="art-index">Nihonmachi · 05:42 PM</div>
        <div class="art-kanji">春の日本街</div>
        <div class="crossing-mark">
          <i class="bar"></i><i class="bar"></i>
          <span class="signal"><i></i><i></i></span>
        </div>
        <div class="art-caption">
          <span>Walk slowly</span>
          <strong>桜の季節</strong>
        </div>
      </div>
      <div class="menu-copy">
        <div class="menu-kicker">
          <span class="start-only">A quiet spring walk</span>
          <span class="pause-only">Intermission · Paused</span>
        </div>
        <h1 id="menu-title">Sakura <span>Crossing</span></h1>
        <div class="menu-jp">桜踏切 <small>SAKURA CROSSING</small></div>
        <p class="menu-description start-only">
          沿着樱花盛开的日本街慢慢散步。穿过铁道、商店街与河岸，
          看一座三渲二小镇在黄昏里醒来。
        </p>
        <p class="menu-description pause-only">
          The scene is waiting where you left it. Adjust the music volume,
          then continue your walk when you're ready.
        </p>
        <div class="control-strip">
          <span><b>WASD</b> Move</span>
          <span><b>Mouse</b> Look</span>
          <span><b>E</b> Interact</span>
          <span><b>Shift</b> Run</span>
          <span><b>V</b> E-Bike</span>
          <span><b>L</b> Fly</span>
          <span><b>M</b> Music</span>
          <span><b>C</b> Coordinates</span>
          <span><b>H</b> All Controls</span>
        </div>
        <label class="audio-control pause-only pause-stack">
          <span class="audio-head">
            <span>Background Music</span>
            <output for="music-volume">34%</output>
          </span>
          <input id="music-volume" class="volume-slider" type="range"
            min="0" max="100" step="1" value="34" aria-label="Background music volume" />
        </label>
        <button class="menu-action" type="button">
          <span class="start-only">进入日本街</span>
          <span class="pause-only">Resume Walk</span>
          <i aria-hidden="true">→</i>
        </button>
        <div class="menu-foot">
          <span>3D scene · 2D animation spirit</span>
          <span class="start-only">CLICK TO BEGIN</span>
          <span class="pause-only">ESC TO PAUSE</span>
        </div>
      </div>
    </section>`;

  const actionButton = overlay.querySelector('.menu-action');
  const audioControl = overlay.querySelector('.audio-control');
  const volumeSlider = overlay.querySelector('.volume-slider');
  const volumeOutput = overlay.querySelector('.audio-head output');
  const setVolumeReadout = (value) => {
    const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
    volumeSlider.value = String(percent);
    volumeSlider.style.setProperty('--volume', `${percent}%`);
    volumeOutput.value = `${percent}%`;
    volumeOutput.textContent = `${percent}%`;
    volumeSlider.setAttribute('aria-valuetext', `${percent}%`);
  };
  setVolumeReadout(volume);

  /* The guide lives inside the HUD root, after the start/pause overlay, so it
   * paints above it.  Its listeners are capture-phase and created once. */
  const help = createHelp({
    parent: root,
    onOpen: () => api.onHelpOpen?.(),
    onClose: (reason) => api.onHelpClose?.(reason),
  });

  let toastTimer = null;
  let coordsOn = false;
  let coordsAcc = 0;
  let startedOnce = false;

  const api = {
    root,
    overlay,
    mobileControls,
    fullscreen,
    onStart: null,
    onVolumeChange: null,
    onMobileAction: null,
    onFullscreen: null,
    onHelpOpen: null,
    onHelpClose: null,
    /** Brief centre-screen note that fades itself out. */
    flash(text, ms = 1400) {
      toast.textContent = text;
      toast.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('on'), ms);
    },
    setPrompt(text) {
      if (text) {
        prompt.textContent = text;
        prompt.classList.add('on');
      } else {
        prompt.classList.remove('on');
      }
    },
    setPlanetView(on) {
      crosshair.classList.toggle('hidden', on);
    },
    setTouchMode(on) {
      root.classList.toggle('touch-mode', on);
      document.body.classList.toggle('touch-game', on);
      mobileControls.classList.toggle('is-hidden', !on);
      fullscreen.classList.toggle('is-hidden', !on);
    },
    setMobileActionState({ interact = false, bike = false } = {}) {
      interactButton.classList.toggle('is-available', interact);
      interactButton.setAttribute('aria-hidden', interact ? 'false' : 'true');
      bikeButton.classList.toggle('is-available', bike);
      bikeButton.setAttribute('aria-hidden', bike ? 'false' : 'true');
    },
    setBikeLabel(riding) {
      bikeButton.querySelector('span').textContent = riding ? 'Off' : 'Bike';
    },
    setCameraState(on) {
      cameraButton.classList.toggle('is-active', on);
      cameraButton.querySelector('span').textContent = on ? '3D' : 'Cam';
    },
    setFlyState(on) {
      flyButton.classList.toggle('is-active', on);
      flyUpButton.classList.toggle('is-hidden', !on);
      flyDownButton.classList.toggle('is-hidden', !on);
    },
    setPlanetState(on) {
      planetButton.classList.toggle('is-active', on);
    },
    setMusicState(muted) {
      musicButton.classList.toggle('is-active', !muted);
    },
    setEnvironmentState(mode) {
      const night = mode === 'night';
      environmentButton.classList.toggle('is-active', night);
      environmentButton.querySelector('span').textContent = night ? 'Night' : 'Day';
      environmentButton.setAttribute('aria-label', night ? 'Switch to day' : 'Switch to night');
    },
    setFullscreenState(on) {
      expandButton.classList.toggle('is-hidden', on);
      exitButton.classList.toggle('is-hidden', !on);
    },
    setLocked(locked) {
      if (locked) startedOnce = true;
      const guideUp = help.isOpen();
      overlay.dataset.mode = startedOnce ? 'paused' : 'start';
      // Opening the guide releases pointer lock; the pause card must not slide
      // in underneath it.  It comes back if the guide closes without relocking.
      overlay.classList.toggle('hidden', locked || guideUp);
      overlay.setAttribute('aria-hidden', locked || guideUp ? 'true' : 'false');
      crosshair.classList.toggle('on', locked && !guideUp);
      controlsHud.classList.toggle('on', locked && !guideUp);
      if (!locked && !guideUp) {
        requestAnimationFrame(() => actionButton.focus({ preventScroll: true }));
      }
    },
    setVolume(value) {
      setVolumeReadout(value);
    },
    setMuted(muted) {
      audioControl.classList.toggle('muted', muted);
    },
    toggleHelp() {
      help.toggle();
    },
    openHelp() {
      help.open();
    },
    closeHelp(reason = 'button') {
      help.close(reason);
    },
    get helpOpen() { return help.isOpen(); },
    toggleCoords() {
      coordsOn = !coordsOn;
      coords.classList.toggle('on', coordsOn);
      coordsAcc = 1e9;
      return coordsOn;
    },
    get coordsVisible() { return coordsOn; },
    /**
     * @param p  the player's flat position (x, y = ground/feet height, z)
     * @param yaw,pitch  the look direction, in the same units `__shot` takes
     */
    setCoords(p, yaw, pitch, dt = 0, perf = null) {
      if (!coordsOn) return;
      // ten updates a second: at frame rate the digits are unreadable
      coordsAcc += dt;
      if (coordsAcc < 0.1) return;
      coordsAcc = 0;
      const n = (v, d = 2) => v.toFixed(d);
      // fold the yaw into (-PI, PI] so it matches what the camera calls use
      let y = yaw % (Math.PI * 2);
      if (y > Math.PI) y -= Math.PI * 2;
      if (y <= -Math.PI) y += Math.PI * 2;
      /* Which way that yaw is actually looking.
       *
       * `forward = (-sin yaw, 0, -cos yaw)`, so yaw 0 faces -z and yaw grows
       * *clockwise* through -x: the index has to count down the table, not up.
       * Counting up gets every direction except north and south exactly
       * mirrored, which is worse than having no compass at all. */
      const DIRS = ['north +z', 'north-west', 'west -x', 'south-west',
        'south -z', 'south-east', 'east +x', 'north-east'];
      const compass = DIRS[(((4 - Math.round((y / (Math.PI * 2)) * 8)) % 8) + 8) % 8];
      lastLine = `{ pos: [${n(p.x, 1)}, 0, ${n(p.z, 1)}], yaw: ${n(y)}, pitch: ${n(pitch)} }`;
      coords.innerHTML =
        `<span class="k">x</span>${n(p.x)} <span class="k">z</span>${n(p.z)} `
        + `<span class="k">y</span>${n(p.y)}<br>`
        + `<span class="k">yaw</span>${n(y)} <span class="k">pitch</span>${n(pitch)}`
        + ` <span class="d">${compass}</span><br>`
        + `<span class="s">${lastLine}</span>`
        + (perf
          ? `<br><span class="k">fps</span>${perf.fps} <span class="k">ms</span>${perf.ms}`
            + ` <span class="k">main</span>${perf.calls}/${(perf.tris / 1000).toFixed(0)}k`
            + ` <span class="k">shadow</span>${perf.shadowCalls}/${(perf.shadowTris / 1000).toFixed(0)}k`
            + ` <span class="k">post</span>${perf.postCalls}/${(perf.postTris / 1000).toFixed(0)}k`
            + ` <span class="k">total</span>${perf.totalCalls}/${(perf.totalTris / 1000).toFixed(0)}k`
            + ` <span class="d">${perf.renderWidth}x${perf.renderHeight} · DPR ${Number(perf.dpr || 1).toFixed(2)}</span>`
            + ` <span class="d">${perf.quality} ${Math.round((perf.scale || 1) * 100)}%</span>`
          : '')
        + `<br><span class="d">click or Shift+C to copy</span>`;
    },
    /**
     * Copy the current position to the clipboard.
     *
     * Two routes because neither is reliable on its own: `navigator.clipboard`
     * needs a secure context and a user gesture, and a pointer-locked canvas
     * swallows the click.  The textarea fallback works in both cases.
     */
    copyCoords() {
      if (!lastLine) return false;
      const done = () => { api.flash('copied  ·  ' + lastLine, 2200); return true; };
      try {
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(lastLine).then(done, () => api.copyFallback(lastLine));
          return true;
        }
      } catch { /* fall through to the textarea */ }
      return api.copyFallback(lastLine) ? done() : false;
    },
    copyFallback(text) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    },
    /** Remove every window-level listener and the HUD subtree.  The game does
     * not recreate its UI, but this makes a hot reload or a future rebuild of
     * the HUD safe rather than stacking duplicate key listeners. */
    destroy() {
      window.removeEventListener('keydown', onHudKeyDown);
      help.destroy();
      root.remove();
    },
  };

  actionButton.addEventListener('click', (e) => {
    e.stopPropagation();
    api.onStart?.();
  });
  overlay.addEventListener('click', (e) => {
    if (e.target.closest('.audio-control')) return;
    api.onStart?.();
  });
  for (const event of ['click', 'pointerdown', 'pointerup']) {
    audioControl.addEventListener(event, (e) => e.stopPropagation());
  }
  volumeSlider.addEventListener('input', () => {
    const next = Number(volumeSlider.value) / 100;
    setVolumeReadout(next);
    api.onVolumeChange?.(next);
  });

  /* Buttons that act while held, rather than on tap. */
  const HOLD = new Set(['run', 'flyup', 'flydown']);
  const tap = (button, action) => {
    let pointerId = null;
    button.addEventListener('pointerdown', (event) => {
      if (pointerId !== null) return;
      event.preventDefault();
      event.stopPropagation();
      pointerId = event.pointerId;
      button.setPointerCapture?.(event.pointerId);
      button.classList.add('is-pressed');
      api.onMobileAction?.(HOLD.has(action) ? `${action}-start` : action, button);
    }, { passive: false });
    button.addEventListener('pointerup', (event) => {
      if (event.pointerId !== pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      button.classList.remove('is-pressed');
      if (HOLD.has(action)) api.onMobileAction?.(`${action}-end`, button);
      pointerId = null;
    }, { passive: false });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      button.addEventListener(type, (event) => {
        if (pointerId === null) return;
        if (pointerId !== null && event.pointerId !== undefined && event.pointerId !== pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        button.classList.remove('is-pressed');
        if (HOLD.has(action)) api.onMobileAction?.(`${action}-end`, button);
        pointerId = null;
      }, { passive: false });
    }
  };
  tap(runButton, 'run');
  tap(interactButton, 'interact');
  tap(bikeButton, 'bike');
  tap(cameraButton, 'camera');
  tap(resetButton, 'reset');
  tap(planetButton, 'planet');
  tap(qualityButton, 'quality');
  tap(musicButton, 'music');
  tap(coordsButton, 'coords');
  tap(flyButton, 'fly');
  tap(flyUpButton, 'flyup');
  tap(flyDownButton, 'flydown');
  tap(environmentButton, 'environment');
  tap(helpButton, 'help');
  expandButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    api.onFullscreen?.(true);
  });
  exitButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    api.onFullscreen?.(false);
  });

  /* H is owned by `help.js` now.  C remains here, but it must not toggle a
   * readout behind the open guide. */
  const onHudKeyDown = (e) => {
    if (help.isOpen()) return;
    if (e.code === 'KeyC') {
      // Shift+C copies the position; plain C toggles the readout
      if (e.shiftKey) {
        if (coordsOn) api.copyCoords();
      } else {
        api.flash(api.toggleCoords() ? 'coordinates on' : 'coordinates off', 900);
      }
    }
  };
  window.addEventListener('keydown', onHudKeyDown);

  // the readout is clickable too, for when the pointer is not locked
  coords.style.pointerEvents = 'auto';
  coords.style.cursor = 'copy';
  coords.addEventListener('click', (e) => {
    e.stopPropagation();
    api.copyCoords();
  });

  return api;
}
