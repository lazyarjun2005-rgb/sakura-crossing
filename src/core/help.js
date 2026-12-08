/* ------------------------------------------------------------------ *
 * Sakura Crossing -- control guide.
 *
 * A single, static overlay opened with H.  It is plain DOM and CSS:
 * no per-frame work, no framework and no animation loop.  The world
 * keeps rendering underneath, but every game hotkey is ignored while
 * the guide is up (see the `uiBlocked` guard in main.js/player.js).
 * ------------------------------------------------------------------ */

const ICONS = {
  move: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13.5" cy="4" r="1.75"/><path d="m11 8.2 3.3 2.1-2.1 4.1 3.2 5.1M11 8.2 7.6 11m3.4 3.4-3.4 6.1m6.6-6.1 3.4 1.6"/></svg>',
  bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="17" r="3.2"/><circle cx="18" cy="17" r="3.2"/><path d="M6 17 10 8.5h4L18 17m-7-8.5 2 8.5m-5-5.3h7"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.4v2.2m0 14.8v2.2M2.4 12h2.2m14.8 0h2.2M5.2 5.2l1.6 1.6m10.4 10.4 1.6 1.6m0-13.6-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>',
  wing: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 14.5c4.4.4 7.4-1.7 10.2-7.3 2.7 5.6 5.6 7.7 10 7.3-3 1.5-5.2 1.7-7.2 4.3-1-2.4-2-3.3-3-3.3s-2 .9-3 3.3c-2-2.6-4.1-2.8-7-4.3Z"/></svg>',
  compass: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/><path d="m15.1 8.9-1.8 4.4-4.4 1.8 1.8-4.4 4.4-1.8Z"/></svg>',
};

const SAKURA = `
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <g fill="currentColor">
      <path d="M24 7.2c3.4 4.2 3.5 7.8.3 10.9-3.5-3.1-3.6-6.7-.3-10.9Z"/>
      <path d="M24 7.2c3.4 4.2 3.5 7.8.3 10.9-3.5-3.1-3.6-6.7-.3-10.9Z" transform="rotate(72 24 24)"/>
      <path d="M24 7.2c3.4 4.2 3.5 7.8.3 10.9-3.5-3.1-3.6-6.7-.3-10.9Z" transform="rotate(144 24 24)"/>
      <path d="M24 7.2c3.4 4.2 3.5 7.8.3 10.9-3.5-3.1-3.6-6.7-.3-10.9Z" transform="rotate(216 24 24)"/>
      <path d="M24 7.2c3.4 4.2 3.5 7.8.3 10.9-3.5-3.1-3.6-6.7-.3-10.9Z" transform="rotate(288 24 24)"/>
    </g>
    <circle cx="24" cy="24" r="2.7" fill="#fbf5ea"/>
    <circle cx="24" cy="24" r="1.2" fill="currentColor"/>
  </svg>`;

/* The guide is data-driven so a row cannot silently lose a key.  `col` is
 * only a layout hint: the DOM keeps the sections in 1..5 order. */
