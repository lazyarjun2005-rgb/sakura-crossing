const MODES = new Set(['auto', 'desktop', 'touch']);

/**
 * Owns device capability detection and the optional virtual movement stick.
 * It does not move the player; Player consumes the two normalized axes.
 */
export class InputManager {
  constructor({ parent = document.body } = {}) {
    this.controlMode = 'auto';
    this.lastInput = 'unknown';
    this.touchCapable = false;
    this.keyboardCapable = false;
    this.mouseCapable = false;
    this.coarsePointer = false;
    this.finePointer = false;
    this.playing = false;
    this.move = { forward: 0, side: 0 };
    this.run = false;
    this.flyUp = false;      // touch: hold to climb while flying
    this.flyDown = false;    // touch: hold to descend while flying
    this.onLook = null;
    this.onZoom = null;
    this.onCapabilitiesChange = null;
    this._pointerId = null;
    this._baseRect = null;
    this._origin = { x: 0, y: 0 };
    this._cameraPointers = new Map();
    this._pinchDistance = 0;
    this._media = window.matchMedia?.('(pointer: coarse)') || null;
    this._fineMedia = window.matchMedia?.('(pointer: fine)') || null;

    this.root = document.createElement('div');
    this.root.className = 'virtual-joystick is-hidden';
    this.root.setAttribute('aria-label', 'Movement joystick');
    this.root.setAttribute('role', 'application');
    this.base = document.createElement('div');
    this.base.className = 'virtual-joystick__base';
    this.thumb = document.createElement('div');
    this.thumb.className = 'virtual-joystick__thumb';
    this.base.append(this.thumb);
    this.root.append(this.base);
    parent.append(this.root);

    this.lookSurface = document.createElement('div');
    this.lookSurface.className = 'mobile-look-surface is-hidden';
    this.lookSurface.setAttribute('aria-label', 'Camera look area');
    parent.append(this.lookSurface);

    this._onPointerDown = (event) => {
      if (!this._touchControls() || this._pointerId !== null) return;
      this.lastInput = event.pointerType || 'touch';
      this._baseRect = this.base.getBoundingClientRect();
      this._pointerId = event.pointerId;
      this.root.setPointerCapture?.(event.pointerId);
      this._origin.x = event.clientX;
      this._origin.y = event.clientY;
      event.preventDefault();
      this._updatePointer(event);
    };
    this._onPointerMove = (event) => {
      if (event.pointerId !== this._pointerId) return;
      event.preventDefault();
      this._updatePointer(event);
    };
    this._onPointerEnd = (event) => {
      if (this._pointerId !== event.pointerId) return;
      event.preventDefault();
      this._releasePointer();
    };

    this.root.addEventListener('pointerdown', this._onPointerDown, { passive: false });
    this.root.addEventListener('pointermove', this._onPointerMove, { passive: false });
    this.root.addEventListener('pointerup', this._onPointerEnd, { passive: false });
    this.root.addEventListener('pointercancel', this._onPointerEnd, { passive: false });
    this.root.addEventListener('lostpointercapture', this._releasePointer);

    this._onLookDown = (event) => {
      if (!this._touchControls() || this._cameraPointers.has(event.pointerId)) return;
      this.lastInput = event.pointerType || 'touch';
      this._cameraPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.lookSurface.setPointerCapture?.(event.pointerId);
      this._updatePinchDistance();
      event.preventDefault();
    };
    this._onLookMove = (event) => {
      const previous = this._cameraPointers.get(event.pointerId);
      if (!previous) return;
      const current = { x: event.clientX, y: event.clientY };
      this._cameraPointers.set(event.pointerId, current);
      if (this._cameraPointers.size >= 2) {
        const nextDistance = this._pinchDistanceBetweenPointers();
        if (this._pinchDistance > 0) this.onZoom?.(this._pinchDistance - nextDistance);
        this._pinchDistance = nextDistance;
      } else {
        this.onLook?.(event.clientX - previous.x, event.clientY - previous.y);
      }
      event.preventDefault();
    };
    this._onLookEnd = (event) => {
      if (!this._cameraPointers.delete(event.pointerId)) return;
      this._updatePinchDistance();
      event.preventDefault();
    };
    this.lookSurface.addEventListener('pointerdown', this._onLookDown, { passive: false });
    this.lookSurface.addEventListener('pointermove', this._onLookMove, { passive: false });
    this.lookSurface.addEventListener('pointerup', this._onLookEnd, { passive: false });
    this.lookSurface.addEventListener('pointercancel', this._onLookEnd, { passive: false });
    this.lookSurface.addEventListener('lostpointercapture', this._onLookEnd, { passive: false });
    window.addEventListener('resize', () => this.refreshCapabilities());
    window.addEventListener('orientationchange', () => this.refreshCapabilities());
    this._media?.addEventListener?.('change', () => this.refreshCapabilities());
    this._fineMedia?.addEventListener?.('change', () => this.refreshCapabilities());
    window.addEventListener('pointerdown', (event) => {
      this.lastInput = event.pointerType || this.lastInput;
      this._updateVisibility();
    }, { passive: true });
    window.addEventListener('keydown', () => {
      this.lastInput = 'keyboard';
    }, { passive: true });
    window.addEventListener('blur', () => this.cancelAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.cancelAll();
    });
    this.refreshCapabilities();
  }

  refreshCapabilities() {
    this.touchCapable = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
    this.keyboardCapable = 'KeyboardEvent' in window;
    this.coarsePointer = !!this._media?.matches;
    this.finePointer = !!this._fineMedia?.matches;
    this.mouseCapable = this.finePointer;
    this._updateVisibility();
    this.onCapabilitiesChange?.(this.capabilities);
    return this.capabilities;
  }

  get capabilities() {
    return {
      touch: this.touchCapable,
      keyboard: this.keyboardCapable,
      mouse: this.mouseCapable,
      coarsePointer: this.coarsePointer,
      finePointer: this.finePointer,
      lastInput: this.lastInput,
    };
  }

  setControlMode(mode) {
    if (!MODES.has(mode)) throw new RangeError(`Unknown control mode: ${mode}`);
    this.controlMode = mode;
    this._updateVisibility();
    this.onCapabilitiesChange?.(this.capabilities);
  }

  get effectiveMode() {
    if (this.controlMode !== 'auto') return this.controlMode;
    return this.touchCapable ? 'touch' : 'desktop';
  }

  get usesTouchControls() {
    return this.effectiveMode === 'touch' && this.touchCapable;
  }

  get usesPointerLock() {
    return this.controlMode === 'desktop' || this.finePointer;
  }

  setPlaying(playing) {
    this.playing = playing;
    this._updateVisibility();
    if (!playing) this.cancelAll();
  }

  readMove(target = this.move) {
    target.forward = this.move.forward;
    target.side = this.move.side;
    return target;
  }

  _touchControls() {
    return this.playing && this.usesTouchControls;
  }

  _updateVisibility() {
    this.root.classList.toggle('is-hidden', !this.playing || !this.usesTouchControls);
    this.lookSurface.classList.toggle('is-hidden', !this.playing || !this.usesTouchControls);
  }

  _updatePointer(event) {
    if (!this._baseRect) return;
    const cx = this._origin.x;
    const cy = this._origin.y;
    const max = Math.min(this._baseRect.width, this._baseRect.height) * 0.39;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    const distance = Math.hypot(dx, dy);
    const scale = distance > max ? max / distance : 1;
    let side = (dx * scale) / max;
    let forward = (-dy * scale) / max;
    const magnitude = Math.hypot(side, forward);
    const deadzone = 0.12;
    if (magnitude < deadzone) {
      side = 0;
      forward = 0;
    } else {
      const remapped = Math.min(1, (magnitude - deadzone) / (1 - deadzone)) / magnitude;
      side *= remapped;
      forward *= remapped;
    }
    this.move.side = side;
    this.move.forward = forward;
    const baseCx = this._baseRect.width * 0.5;
    const baseCy = this._baseRect.height * 0.5;
    const visualX = this._origin.x - (this._baseRect.left + baseCx) + dx * scale;
    const visualY = this._origin.y - (this._baseRect.top + baseCy) + dy * scale;
    this.thumb.style.transform = `translate3d(${visualX}px, ${visualY}px, 0)`;
  }

  _pinchDistanceBetweenPointers() {
    const values = [...this._cameraPointers.values()];
    if (values.length < 2) return 0;
    return Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y);
  }

  _updatePinchDistance() {
    this._pinchDistance = this._pinchDistanceBetweenPointers();
  }

  setRun(active) {
    this.run = !!active;
  }

  cancelAll() {
    this._releasePointer();
    this._cameraPointers.clear();
    this._pinchDistance = 0;
    this.run = false;
    this.flyUp = false;
    this.flyDown = false;
  }

  _releasePointer = () => {
    this._pointerId = null;
    this._baseRect = null;
    this._origin.x = 0;
    this._origin.y = 0;
    this.move.forward = 0;
    this.move.side = 0;
    this.thumb.style.transform = 'translate3d(0, 0, 0)';
  };
}
