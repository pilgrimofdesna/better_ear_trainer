import { VOICES, stringPad, type TimbreId } from './timbres';
import type { NoteEvent } from '../music/context';
import { freqOf } from '../music/theory';
import { settings } from '../settings';

let ctx: AudioContext | null = null;
let master: GainNode;
let dry: GainNode;
let live: GainNode | null = null; // current phrase bus, so "stop" can cut it
let keepAliveNode: { osc: OscillatorNode; gain: GainNode } | null = null;

export const KEEP_ALIVE_GAIN = 0.0001;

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

/**
 * Maintain a near-silent (0.0001 gain) sub-audible keep-alive node while a training session
 * is active in the foreground so Android WebView / Bluetooth audio drivers do not suspend the
 * hardware sink and jump `outputLatency` to 400ms+ after a few seconds of thinking.
 */
export function setKeepAlive(active: boolean) {
  if (!active) {
    if (keepAliveNode) {
      try {
        keepAliveNode.osc.stop();
      } catch {
        /* already stopped */
      }
      keepAliveNode.gain.disconnect();
      keepAliveNode = null;
    }
    return;
  }
  const c = audio();
  if (keepAliveNode || typeof c.createOscillator !== 'function') return;
  const osc = c.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 20; // routed through `dry` -> 40Hz highpass so sub-bass never reaches earbuds raw
  const gain = c.createGain();
  gain.gain.value = KEEP_ALIVE_GAIN;
  osc.connect(gain).connect(dry);
  osc.start();
  keepAliveNode = { osc, gain };
}

export function isKeepAliveActive(): boolean {
  return keepAliveNode !== null;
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

// ---- session drone: a tonic that keeps sounding under questions and answers ----
let drone: { hz: number; gain: GainNode; oscs: OscillatorNode[] } | null = null;
const DRONE_PEAK = 0.3; // at level 1; roughly a melody note before the output headroom

/**
 * Hold the tonic at exactly `hz` (so it follows the question's detune) at `level` 0..1, or
 * stop with null. It has its own bus, so stopAll() and replays leave it sounding. Sines at
 * exact octaves: nothing detuned, so it can't beat or seem to bend.
 */
export function setDrone(hz: number | null, level = 0) {
  const c = audio();
  const t = c.currentTime;
  if (drone && hz === drone.hz && level > 0) {
    drone.gain.gain.setTargetAtTime(level * DRONE_PEAK, t, 0.1);
    return;
  }
  if (drone) {
    const old = drone;
    old.gain.gain.cancelScheduledValues(t);
    old.gain.gain.setTargetAtTime(0, t, 0.08);
    old.oscs.forEach((o) => o.stop(t + 0.6));
    setTimeout(() => old.gain.disconnect(), 800);
    drone = null;
  }
  if (hz === null || level <= 0) return;
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.setTargetAtTime(level * DRONE_PEAK, t + 0.05, 0.12);
  gain.connect(dry);
  const oscs = (
    [
      [hz, 0.6],
      [hz / 2, 0.5],
      [hz * 2, 0.12],
    ] as const
  ).map(([f, amp]) => {
    const o = c.createOscillator();
    o.frequency.value = f;
    const g = c.createGain();
    g.gain.value = amp;
    o.connect(g).connect(gain);
    o.start(t);
    return o;
  });
  drone = { hz, gain, oscs };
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
  // (A running drone or keep-alive node keeps the stream awake.)
  const wake = !opts.keep && !drone && !keepAliveNode && lastSoundEnd && Date.now() - lastSoundEnd > 5000 ? 0.25 : 0;
  const start = c.currentTime + Math.max(opts.delay ?? 0.08, lead) + wake;
  let end = start;
  for (const e of events) {
    const args = { ctx: c, out: live, freq: freqOf(tonicHz, e.semi), t: start + e.t, dur: e.dur, vel: e.vel };
    if (e.envelope === 'string_pad') {
      stringPad(args);
    } else {
      const voice = e.timbre ?? (e.sustain && opts.sustainTimbre ? opts.sustainTimbre : timbre);
      VOICES[voice](args);
    }
    end = Math.max(end, start + e.t + e.dur);
  }
  lastSoundEnd = Math.max(lastSoundEnd, Date.now() + (end - c.currentTime) * 1000);
  return { start, end };
}

export const playNote = (semi: number, tonicHz: number, timbre: TimbreId, dur = 0.9, keep = false) =>
  playEvents([{ semi, t: 0, dur, vel: 0.7 }], tonicHz, timbre, { keep, delay: 0.02 });

export const now = () => audio().currentTime;
