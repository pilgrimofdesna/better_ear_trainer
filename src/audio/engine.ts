import { VOICES, type TimbreId } from './timbres';
import type { NoteEvent } from '../music/context';
import { freqOf } from '../music/theory';
import { settings } from '../settings';

let ctx: AudioContext | null = null;
let master: GainNode;
let dry: GainNode;
let live: GainNode | null = null; // current phrase bus, so "stop" can cut it

function impulse(c: BaseAudioContext, seconds: number) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  }
  return buf;
}

/**
 * voices -> input -> (dry + short reverb) -> HEADROOM -> limiter -> volume -> out.
 * A cadence chord stacks four or five voices, each sized to sound full alone, so the sum
 * peaks well above 1.0 and used to clip at the output. HEADROOM brings the loudest chord
 * under full scale and the limiter only catches what is left; it sits before the volume
 * control so turning the volume down can never push more into it.
 */
export const HEADROOM = 0.7;
const MIN_LEAD = 0.06;
export function buildChain(c: BaseAudioContext, volume: number): { input: GainNode; master: GainNode } {
  const input = c.createGain();
  const sum = c.createGain();
  sum.gain.value = HEADROOM;
  const verb = c.createConvolver();
  verb.buffer = impulse(c, 1.1);
  const wet = c.createGain();
  wet.gain.value = 0.12;
  input.connect(sum);
  input.connect(verb).connect(wet).connect(sum);
  // Nothing useful lives below here.
  const lowCut = c.createBiquadFilter();
  lowCut.type = 'highpass';
  // 40 Hz: removes only subsonic energy. (85 Hz was tuned for the phone speaker, but practice
  // happens almost entirely on earbuds, which play these lows.)
  lowCut.frequency.value = 40;
  lowCut.Q.value = 0.7;
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.12;
  const master = c.createGain();
  master.gain.value = volume;
  sum.connect(lowCut).connect(limiter).connect(master).connect(c.destination);
  return { input, master };
}

/** Must be called from a user gesture the first time (mobile autoplay rules). */
export function audio(): AudioContext {
  if (!ctx) {
    // 'playback' asks for larger, steadier buffers: a little more latency (scheduling below
    // covers it), fewer underruns, which matter more over Bluetooth earbuds
    ctx = new AudioContext({ latencyHint: 'playback' });
    ({ input: dry, master } = buildChain(ctx, settings.value.volume));
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function setVolume(v: number) {
  audio();
  master.gain.value = v;
}

/**
 * Wall-clock (epoch ms, the Date.now() clock) of an AudioContext time, for logging.
 * The performance clock stops while an Android phone sleeps, so it is mapped to
 * Date.now() with an offset measured now rather than with performance.timeOrigin.
 */
export function wallClock(audioTime: number): number {
  const c = audio();
  const ts = c.getOutputTimestamp?.();
  if (ts && ts.contextTime !== undefined && ts.performanceTime) {
    return Date.now() - performance.now() + ts.performanceTime + (audioTime - ts.contextTime) * 1000;
  }
  return Date.now() + (audioTime - c.currentTime) * 1000;
}

export interface PlayResult {
  start: number; // AudioContext time
  end: number;
}

/** Fade out whatever phrase is playing (e.g. when the user replays or moves on). */
let lastSoundEnd = 0; // epoch ms when the last scheduled phrase stops sounding

export interface AudioDiag {
  outputLatency: number | null;
  baseLatency: number | null;
  state: string;
  visibility: string;
  sinceLastSoundMs: number | null;
}

/** Snapshot of the audio path for the log (session start, sound-glitch reports). */
export function audioDiag(): AudioDiag {
  const c = ctx;
  return {
    outputLatency: c?.outputLatency ?? null,
    baseLatency: c?.baseLatency ?? null,
    state: c?.state ?? 'none',
    visibility: document.visibilityState,
    sinceLastSoundMs: lastSoundEnd ? Math.max(0, Date.now() - lastSoundEnd) : null,
  };
}

export function stopAll() {
  if (!ctx || !live) return;
  const g = live;
  g.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
  setTimeout(() => g.disconnect(), 400);
  live = null;
}

export function playEvents(
  events: NoteEvent[],
  tonicHz: number,
  timbre: TimbreId,
  opts: { delay?: number; sustainTimbre?: TimbreId; keep?: boolean } = {},
): PlayResult {
  const c = audio();
  if (!opts.keep) stopAll();
  if (!live) {
    live = c.createGain();
    live.connect(dry);
  }
  // Never schedule closer than MIN_LEAD: on a phone the audio thread runs a buffer or two
  // ahead of currentTime, and a note whose start is already past begins mid-envelope with
  // an audible click.
  const lead = Math.max(MIN_LEAD, (c.baseLatency || 0) + (c.outputLatency || 0) + 0.02);
  // Bluetooth earbuds may let the stream sleep after a few seconds of silence and clip the
  // start when it wakes, so after a pause a new phrase starts a little later.
  const wake = !opts.keep && lastSoundEnd && Date.now() - lastSoundEnd > 5000 ? 0.25 : 0;
  const start = c.currentTime + Math.max(opts.delay ?? 0.08, lead) + wake;
  let end = start;
  for (const e of events) {
    const voice = e.sustain && opts.sustainTimbre ? opts.sustainTimbre : timbre;
    VOICES[voice]({ ctx: c, out: live, freq: freqOf(tonicHz, e.semi), t: start + e.t, dur: e.dur, vel: e.vel });
    end = Math.max(end, start + e.t + e.dur);
  }
  lastSoundEnd = Math.max(lastSoundEnd, Date.now() + (end - c.currentTime) * 1000);
  return { start, end };
}

export const playNote = (semi: number, tonicHz: number, timbre: TimbreId, dur = 0.9, keep = false) =>
  playEvents([{ semi, t: 0, dur, vel: 0.7 }], tonicHz, timbre, { keep, delay: 0.02 });

export const now = () => audio().currentTime;
