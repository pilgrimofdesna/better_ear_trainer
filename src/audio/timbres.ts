import { settings } from '../settings';
import { pianoBuffer } from './piano';
import { cello, guitar, isLoaded, strings, violin, type Slur } from './strings';

// The voices. Each takes an exact frequency, so any real-valued pitch (continuous tonic
// detune) sounds identical in quality. All are synthesized, except the string instruments
// and the guitar, which are recordings (strings.ts).

export type TimbreId = 'piano' | 'glass' | 'epiano' | 'musicbox' | 'harp' | 'pad' | 'flute' | 'violin' | 'cello' | 'strings' | 'guitar';

export const TIMBRES: { id: TimbreId; name: string; sustained: boolean }[] = [
  { id: 'piano', name: '피아노', sustained: false },
  { id: 'glass', name: '글래스 벨', sustained: false },
  { id: 'epiano', name: '로즈 E-피아노', sustained: false },
  { id: 'musicbox', name: '뮤직박스', sustained: false },
  { id: 'harp', name: '하프', sustained: false },
  { id: 'pad', name: '웜 패드', sustained: true },
  { id: 'flute', name: '소프트 플루트', sustained: true },
  { id: 'violin', name: '바이올린', sustained: true },
  { id: 'cello', name: '첼로', sustained: true },
  { id: 'strings', name: '현악 합주', sustained: true },
  { id: 'guitar', name: '클래식 기타', sustained: false },
];

export interface VoiceArgs {
  ctx: BaseAudioContext;
  out: AudioNode;
  freq: number;
  t: number; // absolute AudioContext time
  dur: number;
  vel: number;
  at?: number; // the note's start within its phrase, the clock of `slur`
  slur?: Slur; // bowed voices: the notes it slides from and into
}

const env = (g: GainNode, t: number, peak: number, attack: number, decayTo: number, decay: number) => {
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setTargetAtTime(decayTo, t + attack, decay);
};

// Struck and plucked voices used to ring on for seconds after the note's written length,
// so melody notes smeared into each other. They are now damped when the note ends, like
// lifting a finger off a key: RELEASE is the fade time constant (about 0.25 s to silence).
const RELEASE = 0.07;
const releaseAt = (t: number, dur: number) => t + Math.max(dur, 0.12);
const damp = (g: GainNode, t: number, dur: number) => g.gain.setTargetAtTime(0, releaseAt(t, dur), RELEASE);

// Keep high notes from getting shrill and low notes from vanishing.
const loudness = (freq: number) => Math.min(1.1, Math.max(0.55, Math.pow(262 / freq, 0.35)));

function osc(ctx: BaseAudioContext, type: OscillatorType, freq: number) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  return o;
}

function fm(a: VoiceArgs, ratio: number, indexStart: number, indexEnd: number, indexDecay: number, ampDecay: number) {
  const { ctx, out, freq, t, dur, vel } = a;
  const car = osc(ctx, 'sine', freq);
  const mod = osc(ctx, 'sine', freq * ratio);
  const modGain = ctx.createGain();
  modGain.gain.setValueAtTime(freq * indexStart, t);
  modGain.gain.setTargetAtTime(freq * indexEnd, t, indexDecay);
  mod.connect(modGain).connect(car.frequency);
  const g = ctx.createGain();
  const peak = 0.32 * vel * loudness(freq);
  env(g, t, peak, 0.004, 0.0001, ampDecay);
  damp(g, t, dur);
  const end = releaseAt(t, dur) + 0.6;
  car.connect(g).connect(out);
  car.start(t);
  mod.start(t);
  car.stop(end);
  mod.stop(end);
}

function glass(a: VoiceArgs) {
  fm(a, 3.5, 1.6, 0.2, 0.25, 0.9);
  // soft octave shimmer
  const { ctx, out, freq, t, dur, vel } = a;
  const o = osc(ctx, 'sine', freq * 2);
  const g = ctx.createGain();
  env(g, t, 0.06 * vel * loudness(freq), 0.003, 0.0001, 0.45);
  damp(g, t, dur);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(releaseAt(t, dur) + 0.6);
}

function epiano(a: VoiceArgs) {
  fm(a, 1, 2.2, 0.35, 0.18, 1.3);
  // tine "ding"
  const { ctx, out, freq, t, vel } = a;
  const o = osc(ctx, 'sine', freq * 14);
  const g = ctx.createGain();
  env(g, t, 0.025 * vel * loudness(freq), 0.002, 0.0001, 0.05);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + 0.5);
}

