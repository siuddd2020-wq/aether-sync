/**
 * Zero-Asset Procedural Web Audio API Sound Effects for Aether Sync (裂界共鳴)
 * - No external .mp3/.wav files required
 * - Lazy-initializes AudioContext on first user gesture and safely handles autoplay blocks
 * - Smooth gain envelopes (zero clicks/pops) and modest master volume (~0.28)
 * - Mute state persisted in localStorage under `aether_sync_sfx_muted`
 */

const MUTE_STORAGE_KEY = 'aether_sync_sfx_muted';

export class ArenaSfx {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.muted = this._loadMuted();
    this._gestureBound = false;
    this._bindUnlockGesture();
  }

  _loadMuted() {
    try {
      return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  _saveMuted(val) {
    try {
      localStorage.setItem(MUTE_STORAGE_KEY, val ? '1' : '0');
    } catch { /* ignore */ }
  }

  isMuted() {
    return this.muted;
  }

  setMuted(val) {
    this.muted = Boolean(val);
    this._saveMuted(this.muted);
    if (!this.muted) {
      this._ensureContext();
      this.confirmClick();
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  _bindUnlockGesture() {
    if (this._gestureBound || typeof window === 'undefined') return;
    this._gestureBound = true;
    const unlock = () => {
      try {
        if (!this.muted) {
          this._ensureContext();
        } else if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
      } catch { /* ignore */ }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('click', unlock, { passive: true });
  }

  _ensureContext() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(0.28, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
        this.noiseBuffer = this._createNoiseBuffer(this.ctx);
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  _createNoiseBuffer(ctx) {
    const sampleRate = ctx.sampleRate || 44100;
    const len = Math.floor(sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _ready() {
    if (this.muted) return null;
    const ctx = this._ensureContext();
    if (!ctx || !this.masterGain) return null;
    return ctx;
  }

  _playTone(ctx, {
    type = 'sine',
    freqStart = 440,
    freqEnd = null,
    startOffset = 0,
    duration = 0.12,
    attack = 0.008,
    gainPeak = 0.35
  }) {
    const t0 = ctx.currentTime + startOffset;
    const t1 = t0 + Math.max(0.02, duration);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), t0);
    if (freqEnd != null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t1);
    }

    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.001, gainPeak), t0 + Math.min(attack, duration * 0.4));
    g.gain.exponentialRampToValueAtTime(0.0001, t1);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t1 + 0.01);
  }

  _playNoise(ctx, {
    filterType = 'bandpass',
    freqStart = 1200,
    freqEnd = null,
    q = 1.4,
    startOffset = 0,
    duration = 0.08,
    attack = 0.005,
    gainPeak = 0.35
  }) {
    if (!this.noiseBuffer) return;
    const t0 = ctx.currentTime + startOffset;
    const t1 = t0 + Math.max(0.02, duration);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, t0);
    filter.frequency.setValueAtTime(Math.max(60, freqStart), t0);
    if (freqEnd != null) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), t1);
    }

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.001, gainPeak), t0 + Math.min(attack, duration * 0.35));
    g.gain.exponentialRampToValueAtTime(0.0001, t1);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(t0);
    src.stop(t1 + 0.01);
  }

  /** Tiny confirmation tick when unmuting */
  confirmClick() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playTone(ctx, { type: 'sine', freqStart: 780, freqEnd: 1040, duration: 0.05, attack: 0.004, gainPeak: 0.22 });
    } catch { /* ignore */ }
  }

  /** Crisp card-snap filtered noise burst + soft low thud */
  playCard() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playNoise(ctx, {
        filterType: 'bandpass',
        freqStart: 2200,
        freqEnd: 950,
        q: 1.8,
        duration: 0.055,
        attack: 0.003,
        gainPeak: 0.42
      });
      this._playTone(ctx, {
        type: 'sine',
        freqStart: 160,
        freqEnd: 62,
        startOffset: 0.01,
        duration: 0.095,
        attack: 0.005,
        gainPeak: 0.38
      });
    } catch { /* ignore */ }
  }

  /** Muted low-pass swoosh + subtle soft chime (ambush / backrow trap set) */
  setCard() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playNoise(ctx, {
        filterType: 'lowpass',
        freqStart: 900,
        freqEnd: 320,
        q: 1.0,
        duration: 0.11,
        attack: 0.012,
        gainPeak: 0.32
      });
      this._playTone(ctx, {
        type: 'triangle',
        freqStart: 480,
        freqEnd: 640,
        startOffset: 0.025,
        duration: 0.13,
        attack: 0.01,
        gainPeak: 0.18
      });
    } catch { /* ignore */ }
  }

  /** Fast high-pass noise whoosh + sharp downward pitch sweep + impact hit */
  attackSlash() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playNoise(ctx, {
        filterType: 'highpass',
        freqStart: 1800,
        freqEnd: 3600,
        q: 1.2,
        duration: 0.09,
        attack: 0.004,
        gainPeak: 0.36
      });
      this._playTone(ctx, {
        type: 'sawtooth',
        freqStart: 760,
        freqEnd: 135,
        startOffset: 0.01,
        duration: 0.12,
        attack: 0.005,
        gainPeak: 0.24
      });
      this._playTone(ctx, {
        type: 'sine',
        freqStart: 140,
        freqEnd: 48,
        startOffset: 0.075,
        duration: 0.13,
        attack: 0.004,
        gainPeak: 0.48
      });
    } catch { /* ignore */ }
  }

  /** Crisp ascending two-tone crystalline alert chime (Guard / Trap / Trigger cut-in) */
  trapGuard() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playTone(ctx, { type: 'sine', freqStart: 880, freqEnd: 900, startOffset: 0, duration: 0.13, attack: 0.006, gainPeak: 0.3 });
      this._playTone(ctx, { type: 'triangle', freqStart: 1760, freqEnd: 1780, startOffset: 0, duration: 0.11, attack: 0.006, gainPeak: 0.12 });
      this._playTone(ctx, { type: 'sine', freqStart: 1320, freqEnd: 1340, startOffset: 0.095, duration: 0.22, attack: 0.006, gainPeak: 0.34 });
      this._playTone(ctx, { type: 'triangle', freqStart: 2640, freqEnd: 2600, startOffset: 0.095, duration: 0.18, attack: 0.006, gainPeak: 0.12 });
    } catch { /* ignore */ }
  }

  /** Layered crystal-shatter high pings + short noise crack + sub-bass drop */
  shieldBreak() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playNoise(ctx, {
        filterType: 'highpass',
        freqStart: 2600,
        freqEnd: 1100,
        q: 1.5,
        duration: 0.14,
        attack: 0.003,
        gainPeak: 0.48
      });
      this._playTone(ctx, { type: 'sine', freqStart: 115, freqEnd: 38, startOffset: 0, duration: 0.28, attack: 0.005, gainPeak: 0.52 });
      const pings = [1980, 2640, 3320, 2240];
      pings.forEach((f, idx) => {
        this._playTone(ctx, {
          type: 'triangle',
          freqStart: f,
          freqEnd: f * 0.92,
          startOffset: 0.015 + idx * 0.032,
          duration: 0.18,
          attack: 0.004,
          gainPeak: 0.17
        });
      });
    } catch { /* ignore */ }
  }

  /** Subtle warm turn-start chime */
  turnChange() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      this._playTone(ctx, { type: 'sine', freqStart: 440, startOffset: 0, duration: 0.12, attack: 0.008, gainPeak: 0.2 });
      this._playTone(ctx, { type: 'sine', freqStart: 587.33, startOffset: 0.085, duration: 0.18, attack: 0.008, gainPeak: 0.22 });
    } catch { /* ignore */ }
  }

  /** Brief uplifting major triad arpeggio */
  victory() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((f, idx) => {
        this._playTone(ctx, {
          type: 'triangle',
          freqStart: f,
          startOffset: idx * 0.09,
          duration: idx === 3 ? 0.42 : 0.18,
          attack: 0.008,
          gainPeak: 0.28
        });
      });
    } catch { /* ignore */ }
  }

  /** Muted descending minor chord */
  defeat() {
    try {
      const ctx = this._ready();
      if (!ctx) return;
      const notes = [440, 349.23, 293.66, 220];
      notes.forEach((f, idx) => {
        this._playTone(ctx, {
          type: 'sine',
          freqStart: f,
          startOffset: idx * 0.11,
          duration: idx === 3 ? 0.42 : 0.2,
          attack: 0.01,
          gainPeak: 0.24
        });
      });
    } catch { /* ignore */ }
  }
}