const SECTIONS = [
  {
    id: 'movement', num: '01', icon: 'move', title: 'Movement', area: 'movement',
    rows: [
      { keys: ['W', 'A', 'S', 'D'], desc: 'Move the character' },
      { keys: ['SHIFT'], desc: 'Run' },
      { keys: ['MOUSE'], desc: 'Look around / rotate camera' },
      { keys: ['E'], desc: 'Interact with nearby objects' },
    ],
  },
  {
    id: 'world', num: '02', icon: 'bike', title: 'Vehicles &amp; World', area: 'vehicles',
    rows: [
      { keys: ['V'], desc: 'Toggle / use the E-bike' },
      { keys: ['P'], desc: 'Enter or exit Planet View' },
      { keys: ['B'], desc: 'Switch first / third-person camera' },
    ],
  },
  {
    id: 'environment', num: '03', icon: 'sun', title: 'Environment', area: 'environment',
    rows: [
      { keys: ['M'], desc: 'Toggle background music' },
      { keys: ['N'], desc: 'Switch between Day and Night' },
      { keys: ['F'], desc: 'Change graphics quality' },
      { keys: ['C'], desc: 'Show coordinates &amp; performance info' },
      { keys: ['R'], desc: 'Reset / return to opening view' },
    ],
  },
  {
    id: 'flying', num: '04', icon: 'wing', title: 'Flying', area: 'flying', accent: true,
    rows: [
      { keys: ['L'], desc: 'Toggle Flying mode / land' },
      { keys: ['SPACE'], desc: 'Move upward while flying' },
      { keys: ['Q'], desc: 'Move downward while flying' },
    ],
    note: 'Press <b>L</b> to start flying. Use <b>SPACE</b> to ascend and <b>Q</b> to descend. Press <b>L</b> again to land.',
    tip: 'While flying, <b>W / S</b> move where you look, <b>Shift</b> boosts, and <b>A / D</b> strafe (or steer in third person).',
  },
  {
    id: 'general', num: '05', icon: 'compass', title: 'General', area: 'general',
    rows: [
      { keys: ['H'], desc: 'Open or close this help screen' },
      { keys: ['ESC'], desc: 'Release mouse pointer / exit pointer lock' },
    ],
  },
];

const keyCaps = (keys) => keys
  .map((key) => {
    const cls = key.length > 1 ? ' help-key--wide' : '';
    const accent = key === 'SPACE' || key === 'Q' || key === 'L' ? ' help-key--accent' : '';
    return `<kbd class="help-key${cls}${accent}">${key}</kbd>`;
  })
  .join('');

const renderCard = (section) => `
  <section class="help-card${section.accent ? ' help-card--flying' : ''}"
    style="grid-area: ${section.area}" aria-labelledby="help-${section.id}">
    <h3 class="help-card-title" id="help-${section.id}">
      <span class="help-num">${section.num}</span>
      <span class="help-card-icon">${ICONS[section.icon] || ''}</span>
      <span>${section.title}</span>
    </h3>
    <div class="help-rows">
      ${section.rows.map((row) => `
        <div class="help-row">
          <span class="help-keys">${keyCaps(row.keys)}</span>
          <span class="help-desc">${row.desc}</span>
        </div>`).join('')}
    </div>
    ${section.note ? `<p class="help-note">${section.note}</p>` : ''}
    ${section.tip ? `<p class="help-tip">${section.tip}</p>` : ''}
  </section>`;