function musicbox(a: VoiceArgs) {
  const { ctx, out, freq, t, dur, vel } = a;
  // glockenspiel-like inharmonic partials, fast-decaying uppers. Below ~260 Hz this was
  // almost a pure sine, which a phone speaker barely plays: two low notes a semitone apart
  // could sound the same. Low notes get strong exact 2x/4x partials (pitch unchanged).
  const k = Math.min(1, Math.max(0, (260 - freq) / 130));
  const partials: [number, number, number][] = [
    [1, 1, 1.1],
    [2.0, 0.25 + 0.55 * k, 0.5 + 0.4 * k],
    [3.01, 0.12, 0.35],
    [5.4, 0.05, 0.15],
  ];
  if (k > 0) partials.push([4.0, 0.3 * k, 0.4]);
  for (const [ratio, amp, decay] of partials) {
    const o = osc(ctx, 'sine', freq * ratio);
    const g = ctx.createGain();
    env(g, t, 0.28 * amp * vel * loudness(freq), 0.002, 0.0001, decay);
    damp(g, t, dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(Math.min(t + decay * 6 + 0.1, releaseAt(t, dur) + 0.6));
  }
}

// Karplus–Strong rendered once per (rounded) frequency, then fine-tuned with playbackRate
// so the pitch is exact even though the delay line has an integer length.
// The buffer is rendered for the nearest equal-tempered semitone (playbackRate then stays
// within about ±3%), so the continuous tonic still reuses buffers, and the cache is a small
// LRU: each 2.5 s buffer is ~0.5 MB and would otherwise pile up over a long session.
const HARP_CACHE_MAX = 32;
const harpCache = new Map<string, { buf: AudioBuffer; f0: number }>();
function harpBuffer(ctx: BaseAudioContext, freq: number) {
  const sr = ctx.sampleRate;
  const band = 440 * Math.pow(2, Math.round(12 * Math.log2(freq / 440)) / 12);
  const N = Math.max(3, Math.round(sr / band + 0.5));
  const key = `${sr}:${N}`;
  const hit = harpCache.get(key);
  if (hit) {
    harpCache.delete(key); // re-insert as most recently used
    harpCache.set(key, hit);
    return hit;
  }
  const len = Math.floor(sr * 2.5);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const line = new Float32Array(N);
  for (let i = 0; i < N; i++) line[i] = Math.random() * 2 - 1;
  // soften the excitation
  for (let k = 0; k < 2; k++) for (let i = 1; i < N; i++) line[i] = 0.5 * (line[i] + line[i - 1]);
  let idx = 0;
  const damp = Math.pow(0.5, 1 / ((sr / N) * 0.8)); // same ~0.8 s half-life in every register
  for (let i = 0; i < len; i++) {
    const next = (idx + 1) % N;
    const v = line[idx];
    d[i] = v;
    line[idx] = damp * 0.5 * (v + line[next]);
    idx = next;
  }
  let peak = 0;
  for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
  for (let i = 0; i < len; i++) d[i] /= peak || 1;
  // y[n+N] = (y[n] + y[n+1]) / 2, so the loop period is N - 0.5 samples
  const entry = { buf, f0: sr / (N - 0.5) };
  harpCache.set(key, entry);
  // evicting a buffer that is still playing is safe: its source node holds a reference
  if (harpCache.size > HARP_CACHE_MAX) harpCache.delete(harpCache.keys().next().value!);
  return entry;
}

function harp(a: VoiceArgs) {
  const { ctx, out, freq, t, dur, vel } = a;
  const { buf, f0 } = harpBuffer(ctx, freq);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const rate = freq / f0;
  src.playbackRate.value = rate;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(9000, freq * 10);
  const g = ctx.createGain();
  const level = 0.7 * vel * loudness(freq);
  // Damp the string when the note ends (never cut it: a hard stop clicks), and always
  // before the buffer runs out, whatever the playbackRate.
  const rel = Math.min(releaseAt(t, dur), t + Math.min(2.45, buf.duration / rate - 0.02) - 0.35);
  const end = rel + 0.35;
  g.gain.setValueAtTime(level, t);
  g.gain.setValueAtTime(level, rel);
  g.gain.setTargetAtTime(0, rel, 0.06);
  src.connect(lp).connect(g).connect(out);
  src.start(t);
  src.stop(end);
}

function pad(a: VoiceArgs) {
  const { ctx, out, freq, t, dur, vel } = a;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  // low notes keep enough harmonics above the speaker's range to carry their pitch
  lp.frequency.value = Math.min(2400, Math.max(700, freq * 4));
  lp.Q.value = 0.4;
  const g = ctx.createGain();
  const peak = 0.12 * vel * loudness(freq) * (freq < 220 ? 1.7 : 1); // one voice instead of three below 220 Hz
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.18);
  g.gain.setValueAtTime(peak, t + Math.max(dur, 0.2));
  g.gain.setTargetAtTime(0, t + Math.max(dur, 0.2), 0.25);
  lp.connect(g).connect(out);
  // Symmetric chorus keeps the perceived pitch centre exact, but on low notes its slow
  // phasing (about 1 s at 90 Hz) makes harmonics swell and fade in turn, which a phone
  // speaker (no fundamental) hears as the pitch bending. Below 220 Hz: one voice.
  for (const cents of freq < 220 ? [0] : [-5, 0, 5]) {
    const o = osc(ctx, 'sawtooth', freq);
    o.detune.value = cents;
    o.connect(lp);
    o.start(t);
    o.stop(t + dur + 1.5);
  }
  const sub = osc(ctx, 'sine', freq);
  const sg = ctx.createGain();
  sg.gain.value = 0.6;
  sub.connect(sg).connect(lp);
  sub.start(t);
  sub.stop(t + dur + 1.5);
}

