/**
 * Procedural WebAudio sound effects (no asset files). Safe to call before a user gesture and in
 * environments without WebAudio (Node/tests): every method silently no-ops.
 * The AudioContext is created lazily (on unlock() or the first sound) and resumed on unlock().
 *
 * Every voice is a handful of short-lived nodes feeding a per-voice gain, which is disconnected
 * shortly after the voice ends. All voices go through one master chain:
 * master gain, rumble high-pass, soft compressor, then a hard-ish limiter, so nothing clips.
 */

type Ctor = new () => AudioContext;

const MAX_VOICES = 16;
/** identical sounds closer than this (s) are merged, e.g. double-reported contacts */
const MIN_REPEAT_S = 0.012;
/** schedule slightly ahead of currentTime so envelopes never start in the past (no clicks) */
const LOOKAHEAD_S = 0.004;

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0.5);
/** random factor in [1 - amount, 1 + amount] */
const jitter = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;

function audioCtor(): Ctor | null {
  const g = globalThis as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

// ───────────────────────────── synthesis primitives

/** What a voice builder needs: any audio context (realtime or offline), its output, a start time. */
export interface VoiceTarget {
  ctx: BaseAudioContext;
  out: AudioNode;
  t: number;
  noise: AudioBuffer;
}

/** gain node with a fast linear attack and an exponential decay to silence at t + dur */
function envelope(ctx: BaseAudioContext, t: number, attack: number, dur: number, peak: number): GainNode {
  const g = ctx.createGain();
  const p = Math.max(peak, 0.0002);
  const end = t + Math.max(dur, attack + 0.003);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(p, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, end);
  g.gain.setValueAtTime(0, end + 0.001);
  return g;
}

/** filtered white-noise burst */
function noise(
  v: VoiceTarget,
  type: BiquadFilterType,
  freq: number,
  q: number,
  attack: number,
  dur: number,
  peak: number,
): void {
  const { ctx, out, t } = v;
  const src = ctx.createBufferSource();
  src.buffer = v.noise;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = envelope(ctx, t, attack, dur, peak);
  src.connect(f).connect(g).connect(out);
  src.start(t, Math.random() * (v.noise.duration - dur - 0.02));
  src.stop(t + dur + 0.01);
}

/** oscillator with a pitch glide from f0 to f1 over the glide time and a decaying envelope */
function tone(
  v: VoiceTarget,
  type: OscillatorType,
  f0: number,
  f1: number,
  glide: number,
  attack: number,
  dur: number,
  peak: number,
  start = 0,
): void {
  const { ctx, out } = v;
  const t = v.t + start;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + glide);
  const g = envelope(ctx, t, attack, dur, peak);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + dur + 0.01);
}

/** a lowpass in front of the voice output, used to set brightness */
function lowpass(v: VoiceTarget, freq: number, q = 0.5): VoiceTarget {
  const f = v.ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = freq;
  f.Q.value = q;
  f.connect(v.out);
  return { ...v, out: f };
}

// ───────────────────────────── the sounds

export type SoundName = 'paddle' | 'table' | 'net' | 'floor' | 'success' | 'fail';

/**
 * Voice builders. Each schedules its nodes on `v` and returns the voice length in seconds
 * (time until the last node falls silent). Intensity is 0..1 and ignored where not meaningful.
 */