export function createHelp({ parent = document.body, onOpen = null, onClose = null } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'help-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.setAttribute('aria-labelledby', 'help-title');
  overlay.setAttribute('aria-describedby', 'help-subtitle');
  overlay.innerHTML = `
    <section class="help-dialog" tabindex="-1">
      <div class="help-petal" aria-hidden="true"></div>
      <header class="help-head">
        <div class="help-crest" aria-hidden="true">${SAKURA}</div>
        <div class="help-heading">
          <span class="help-kicker">桜踏切 &middot; SAKURA CROSSING</span>
          <h2 id="help-title">Game Controls &amp; Help</h2>
          <p id="help-subtitle">Your guide to exploring the world.</p>
        </div>
        <div class="help-head-side">
          <span class="help-kanji" aria-hidden="true">操作案内</span>
          <button class="help-close" type="button" aria-label="Close help">
            <span>Close</span><kbd>Esc</kbd>
          </button>
        </div>
      </header>
      <div class="help-body">
        <div class="help-grid">
          ${SECTIONS.map(renderCard).join('')}
        </div>
      </div>
      <footer class="help-foot">
        <span class="help-foot-close">Press <kbd>H</kbd> to close this guide.</span>
        <span class="help-foot-love">Enjoy exploring Sakura Crossing <span aria-hidden="true">🌸</span></span>
      </footer>
    </section>`;
  parent.appendChild(overlay);

  // Keep the closed guide out of the tab order without removing it from the
  // DOM: `visibility: hidden` covers older browsers, `inert` covers focus.
  overlay.inert = true;

  const dialog = overlay.querySelector('.help-dialog');
  const closeButton = overlay.querySelector('.help-close');
  let open = false;
  let lastFocus = null;
  let destroyed = false;

  const focusables = () => [...overlay.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null);

  function openHelp() {
    if (open || destroyed) return;
    open = true;
    lastFocus = document.activeElement;
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
    overlay.inert = false;
    onOpen?.();
    // Focus the close control rather than the panel: a keyboard user lands on
    // the obvious action, and Escape/H/Tab all work from there.  Focus once
    // synchronously and once after layout, because a visibility transition can
    // leave the button unfocusable in the frame that opened the guide.
    closeButton.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (open && !overlay.contains(document.activeElement)) {
        closeButton.focus({ preventScroll: true });
      }
    });
  }

  function closeHelp(reason = 'button') {
    if (!open) return;
    open = false;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    // Wait for the fade before making the content inert again: blurring focus
    // immediately would kill the close transition's focus ring mid-fade.
    setTimeout(() => { if (!open) overlay.inert = true; }, 260);
    onClose?.(reason);
    const focusInGuide = overlay.contains(document.activeElement);
    if (reason !== 'escape' && lastFocus?.isConnected && lastFocus !== document.body) {
      try { lastFocus.focus({ preventScroll: true }); } catch { /* focus is best-effort */ }
    } else if (focusInGuide) {
      // Play can resume without pointer lock, and leaving focus on a button in
      // a now-inert overlay makes the next Space press land somewhere invisible.
      document.activeElement?.blur?.();
    }
    lastFocus = null;
  }

  function toggleHelp() {
    if (open) closeHelp('toggle');
    else openHelp();
  }

  function isTypingTarget(target) {
    if (!(target instanceof Element)) return false;
    const field = target.closest('input, textarea, select, [contenteditable="true"]');
    if (!field) return false;
    // A volume range is not a text field; H should still open the guide.
    return !(field.matches?.('input[type="range"], input[type="button"], input[type="submit"], button'));
  }

  function onKeyDown(event) {
    if (destroyed || event.defaultPrevented) return;
    if (isTypingTarget(event.target)) return;

    if (event.code === 'KeyH') {
      // Held keys repeat; a guide that flickers open/closed is worse than none.
      if (event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleHelp();
      return;
    }

    if (!open) return;

    if (event.code === 'Escape') {
      // Do not preventDefault: the browser must still release pointer lock and
      // leave fullscreen exactly as it does when the guide is closed.
      event.stopImmediatePropagation();
      closeHelp('escape');
      return;
    }

    if (event.key === 'Tab') {
      const list = focusables();
      if (!list.length) { event.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !overlay.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !overlay.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  closeButton.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeHelp('button');
  });
  overlay.addEventListener('click', (event) => {
    if (event.target !== overlay) return;
    // Close on click, not pointerdown: the click is the gesture the browser
    // remembers, so re-requesting pointer lock from `onClose` is still inside
    // it, and stopping propagation keeps the canvas from asking a second time.
    event.preventDefault();
    event.stopPropagation();
    closeHelp('backdrop');
  });
  dialog.addEventListener('pointerdown', (event) => event.stopPropagation());

  // Capture phase: this runs before the game's window-level handlers, so H can
  // be claimed before anything else sees it.  `stopImmediatePropagation` on H
  // and Escape is the belt to the `uiBlocked` braces in the game modules.
  window.addEventListener('keydown', onKeyDown, true);

  return {
    overlay,
    dialog,
    open: openHelp,
    close: closeHelp,
    toggle: toggleHelp,
    isOpen: () => open,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      open = false;
      window.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
    },
  };
}