let noiseBuf: AudioBuffer | null = null;
function flute(a: VoiceArgs) {
  const { ctx, out, freq, t, dur, vel } = a;
  const g = ctx.createGain();
  const peak = 0.22 * vel * loudness(freq);
  const rel = t + Math.max(dur, 0.1);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.07);
  g.gain.setValueAtTime(peak, rel); // hold, then release (a step in level here clicks)
  g.gain.setTargetAtTime(0, rel, 0.08);
  g.connect(out);
  const o1 = osc(ctx, 'sine', freq);
  // A near-pure sine below ~220 Hz has nothing a phone speaker can reproduce, so low notes
  // get stronger upper partials (exact multiples: the pitch is unchanged). From 220 Hz up
  // the voice is the original sine + 0.18 octave.
  const k = Math.min(1, Math.max(0, (220 - freq) / 120));
  const uppers: OscillatorNode[] = [];
  for (const [mult, amp] of [[2, 0.18 + 0.32 * k], [3, 0.22 * k], [4, 0.12 * k]]) {
    if (amp <= 0) continue;
    const o = osc(ctx, 'sine', freq * mult);
    const og = ctx.createGain();
    og.gain.value = amp;
    o.connect(og).connect(g);
    uppers.push(o);
  }
  // gentle, late vibrato (symmetric around the target pitch)
  const lfo = osc(ctx, 'sine', 5);
  const lg = ctx.createGain();
  lg.gain.setValueAtTime(0, t);
  lg.gain.linearRampToValueAtTime(freq * 0.002, t + 0.6);
  lfo.connect(lg);
  lg.connect(o1.frequency);
  o1.connect(g);
  // Breath: a filtered noise layer. Through ANC earbuds it read as hiss mixed into a clean
  // tone, so it is off unless chosen in settings, and much quieter when on.
  const breath = settings.value.fluteBreath ? 0.015 : 0;
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const n = ctx.createBufferSource();
  n.buffer = noiseBuf;
  n.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = freq * 2;
  bp.Q.value = 2;
  const ng = ctx.createGain();
  ng.gain.value = breath;
  n.connect(bp).connect(ng).connect(g);
  const end = t + dur + 0.6;
  for (const s of breath ? [o1, ...uppers, lfo, n] : [o1, ...uppers, lfo]) {
    s.start(t);
    s.stop(end);
  }
}

/** See piano.ts for how the notes are made; here one is played at the exact pitch and damped. */
function piano(a: VoiceArgs) {
  const { ctx, out, freq, t, dur, vel } = a;
  const { buf, f0 } = pianoBuffer(ctx, freq);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const rate = freq / f0;
  src.playbackRate.value = rate;
  // a softer touch is darker, not only quieter
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(12000, 1200 + 11000 * vel * vel);
  lp.Q.value = 0.5;
  const g = ctx.createGain();
  const level = 0.85 * vel * loudness(freq); // as loud as the other voices, a chord just under the limiter
  const rel = Math.min(releaseAt(t, dur), t + buf.duration / rate - 0.6);
  g.gain.setValueAtTime(level, t);
  g.gain.setValueAtTime(level, rel);
  g.gain.setTargetAtTime(0, rel, RELEASE);
  src.connect(lp).connect(g).connect(out);
  src.start(t);
  src.stop(rel + 0.55);
}

/** A recording that is not there yet (nothing waited for it) is stood in for, never silent. */
const recorded = (id: TimbreId, voice: (a: VoiceArgs) => void) => (a: VoiceArgs) => (isLoaded(id) ? voice(a) : pad(a));

export const VOICES: Record<TimbreId, (a: VoiceArgs) => void> = {
  piano,
  glass,
  epiano,
  musicbox,
  harp,
  pad,
  flute,
  violin: recorded('violin', violin),
  cello: recorded('cello', cello),
  strings: recorded('strings', strings),
  guitar: recorded('guitar', guitar),
};

/**
 * Compute what a voice plays from before the phrase is given a start time. Rendering inside the
 * scheduling loop could take longer than the lead, and a note that starts in the past clicks.
 */
export function prepareVoice(id: TimbreId, ctx: BaseAudioContext, freq: number) {
  if (id === 'piano') pianoBuffer(ctx, freq);
  if (id === 'harp') harpBuffer(ctx, freq);
}