export const VOICES: Record<SoundName, (v: VoiceTarget, intensity: number) => number> = {
  /** paddle "tock": a crisp bandpassed click on top of a short woody pitched body */
  paddle(v0, i) {
    const p = jitter(0.03);
    const amp = 0.2 + 0.32 * i;
    const v = lowpass(v0, 4200 + 5200 * i, 0.4);
    // contact click: very short noise burst, brighter for harder hits
    noise(v, 'bandpass', (2100 + 1400 * i) * p, 1.1, 0.0006, 0.009 + 0.005 * i, amp * 0.95);
    // woody body: triangle with a small downward pitch settle
    const body = (950 + 380 * i) * p;
    tone(v, 'triangle', body * 1.06, body, 0.012, 0.0008, 0.038 + 0.016 * i, amp * 0.75);
    // blade resonance underneath, gives it weight
    tone(v, 'sine', 470 * p, 430 * p, 0.03, 0.0015, 0.045, amp * 0.32);
    return 0.06;
  },

  /** table "tick": higher and shorter than the paddle, with a hint of hollow resonance */
  table(v, i) {
    const p = jitter(0.03);
    const amp = 0.14 + 0.26 * i;
    noise(v, 'bandpass', (4300 + 900 * i) * p, 1.4, 0.0004, 0.006, amp * 0.85);
    tone(v, 'sine', 2050 * p, 1950 * p, 0.01, 0.0005, 0.022, amp * 0.6);
    // hollow board resonance: quiet, slightly longer, low-mid
    tone(v, 'sine', 690 * p, 660 * p, 0.04, 0.002, 0.05, amp * 0.24);
    return 0.055;
  },

  /** net: a soft, muted thud */
  net(v0) {
    const p = jitter(0.03);
    const v = lowpass(v0, 900, 0.3);
    noise(v, 'lowpass', 520 * p, 0.6, 0.004, 0.07, 0.22);
    tone(v, 'sine', 160 * p, 105 * p, 0.07, 0.004, 0.085, 0.2);
    return 0.09;
  },

  /** floor: a duller, quieter version of the table bounce */
  floor(v0) {
    const p = jitter(0.04);
    const v = lowpass(v0, 2200, 0.4);
    noise(v, 'bandpass', 1500 * p, 1.0, 0.0008, 0.008, 0.12);
    tone(v, 'sine', 820 * p, 760 * p, 0.012, 0.001, 0.02, 0.09);
    tone(v, 'sine', 300 * p, 270 * p, 0.04, 0.002, 0.045, 0.1);
    return 0.05;
  },

  /** success: two soft sine tones a fifth apart, gentle attack, about 250 ms decay */
  success(v) {
    const root = 784; // G5
    const fifth = root * 1.5; // D6
    tone(v, 'sine', root, root, 0, 0.012, 0.25, 0.21);
    tone(v, 'sine', root * 2, root * 2, 0, 0.01, 0.12, 0.026);
    tone(v, 'sine', fifth, fifth, 0, 0.012, 0.27, 0.2, 0.085);
    tone(v, 'sine', fifth * 2, fifth * 2, 0, 0.01, 0.13, 0.02, 0.085);
    return 0.085 + 0.27;
  },

  /** fail: one low, soft, short tone with a slight downward lean */
  fail(v) {
    const f = 196; // G3
    tone(v, 'sine', f, f * 0.94, 0.2, 0.012, 0.22, 0.18);
    tone(v, 'sine', f * 2, f * 2 * 0.94, 0.2, 0.012, 0.12, 0.028);
    return 0.22;
  },
};

/** linear region of the limiter (absolute sample value); above it the signal bends smoothly */
const LIMIT_KNEE = 0.55;
/** the limiter output never exceeds this (about -0.7 dBFS) */
const LIMIT_CEIL = 0.92;
/** the limiter's input range is +-LIMIT_RANGE, so loud stacks still land on the smooth curve */
const LIMIT_RANGE = 2.5;

/** soft-knee limiting curve: identity up to LIMIT_KNEE, then a tanh shoulder up to LIMIT_CEIL */
function limiterCurve(): Float32Array {
  const n = 4096;
  const curve = new Float32Array(n);
  const span = LIMIT_CEIL - LIMIT_KNEE;
  for (let k = 0; k < n; k++) {
    const x = ((k / (n - 1)) * 2 - 1) * LIMIT_RANGE;
    const a = Math.abs(x);
    const y = a <= LIMIT_KNEE ? a : LIMIT_KNEE + span * Math.tanh((a - LIMIT_KNEE) / span);
    curve[k] = Math.sign(x) * y;
  }
  return curve;
}

