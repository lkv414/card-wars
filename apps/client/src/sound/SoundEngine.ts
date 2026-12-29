/**
 * Web Audio API Procedural Sound Engine for Card Wars v4
 *
 * Synthesizes punchy, tactile, Adventure Time-inspired sound effects and
 * adaptive procedural background music with zero external audio downloads:
 * - Split audio buses (SFX / UI + Music with ducking) behind a master compressor
 * - Web Audio lookahead music scheduler with 4 theme profiles & 4 mood layers
 * - Stereo panning tied to 3D table positions
 * - Combo pitch escalation for consecutive combat hits
 * - Optional mobile haptics (`navigator.vibrate`)
 */

export type SoundProfile = 'tabletop' | 'hologram' | 'candy' | 'lich';
export type MusicMood = 'menu' | 'calm' | 'combat' | 'tense';

export interface SoundSettings {
  muted: boolean;
  volume: number; // 0.0 to 1.0 (SFX & UI bus)
  musicVolume: number; // 0.0 to 1.0 (Music bus)
  shakeEnabled: boolean;
  musicEnabled: boolean;
  hapticsEnabled: boolean;
}

const SETTINGS_KEY = 'card-wars-audio-settings-v1';

const DEFAULT_SETTINGS: SoundSettings = {
  muted: false,
  volume: 0.7,
  musicVolume: 0.55,
  shakeEnabled: true,
  musicEnabled: false,
  hapticsEnabled: true,
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampPan(pan?: number): number {
  if (typeof pan !== 'number' || !Number.isFinite(pan)) return 0;
  return Math.max(-0.85, Math.min(0.85, pan));
}

function loadSettings(): SoundSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SoundSettings>;
      return {
        muted: Boolean(parsed.muted),
        volume: typeof parsed.volume === 'number' ? clamp01(parsed.volume) : DEFAULT_SETTINGS.volume,
        musicVolume:
          typeof parsed.musicVolume === 'number'
            ? clamp01(parsed.musicVolume)
            : DEFAULT_SETTINGS.musicVolume,
        shakeEnabled: parsed.shakeEnabled !== false,
        musicEnabled: Boolean(parsed.musicEnabled),
        hapticsEnabled: parsed.hapticsEnabled !== false,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: SoundSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

interface ProfileMusicSpec {
  chordsA: number[][];
  chordsB: number[][];
  oscType: OscillatorType;
  bassType: OscillatorType;
  filterStart: number;
  filterEnd: number;
  baseStepSec: number;
  combatStepSec: number;
  tenseStepSec: number;
  noteDurFactor: number;
}

const PROFILE_MUSIC: Record<SoundProfile, ProfileMusicSpec> = {
  tabletop: {
    // Warm ukulele/marimba in C major (A: C-Am-F-G, B: Dm-G-C-Am)
    chordsA: [
      [261.63, 329.63, 392.0, 523.25],
      [220.0, 261.63, 329.63, 440.0],
      [174.61, 220.0, 261.63, 349.23],
      [196.0, 246.94, 293.66, 392.0],
    ],
    chordsB: [
      [146.83, 220.0, 261.63, 349.23],
      [196.0, 246.94, 293.66, 392.0],
      [261.63, 329.63, 392.0, 523.25],
      [220.0, 261.63, 329.63, 440.0],
    ],
    oscType: 'triangle',
    bassType: 'triangle',
    filterStart: 1350,
    filterEnd: 320,
    baseStepSec: 0.27,
    combatStepSec: 0.19,
    tenseStepSec: 0.175,
    noteDurFactor: 1.55,
  },
  hologram: {
    // Bright synthwave arpeggio (Dm-Bb-C-Am)
    chordsA: [
      [293.66, 349.23, 440.0, 587.33],
      [233.08, 293.66, 349.23, 466.16],
      [261.63, 329.63, 392.0, 523.25],
      [220.0, 261.63, 329.63, 440.0],
    ],
    chordsB: [
      [293.66, 440.0, 523.25, 659.25],
      [233.08, 349.23, 466.16, 587.33],
      [196.0, 293.66, 392.0, 493.88],
      [220.0, 329.63, 440.0, 523.25],
    ],
    oscType: 'sawtooth',
    bassType: 'sine',
    filterStart: 1900,
    filterEnd: 460,
    baseStepSec: 0.25,
    combatStepSec: 0.185,
    tenseStepSec: 0.17,
    noteDurFactor: 1.3,
  },
  candy: {
    // Light celesta/bell triad (F-Dm-Bb-C)
    chordsA: [
      [349.23, 440.0, 523.25, 698.46],
      [293.66, 349.23, 440.0, 587.33],
      [233.08, 293.66, 349.23, 466.16],
      [261.63, 329.63, 392.0, 523.25],
    ],
    chordsB: [
      [349.23, 523.25, 659.25, 880.0],
      [233.08, 349.23, 440.0, 587.33],
      [261.63, 392.0, 493.88, 659.25],
      [349.23, 440.0, 523.25, 698.46],
    ],
    oscType: 'sine',
    bassType: 'triangle',
    filterStart: 2600,
    filterEnd: 900,
    baseStepSec: 0.26,
    combatStepSec: 0.19,
    tenseStepSec: 0.175,
    noteDurFactor: 1.8,
  },
  lich: {
    // Dark obsidian drone + sparse emerald chimes (Em-C-Am-B)
    chordsA: [
      [164.81, 196.0, 246.94, 329.63],
      [130.81, 196.0, 246.94, 329.63],
      [110.0, 164.81, 220.0, 261.63],
      [123.47, 185.0, 246.94, 311.13],
    ],
    chordsB: [
      [164.81, 246.94, 293.66, 392.0],
      [130.81, 196.0, 261.63, 329.63],
      [110.0, 196.0, 246.94, 329.63],
      [123.47, 185.0, 246.94, 369.99],
    ],
    oscType: 'triangle',
    bassType: 'sine',
    filterStart: 780,
    filterEnd: 210,
    baseStepSec: 0.36,
    combatStepSec: 0.24,
    tenseStepSec: 0.2,
    noteDurFactor: 2.1,
  },
};

class SoundEngine {
  private ctx: AudioContext | null = null;
  private sfxGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private musicGain: GainNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private musicTimer: number | null = null;
  private nextNoteTime = 0;
  private musicStep = 0;
  private musicChord = 0;
  private musicSection: 0 | 1 = 0;
  private musicPausedForVisibility = false;
  private settings: SoundSettings = loadSettings();
  private lastFinishSoundAt = 0;
  private lastHitAtMs = 0;
  private hitCombo = 0;
  private profile: SoundProfile = 'tabletop';
  private musicMood: MusicMood = 'menu';

  constructor() {
    if (typeof window !== 'undefined') {
      const unlockEvents = ['click', 'pointerup', 'touchend', 'keydown'] as const;
      const cleanup = () => {
        for (const ev of unlockEvents) {
          window.removeEventListener(ev, unlock, true);
        }
      };
      const unlock = () => {
        if (!this.hasUserActivation()) return;
        const ctx = this.ensureContext();
        if (!ctx) return;
        if (ctx.state === 'running') {
          if (this.settings.musicEnabled) {
            this.startMusic();
          }
          cleanup();
        } else {
          ctx
            .resume()
            .then(() => {
              if (this.settings.musicEnabled) {
                this.startMusic();
              }
              cleanup();
            })
            .catch(() => {});
        }
      };
      for (const ev of unlockEvents) {
        window.addEventListener(ev, unlock, { capture: true, passive: true });
      }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.musicPausedForVisibility = true;
          return;
        }
        this.musicPausedForVisibility = false;
        if (this.ctx) {
          if (this.ctx.state !== 'running' && this.hasUserActivation()) {
            this.ctx.resume().catch(() => {});
          }
          this.nextNoteTime = this.ctx.currentTime + 0.08;
        }
      });
    }
  }

  private hasUserActivation(): boolean {
    if (typeof navigator === 'undefined') return true;
    const ua = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation;
    return ua ? Boolean(ua.isActive) : true;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      if (!this.hasUserActivation()) return null;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      // Master dynamics compressor to avoid clipping during chaotic turns
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.setValueAtTime(-12, this.ctx.currentTime);
      this.compressor.knee.setValueAtTime(30, this.ctx.currentTime);
      this.compressor.ratio.setValueAtTime(12, this.ctx.currentTime);
      this.compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
      this.compressor.release.setValueAtTime(0.25, this.ctx.currentTime);
      this.compressor.connect(this.ctx.destination);

      // SFX / UI bus
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.setValueAtTime(
        this.settings.muted ? 0 : this.settings.volume,
        this.ctx.currentTime,
      );
      this.sfxGain.connect(this.compressor);

      // Music bus with dedicated ducking stage
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.setValueAtTime(
        this.settings.muted ? 0 : this.settings.musicVolume * 0.24,
        this.ctx.currentTime,
      );
      this.musicGain.connect(this.compressor);

      this.musicDuckGain = this.ctx.createGain();
      this.musicDuckGain.gain.setValueAtTime(1, this.ctx.currentTime);
      this.musicDuckGain.connect(this.musicGain);
    }

    if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
      if (this.hasUserActivation()) {
        this.ctx.resume().catch(() => {
          // resume on next user gesture
        });
      }
    }

    return this.ctx;
  }

  private connectToSfx(ctx: AudioContext, node: AudioNode, pan?: number): void {
    if (!this.sfxGain) return;
    const clamped = clampPan(pan);
    if (Math.abs(clamped) > 0.01 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamped, ctx.currentTime);
      node.connect(panner);
      panner.connect(this.sfxGain);
      return;
    }
    node.connect(this.sfxGain);
  }

  private duckMusic(durationSec = 0.55, floor = 0.3): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicDuckGain || !this.settings.musicEnabled || this.settings.muted) return;
    const now = ctx.currentTime;
    const gain = this.musicDuckGain.gain;
    try {
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(floor, now, 0.025);
      gain.setTargetAtTime(1, now + durationSec * 0.35, 0.16);
    } catch {
      // ignore unsupported automation in stubs
    }
  }

  private vibrate(pattern: number | number[]): void {
    if (!this.settings.hapticsEnabled) return;
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try {
      navigator.vibrate(pattern);
    } catch {
      // ignore browsers blocking vibration without gesture
    }
  }

  public getSettings(): SoundSettings {
    return { ...this.settings };
  }

  public setMuted(muted: boolean): void {
    this.settings.muted = muted;
    saveSettings(this.settings);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.sfxGain) {
      this.sfxGain.gain.setTargetAtTime(muted ? 0 : this.settings.volume, now, 0.02);
    }
    if (this.musicGain) {
      this.musicGain.gain.setTargetAtTime(muted ? 0 : this.settings.musicVolume * 0.24, now, 0.03);
    }
  }

  public setVolume(volume: number): void {
    const clamped = clamp01(volume);
    this.settings.volume = clamped;
    saveSettings(this.settings);
    if (this.sfxGain && this.ctx && !this.settings.muted) {
      this.sfxGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.02);
    }
  }

  public setMusicVolume(volume: number): void {
    const clamped = clamp01(volume);
    this.settings.musicVolume = clamped;
    saveSettings(this.settings);
    if (this.musicGain && this.ctx && !this.settings.muted) {
      this.musicGain.gain.setTargetAtTime(clamped * 0.24, this.ctx.currentTime, 0.03);
    }
  }

  public getMusicVolume(): number {
    return this.settings.musicVolume;
  }

  public setShakeEnabled(enabled: boolean): void {
    this.settings.shakeEnabled = enabled;
    saveSettings(this.settings);
  }

  public isShakeEnabled(): boolean {
    return this.settings.shakeEnabled;
  }

  public setHapticsEnabled(enabled: boolean): void {
    this.settings.hapticsEnabled = enabled;
    saveSettings(this.settings);
  }

  public isHapticsEnabled(): boolean {
    return this.settings.hapticsEnabled;
  }

  public setProfile(profile: SoundProfile): void {
    this.profile = profile;
  }

  public getProfile(): SoundProfile {
    return this.profile;
  }

  public setMusicMood(mood: MusicMood): void {
    this.musicMood = mood;
  }

  public getMusicMood(): MusicMood {
    return this.musicMood;
  }

  public isMusicEnabled(): boolean {
    return this.settings.musicEnabled;
  }

  /**
   * Start procedural background music using a jitter-free Web Audio lookahead scheduler.
   */
  public startMusic(): void {
    if (this.musicTimer !== null) return;
    this.settings.musicEnabled = true;
    saveSettings(this.settings);
    const ctx = this.ensureContext();
    if (ctx) {
      this.nextNoteTime = ctx.currentTime + 0.05;
    }
    this.scheduleMusicAhead();
    if (typeof window !== 'undefined') {
      this.musicTimer = window.setInterval(() => this.scheduleMusicAhead(), 50);
    }
  }

  /**
   * Stop background music.
   */
  public stopMusic(): void {
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
    this.settings.musicEnabled = false;
    saveSettings(this.settings);
  }

  /**
   * Toggle background music on/off.
   */
  public toggleMusic(): boolean {
    if (this.musicTimer !== null || this.settings.musicEnabled) {
      this.stopMusic();
      return false;
    }
    this.startMusic();
    return true;
  }

  private getCurrentStepSec(spec: ProfileMusicSpec): number {
    if (this.musicMood === 'tense') return spec.tenseStepSec;
    if (this.musicMood === 'combat') return spec.combatStepSec;
    return spec.baseStepSec;
  }

  private scheduleMusicAhead(): void {
    if (this.musicPausedForVisibility) return;
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running' || this.settings.muted || !this.settings.musicEnabled) return;
    if (!this.musicDuckGain) return;

    const spec = PROFILE_MUSIC[this.profile];
    const lookaheadSec = 0.16;
    if (this.nextNoteTime < ctx.currentTime) {
      this.nextNoteTime = ctx.currentTime + 0.05;
    }

    let guard = 0;
    while (this.nextNoteTime < ctx.currentTime + lookaheadSec && guard < 8) {
      guard += 1;
      const stepSec = this.getCurrentStepSec(spec);
      this.scheduleSingleBeat(ctx, spec, this.nextNoteTime, stepSec);
      this.nextNoteTime += stepSec;
    }
  }

  private scheduleSingleBeat(
    ctx: AudioContext,
    spec: ProfileMusicSpec,
    t: number,
    stepSec: number,
  ): void {
    const prog = this.musicSection === 0 ? spec.chordsA : spec.chordsB;
    const chord = prog[this.musicChord % prog.length]!;
    const noteFreq = chord[this.musicStep % chord.length]!;
    const dur = stepSec * spec.noteDurFactor;

    this.playPluckNote(ctx, noteFreq, t, dur, spec.oscType, spec.filterStart, spec.filterEnd, 0.22);

    // Warm bass root on beat 0; extra tense heartbeat on beat 2 when low HP
    if (this.musicStep === 0 || (this.musicMood === 'tense' && this.musicStep === 2)) {
      const bassFreq = this.profile === 'lich' ? chord[0]! * 0.5 : chord[0]! * 0.5;
      const bassVol = this.musicMood === 'tense' ? 0.3 : 0.24;
      this.playPluckNote(
        ctx,
        bassFreq,
        t,
        stepSec * 2.4,
        spec.bassType,
        Math.min(720, spec.filterStart * 0.65),
        140,
        bassVol,
      );
    }

    // Subtle percussive shaker tick on offbeats during combat / tense moods
    if ((this.musicMood === 'combat' || this.musicMood === 'tense') && (this.musicStep === 1 || this.musicStep === 3)) {
      this.playMusicTick(ctx, t, this.musicMood === 'tense' ? 0.08 : 0.055);
    }

    // Occasional sparkle harmonic on candy / hologram beats
    if ((this.profile === 'candy' || this.profile === 'hologram') && this.musicStep === 2) {
      this.playPluckNote(ctx, noteFreq * 2, t, dur * 0.75, 'sine', 3200, 1200, 0.08);
    }

    this.musicStep = (this.musicStep + 1) % 4;
    if (this.musicStep === 0) {
      this.musicChord = (this.musicChord + 1) % prog.length;
      if (this.musicChord === 0) {
        this.musicSection = this.musicSection === 0 ? 1 : 0;
      }
    }
  }

  private playPluckNote(
    ctx: AudioContext,
    freq: number,
    startTime: number,
    duration: number,
    type: OscillatorType,
    filterStart: number,
    filterEnd: number,
    peakGain: number,
  ): void {
    if (!this.musicDuckGain) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterStart, startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, filterEnd), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicDuckGain);

    osc.start(startTime);
    osc.stop(startTime + duration);
  }

  private playMusicTick(ctx: AudioContext, startTime: number, peak: number): void {
    if (!this.musicDuckGain) return;
    const dur = 0.032;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.008);

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(this.profile === 'lich' ? 1800 : 3200, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peak, startTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicDuckGain);
    noise.start(startTime);
    noise.stop(startTime + dur);
  }

  /**
   * Random pitch variation (±60-70 cents) to prevent auditory fatigue on repeated actions.
   */
  public randomDetune(cents = 65): number {
    return (Math.random() * 2 - 1) * cents;
  }

  public applyPitchVariance(osc: OscillatorNode, startTime: number, cents = 65): void {
    try {
      if (osc && osc.detune) {
        osc.detune.setValueAtTime(this.randomDetune(cents), startTime);
      }
    } catch {
      // ignore in test or unsupported environments
    }
  }

  private createNoiseBuffer(
    ctx: AudioContext,
    durationSec: number,
    expDecayTimeConst?: number,
  ): AudioBuffer {
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const sample = Math.random() * 2 - 1;
      data[i] = expDecayTimeConst
        ? sample * Math.exp(-i / (ctx.sampleRate * expDecayTimeConst))
        : sample;
    }
    return noiseBuffer;
  }

  /**
   * Card Hover: Subtle, airy paper-brush whisper when hovering a card in hand.
   */
  public playCardHover(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.045;

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.015);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const baseFreq = this.profile === 'hologram' ? 3200 : this.profile === 'candy' ? 2800 : 2200;
    filter.frequency.setValueAtTime(baseFreq, t);
    filter.frequency.exponentialRampToValueAtTime(baseFreq * 1.45, t + dur);
    filter.Q.setValueAtTime(2.0, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.005, t);
    gain.gain.linearRampToValueAtTime(0.1, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(filter);
    filter.connect(gain);
    this.connectToSfx(ctx, gain);
    noise.start(t);
    noise.stop(t + dur);
  }

  /**
   * Card Select: Crisp tactile pop adapted to the active theme sound profile.
   */
  public playCardSelect(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.075;

    const osc = ctx.createOscillator();
    if (this.profile === 'hologram') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(540, t);
      osc.frequency.exponentialRampToValueAtTime(980, t + dur);
    } else if (this.profile === 'candy') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(620, t);
      osc.frequency.exponentialRampToValueAtTime(1046, t + dur);
    } else if (this.profile === 'lich') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.exponentialRampToValueAtTime(380, t + dur);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(360, t);
      osc.frequency.exponentialRampToValueAtTime(620, t + dur);
    }
    this.applyPitchVariance(osc, t, 50);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.26, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);
    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Card Discard: Soft downward paper whoosh + muffled wooden thud.
   */
  public playCardDiscard(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.14;

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.04);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1700, t);
    filter.frequency.exponentialRampToValueAtTime(420, t + dur);
    filter.Q.setValueAtTime(1.8, t);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.01, t);
    noiseGain.gain.linearRampToValueAtTime(0.28, t + 0.02);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(filter);
    filter.connect(noiseGain);
    this.connectToSfx(ctx, noiseGain, pan);
    noise.start(t);
    noise.stop(t + dur);

    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(140, t);
    thud.frequency.exponentialRampToValueAtTime(52, t + 0.09);
    this.applyPitchVariance(thud, t, 50);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.25, t);
    thudGain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);

    thud.connect(thudGain);
    this.connectToSfx(ctx, thudGain, pan);
    thud.start(t);
    thud.stop(t + 0.09);
  }

  /**
   * Turn Start: Bright chime for own turn, softer wood tap for opponent turn.
   */
  public playTurnStart(isMine = true): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes =
      this.profile === 'lich'
        ? isMine
          ? [220, 261.63, 329.63]
          : [196, 164.81]
        : this.profile === 'candy'
          ? isMine
            ? [523.25, 659.25, 783.99]
            : [392, 349.23]
          : isMine
            ? [392.0, 523.25, 659.25]
            : [329.63, 293.66];
    const peak = isMine ? 0.26 : 0.14;
    if (isMine) this.vibrate(14);

    notes.forEach((freq, idx) => {
      const start = t + idx * 0.065;
      const dur = isMine ? 0.24 : 0.14;
      const osc = ctx.createOscillator();
      osc.type = this.profile === 'candy' || this.profile === 'hologram' ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      this.applyPitchVariance(osc, start, 30);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc.connect(gain);
      this.connectToSfx(ctx, gain);
      osc.start(start);
      osc.stop(start + dur);
    });
  }

  /**
   * Card Draw / Deal: Soft filtered white noise sweep with crisp snap.
   */
  public playCardDraw(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.14;

    const whiteNoise = ctx.createBufferSource();
    whiteNoise.buffer = this.createNoiseBuffer(ctx, dur);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1200, t);
    filter.frequency.exponentialRampToValueAtTime(3200, t + dur);
    filter.Q.setValueAtTime(2.5, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.32, t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    whiteNoise.connect(filter);
    filter.connect(gain);
    this.connectToSfx(ctx, gain, pan);

    whiteNoise.start(t);
    whiteNoise.stop(t + dur);
  }

  /**
   * Card Play: Satisfying tactile slap onto the table.
   */
  public playCardPlay(pan?: number): void {
    this.vibrate(12);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = this.profile === 'hologram' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(this.profile === 'lich' ? 140 : 180, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.09);
    this.applyPitchVariance(osc, t, 65);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.62, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);

    osc.connect(oscGain);
    this.connectToSfx(ctx, oscGain, pan);
    osc.start(t);
    osc.stop(t + 0.09);

    const noiseDur = 0.07;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, noiseDur, 0.015);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(this.profile === 'hologram' ? 3200 : 2200, t);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.38, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + noiseDur);

    noise.connect(filter);
    filter.connect(noiseGain);
    this.connectToSfx(ctx, noiseGain, pan);

    noise.start(t);
    noise.stop(t + noiseDur);
  }

  /**
   * Floop: Whimsical Adventure Time style upward frequency bend ("bloop!").
   */
  public playFloop(pan?: number): void {
    this.vibrate([10, 20, 14]);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.22;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(260, t);
    osc.frequency.exponentialRampToValueAtTime(680, t + dur * 0.6);
    osc.frequency.exponentialRampToValueAtTime(520, t + dur);
    this.applyPitchVariance(osc, t, 60);

    const harm = ctx.createOscillator();
    harm.type = 'triangle';
    harm.frequency.setValueAtTime(520, t);
    harm.frequency.exponentialRampToValueAtTime(1360, t + dur * 0.6);
    harm.frequency.exponentialRampToValueAtTime(1040, t + dur);
    this.applyPitchVariance(harm, t, 60);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.42, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.18, t);
    harmGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    harm.connect(harmGain);
    harmGain.connect(gain);
    this.connectToSfx(ctx, gain, pan);

    osc.start(t);
    harm.start(t);
    osc.stop(t + dur);
    harm.stop(t + dur);
  }

  /**
   * Spell Cast: Rising shimmering magical sweep with airy sparkle overtones.
   */
  public playSpellCast(pan?: number): void {
    this.vibrate(14);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.34;

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.14);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520, t);
    bp.frequency.exponentialRampToValueAtTime(3400, t + dur * 0.8);
    bp.Q.setValueAtTime(3.0, t);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.005, t);
    nGain.gain.linearRampToValueAtTime(0.24, t + 0.08);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(bp);
    bp.connect(nGain);
    this.connectToSfx(ctx, nGain, pan);
    noise.start(t);
    noise.stop(t + dur);

    const chimeNotes = this.profile === 'lich' ? [329.63, 493.88, 659.25] : [587.33, 880, 1174.66];
    chimeNotes.forEach((f, i) => {
      const st = t + i * 0.05;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, st);
      osc.frequency.exponentialRampToValueAtTime(f * 1.12, st + 0.2);
      this.applyPitchVariance(osc, st, 35);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.18, st + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.22);

      osc.connect(g);
      this.connectToSfx(ctx, g, pan);
      osc.start(st);
      osc.stop(st + 0.22);
    });
  }

  /**
   * Creature Attack Hit: Punchy comic impact with combo pitch escalation.
   */
  public playAttackHit(amount = 1, pan?: number): void {
    this.vibrate(Math.min(38, 14 + amount * 4));
    const nowMs = Date.now();
    if (nowMs - this.lastHitAtMs <= 1100) {
      this.hitCombo = Math.min(6, this.hitCombo + 1);
    } else {
      this.hitCombo = 0;
    }
    this.lastHitAtMs = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const intensity = Math.min(1.65, 0.72 + amount * 0.14);
    const comboCents = this.hitCombo * 45;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    try {
      if (osc.detune) {
        osc.detune.setValueAtTime(this.randomDetune(45) + comboCents, t);
      }
    } catch {
      // ignore
    }

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1850, t);
    filter.frequency.exponentialRampToValueAtTime(200, t + 0.12);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5 * intensity, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);

    osc.connect(filter);
    filter.connect(gain);
    this.connectToSfx(ctx, gain, pan);
    osc.start(t);
    osc.stop(t + 0.15);

    const noiseDur = 0.08;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, noiseDur, 0.02);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.36 * intensity, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + noiseDur);

    noise.connect(noiseGain);
    this.connectToSfx(ctx, noiseGain, pan);
    noise.start(t);
    noise.stop(t + noiseDur);
  }

  /**
   * Creature Destroyed: Crisp crunch crackle + descending collapse thud.
   */
  public playCreatureDestroyed(pan?: number): void {
    this.vibrate(24);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const noiseDur = 0.24;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, noiseDur, 0.065);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1350, t);
    filter.frequency.exponentialRampToValueAtTime(260, t + noiseDur);
    filter.Q.setValueAtTime(1.4, t);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.36, t);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + noiseDur);

    noise.connect(filter);
    filter.connect(nGain);
    this.connectToSfx(ctx, nGain, pan);
    noise.start(t);
    noise.stop(t + noiseDur);

    const drop = ctx.createOscillator();
    drop.type = 'triangle';
    drop.frequency.setValueAtTime(190, t);
    drop.frequency.exponentialRampToValueAtTime(48, t + 0.22);
    this.applyPitchVariance(drop, t, 50);

    const dGain = ctx.createGain();
    dGain.gain.setValueAtTime(0.38, t);
    dGain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);

    drop.connect(dGain);
    this.connectToSfx(ctx, dGain, pan);
    drop.start(t);
    drop.stop(t + 0.22);
  }

  /**
   * Hero Damage: Heavy bass impact with deep rumble and music ducking.
   */
  public playHeroDamage(amount = 1, pan?: number): void {
    this.vibrate([25, 25, 45]);
    this.duckMusic(0.55, 0.28);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.45;
    const punch = Math.min(1, 0.7 + Math.max(0, amount - 1) * 0.1);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + dur);
    this.applyPitchVariance(osc, t, 50);

    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(70, t);
    sub.frequency.exponentialRampToValueAtTime(20, t + dur);
    this.applyPitchVariance(sub, t, 50);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.75 * punch, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    sub.connect(gain);
    this.connectToSfx(ctx, gain, pan);

    osc.start(t);
    sub.start(t);
    osc.stop(t + dur);
    sub.stop(t + dur);
  }

  /**
   * Shield: Crisp crystalline/metallic ring for shield gain or absorption.
   */
  public playShield(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const freqs = [880, 1318.5, 1760];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.985, t + 0.28);
      this.applyPitchVariance(osc, t, 25);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.18 / (idx + 1), t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.28);

      osc.connect(gain);
      this.connectToSfx(ctx, gain, pan);
      osc.start(t);
      osc.stop(t + 0.28);
    });
  }

  /**
   * Burn: Short crackling flame burst + warm sizzle.
   */
  public playBurn(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.28;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.1);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(2200, t + 0.08);
    bp.frequency.exponentialRampToValueAtTime(520, t + dur);
    bp.Q.setValueAtTime(2.4, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.32, t + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(bp);
    bp.connect(gain);
    this.connectToSfx(ctx, gain, pan);
    noise.start(t);
    noise.stop(t + dur);
  }

  /**
   * Hero Ability: Rising resonant triad swell with brief music duck.
   */
  public playHeroAbility(pan?: number): void {
    this.vibrate([15, 25, 25]);
    this.duckMusic(0.45, 0.35);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes = this.profile === 'lich' ? [246.94, 329.63, 493.88] : [392.0, 493.88, 783.99];
    notes.forEach((f, idx) => {
      const st = t + idx * 0.055;
      const dur = 0.34;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f * 0.92, st);
      osc.frequency.exponentialRampToValueAtTime(f, st + 0.08);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, st);
      gain.gain.linearRampToValueAtTime(0.24, st + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, st + dur);

      osc.connect(gain);
      this.connectToSfx(ctx, gain, pan);
      osc.start(st);
      osc.stop(st + dur);
    });
  }

  /**
   * Land Flip: Crisp tile turn-over whoosh + wooden knock.
   */
  public playLandFlip(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.16;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.045);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(650, t);
    bp.frequency.exponentialRampToValueAtTime(2100, t + 0.07);
    bp.frequency.exponentialRampToValueAtTime(900, t + dur);
    bp.Q.setValueAtTime(1.8, t);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.01, t);
    nGain.gain.linearRampToValueAtTime(0.26, t + 0.025);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(bp);
    bp.connect(nGain);
    this.connectToSfx(ctx, nGain, pan);
    noise.start(t);
    noise.stop(t + dur);

    const tap = ctx.createOscillator();
    tap.type = 'triangle';
    tap.frequency.setValueAtTime(260, t + 0.08);
    tap.frequency.exponentialRampToValueAtTime(110, t + 0.15);

    const tGain = ctx.createGain();
    tGain.gain.setValueAtTime(0.2, t + 0.08);
    tGain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);

    tap.connect(tGain);
    this.connectToSfx(ctx, tGain, pan);
    tap.start(t + 0.08);
    tap.stop(t + 0.15);
  }

  /**
   * Dice Roll: 4-tap wooden dice rattle.
   */
  public playDiceRoll(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const offsets = [0, 0.06, 0.115, 0.19];
    offsets.forEach((off, i) => {
      const st = t + off;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420 + i * 70, st);
      osc.frequency.exponentialRampToValueAtTime(180, st + 0.04);
      this.applyPitchVariance(osc, st, 90);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22 - i * 0.025, st);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.045);

      osc.connect(g);
      this.connectToSfx(ctx, g);
      osc.start(st);
      osc.stop(st + 0.045);
    });
  }

  /**
   * Coin Flip: Bright metallic ring + flip chime.
   */
  public playCoinFlip(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const freqs = [1568, 2349.3];
    freqs.forEach((f, idx) => {
      const st = t + idx * 0.04;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, st);
      osc.frequency.exponentialRampToValueAtTime(f * 1.03, st + 0.24);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.2 / (idx + 1), st + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0005, st + 0.28);

      osc.connect(g);
      this.connectToSfx(ctx, g);
      osc.start(st);
      osc.stop(st + 0.28);
    });
  }

  /**
   * Combat Gong / Big Turn Button ("В БОЙ!"):
   * Resonant brass gong strike with music ducking and haptics.
   */
  public playGong(): void {
    this.vibrate([20, 30, 35]);
    this.duckMusic(0.8, 0.25);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 1.35;

    const freqs = [185, 290, 420, 560, 810];
    const weights = [0.65, 0.35, 0.25, 0.18, 0.1];

    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.96, t + dur);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime((weights[idx] ?? 0) * 0.48, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(gain);
      this.connectToSfx(ctx, gain);

      osc.start(t);
      osc.stop(t + dur);
    });
  }

  /**
   * Fuse Timer Tick: Crisp rhythmic tick for the last seconds of the turn.
   */
  public playFuseTick(urgent = false): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const freq = urgent ? 1350 : 880;
    const dur = urgent ? 0.05 : 0.035;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.5, t + dur);
    this.applyPitchVariance(osc, t, 50);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(urgent ? 0.42 : 0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);

    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Land Freeze: Glassy crystalline ice crackle.
   */
  public playFreeze(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.32;

    const freqs = [1200, 1750, 2400];
    freqs.forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t + i * 0.05);
      osc.frequency.exponentialRampToValueAtTime(f * 1.3, t + dur);
      this.applyPitchVariance(osc, t + i * 0.05, 60);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.2, t + i * 0.05 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

      osc.connect(gain);
      this.connectToSfx(ctx, gain, pan);
      osc.start(t + i * 0.05);
      osc.stop(t + dur);
    });
  }

  /**
   * Heal: Ascending sparkle chime.
   */
  public playHeal(pan?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];

    notes.forEach((freq, idx) => {
      const startTime = t + idx * 0.06;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      this.applyPitchVariance(osc, startTime, 40);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, startTime);
      gain.gain.linearRampToValueAtTime(0.24, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.28);

      osc.connect(gain);
      this.connectToSfx(ctx, gain, pan);

      osc.start(startTime);
      osc.stop(startTime + 0.28);
    });
  }

  /**
   * UI Button Click / Tab Switch adapted to the active theme profile.
   */
  public playButtonClick(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.04;

    const osc = ctx.createOscillator();
    if (this.profile === 'hologram') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(760, t);
      osc.frequency.exponentialRampToValueAtTime(320, t + dur);
    } else if (this.profile === 'candy') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(680, t);
      osc.frequency.exponentialRampToValueAtTime(420, t + dur);
    } else if (this.profile === 'lich') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(280, t);
      osc.frequency.exponentialRampToValueAtTime(95, t + dur);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, t);
      osc.frequency.exponentialRampToValueAtTime(140, t + dur);
    }
    this.applyPitchVariance(osc, t, 55);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.26, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);

    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Emote voice squeak / cartoon chirps.
   */
  public playEmoteChirp(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(380, t);
    osc.frequency.linearRampToValueAtTime(740, t + 0.08);
    osc.frequency.linearRampToValueAtTime(560, t + 0.16);
    this.applyPitchVariance(osc, t, 70);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);

    osc.start(t);
    osc.stop(t + 0.18);
  }

  /**
   * Victory Fanfare: Triumphant brass fanfare with music ducking.
   */
  public playVictoryFanfare(): void {
    const nowMs = Date.now();
    if (nowMs - this.lastFinishSoundAt < 1000) return;
    this.lastFinishSoundAt = nowMs;
    this.duckMusic(1.1, 0.2);

    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes = [
      { f: 523.25, time: 0, dur: 0.16 },
      { f: 659.25, time: 0.16, dur: 0.16 },
      { f: 783.99, time: 0.32, dur: 0.22 },
      { f: 1046.5, time: 0.54, dur: 0.9 },
    ];

    notes.forEach((n) => {
      const start = t + n.time;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(n.f, start);

      const harm = ctx.createOscillator();
      harm.type = 'sawtooth';
      harm.frequency.setValueAtTime(n.f * 2, start);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2400, start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.35, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + n.dur);

      const harmGain = ctx.createGain();
      harmGain.gain.setValueAtTime(0.12, start);
      harmGain.gain.exponentialRampToValueAtTime(0.001, start + n.dur);

      osc.connect(gain);
      harm.connect(harmGain);
      harmGain.connect(gain);
      gain.connect(filter);
      this.connectToSfx(ctx, filter);

      osc.start(start);
      harm.start(start);
      osc.stop(start + n.dur);
      harm.stop(start + n.dur);
    });
  }

  /**
   * Defeat Sound: Sad cartoon descending slide whistle with music ducking.
   */
  public playDefeatSound(): void {
    const nowMs = Date.now();
    if (nowMs - this.lastFinishSoundAt < 1000) return;
    this.lastFinishSoundAt = nowMs;
    this.duckMusic(1.0, 0.2);

    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.9;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(280, t);
    osc.frequency.linearRampToValueAtTime(190, t + 0.35);
    osc.frequency.linearRampToValueAtTime(130, t + 0.7);
    osc.frequency.exponentialRampToValueAtTime(65, t + dur);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(800, t);
    filter.frequency.exponentialRampToValueAtTime(300, t + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.35, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(filter);
    filter.connect(gain);
    this.connectToSfx(ctx, gain);

    osc.start(t);
    osc.stop(t + dur);
  }

  public playVictory(): void {
    this.playVictoryFanfare();
  }

  public playDefeat(): void {
    this.playDefeatSound();
  }

  public playLandFreeze(pan?: number): void {
    this.playFreeze(pan);
  }

  public playEmote(): void {
    this.playEmoteChirp();
  }

  /**
   * Tomato Throw: Comedic cartoon arcing whistle.
   */
  public playTomatoThrow(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.32;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(640, t + dur * 0.45);
    osc.frequency.exponentialRampToValueAtTime(320, t + dur);
    this.applyPitchVariance(osc, t, 60);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.22, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);
    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Tomato Splat: Wet, squishy cartoon splat impact.
   */
  public playTomatoSplat(): void {
    this.vibrate(22);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.2;

    const noise = ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(ctx, dur, 0.045);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600, t);
    filter.frequency.exponentialRampToValueAtTime(180, t + dur);
    filter.Q.setValueAtTime(3.2, t);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.45, t);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    noise.connect(filter);
    filter.connect(noiseGain);
    this.connectToSfx(ctx, noiseGain);
    noise.start(t);
    noise.stop(t + dur);

    const blorp = ctx.createOscillator();
    blorp.type = 'sine';
    blorp.frequency.setValueAtTime(240, t);
    blorp.frequency.exponentialRampToValueAtTime(65, t + 0.13);
    this.applyPitchVariance(blorp, t, 70);

    const blorpGain = ctx.createGain();
    blorpGain.gain.setValueAtTime(0.38, t);
    blorpGain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);

    blorp.connect(blorpGain);
    this.connectToSfx(ctx, blorpGain);
    blorp.start(t);
    blorp.stop(t + 0.13);
  }

  /**
   * Error / Invalid Action: Gentle cartoon "nope" double-bonk.
   */
  public playError(): void {
    this.vibrate([12, 24, 12]);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes = [220, 155];
    notes.forEach((freq, idx) => {
      const start = t + idx * 0.085;
      const dur = 0.09;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.85, start + dur);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(620, start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.01, start);
      gain.gain.linearRampToValueAtTime(0.24, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc.connect(filter);
      filter.connect(gain);
      this.connectToSfx(ctx, gain);
      osc.start(start);
      osc.stop(start + dur);
    });
  }

  /**
   * Modal Open: Soft buoyant upward pop.
   */
  public playModalOpen(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.085;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(480, t + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.2, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);
    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Modal Close: Soft downward tuck pop.
   */
  public playModalClose(): void {
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const dur = 0.07;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(200, t + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(0.18, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(gain);
    this.connectToSfx(ctx, gain);
    osc.start(t);
    osc.stop(t + dur);
  }

  /**
   * Deck Save: Rewarding stamp + bright major triad chime.
   */
  public playDeckSave(): void {
    this.vibrate(14);
    const ctx = this.ensureContext();
    if (!ctx || this.settings.muted) return;

    const t = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const start = t + idx * 0.045;
      const dur = 0.22;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.22, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc.connect(gain);
      this.connectToSfx(ctx, gain);
      osc.start(start);
      osc.stop(start + dur);
    });
  }
}

export const soundEngine = new SoundEngine();