/**
 * Master chain on `ctx`: returns the input gain. Rumble high-pass, then a soft-knee limiter
 * (a WaveShaper: transparent below LIMIT_KNEE, a smooth shoulder above, hard ceiling at
 * LIMIT_CEIL), so stacked hits never clip. A WaveShaper is used instead of
 * DynamicsCompressorNode on purpose: Chrome's compressor squashes 10 ms clicks by 8 to 10 dB
 * even below its threshold (and adds makeup gain to everything else), which kills the snap of
 * the paddle and table hits. Measured in headless Chrome.
 */
export function createMasterChain(ctx: BaseAudioContext, level: number): GainNode {
  const master = ctx.createGain();
  master.gain.value = level;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 70;
  hp.Q.value = 0.5;
  // WaveShaper maps input -1..1 onto the curve, so scale into it and back out
  const pre = ctx.createGain();
  pre.gain.value = 1 / LIMIT_RANGE;
  const limit = ctx.createWaveShaper();
  limit.curve = limiterCurve();
  limit.oversample = '4x';
  master.connect(hp).connect(pre).connect(limit).connect(ctx.destination);
  return master;
}

/** half a second of white noise, shared by every noise burst */
export function createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * 0.5);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let k = 0; k < len; k++) d[k] = Math.random() * 2 - 1;
  return buf;
}

// ───────────────────────────── player

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private enabled = true;
  private failed = false;
  private voices = 0;
  private lastPlayed = new Map<string, number>();

  /** master volume 0..1 */
  volume = 0.8;

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(on ? this.volume : 0, this.ctx.currentTime, 0.02);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** call on a user gesture to unlock audio */
  unlock(): void {
    const ctx = this.ensure();
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
  }

  /** paddle "tock", louder and brighter with intensity (0..1) */
  paddle(intensity: number): void {
    this.play('paddle', clamp01(intensity));
  }

  /** table "tick", louder and brighter with intensity (0..1) */
  table(intensity: number): void {
    this.play('table', clamp01(intensity));
  }

  /** soft thud into the net */
  net(): void {
    this.play('net', 1);
  }

  /** dull bounce on the floor */
  floor(): void {
    this.play('floor', 1);
  }

  /** warm two-note confirmation */
  success(): void {
    this.play('success', 1);
  }

  /** gentle low tone */
  fail(): void {
    this.play('fail', 1);
  }

  // ───────────────────────────── internals

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (this.failed) return null;
    const C = audioCtor();
    if (!C) {
      this.failed = true;
      return null;
    }
    try {
      const ctx = new C();
      this.master = createMasterChain(ctx, this.enabled ? this.volume : 0);
      this.noise = createNoiseBuffer(ctx);
      this.ctx = ctx;
      return ctx;
    } catch {
      this.failed = true;
      return null;
    }
  }

  /**
   * Play a voice unless audio is unavailable/disabled/suspended, polyphony is full, or the same
   * sound just played. The voice's output gain is disconnected after it ends so its nodes can be
   * garbage collected.
   */
  private play(id: SoundName, intensity: number): void {
    if (!this.enabled) return;
    try {
      const ctx = this.ensure();
      if (!ctx || !this.master || !this.noise) return;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
        return;
      }
      if (ctx.state !== 'running') return;
      if (this.voices >= MAX_VOICES) return;
      const now = ctx.currentTime;
      const last = this.lastPlayed.get(id);
      if (last !== undefined && now - last < MIN_REPEAT_S && now >= last) return;
      this.lastPlayed.set(id, now);
      const out = ctx.createGain();
      out.connect(this.master);
      const dur = VOICES[id]({ ctx, out, t: now + LOOKAHEAD_S, noise: this.noise }, intensity);
      this.voices++;
      setTimeout(() => {
        this.voices = Math.max(0, this.voices - 1);
        try {
          out.disconnect();
        } catch {
          /* already gone */
        }
      }, (dur + LOOKAHEAD_S + 0.1) * 1000);
    } catch {
      /* audio is best effort */
    }
  }
}
