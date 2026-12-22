// An acoustic piano, computed (since v0.14). No samples: the app must stay one offline page.
//
// Why it exists: the user's goal is arranging at the piano by ear, they own one, and the app
// asks on a piano keyboard, but every voice was a bell, a harp or a flute. What makes a tone
// read as "piano" is written down here as additive synthesis:
// - partials slightly sharp of whole multiples (string stiffness). Half the stiffness of a real
//   string, so octaves between notes stay clean without stretching the tuning;
// - the hammer strikes an eighth of the way along the string: every eighth partial is missing,
//   and the felt makes the spectrum fall off faster the higher the note;
// - each partial dies in two stages, quickly at first and then slowly, the high ones soonest;
// - two strings a hair apart, one above and one below the pitch, so the tone moves but its
//   centre is exact;
// - a short knock of hammer and soundboard at the start.
// The first partial sits exactly on the asked frequency: ear training needs the pitch right to
// well under a cent.
//
// Notes are rendered every third semitone and played back up to 1.5 semitones faster or slower,
// the way sampled pianos do. A zone takes some 10 ms to compute, so `warmPiano` makes them ahead
// of time in small slices.

/** Damped sine: y[n] = 2r cos(w) y[n-1] - r² y[n-2], added into `out` until it has died away. */
function addPartial(out: Float32Array, sr: number, freq: number, amp: number, decay: number) {
  const w = (2 * Math.PI * freq) / sr;
  const r = Math.exp(-decay / sr);
  const a1 = 2 * r * Math.cos(w);
  const a2 = r * r;
  const n = Math.min(out.length, Math.ceil((Math.log(Math.abs(amp) / 1e-6) / decay) * sr));
  // starts at zero with a rising slope: no click
  let y1 = 0;
  let y2 = -(amp * Math.sin(w)) / r;
  for (let i = 0; i < n; i++) {
    out[i] += y1;
    const y = a1 * y1 - a2 * y2;
    y2 = y1;
    y1 = y;
  }
}

/** Small seeded generator, so a zone always sounds the same. */
function noise(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

const STRIKE = 1 / 8; // where the hammer meets the string
const UNISON = 0.35; // cents each of the two strings lies from the pitch

/** One note at `f0` as samples, `seconds` long, at the same loudness for every pitch. */
export function renderPiano(f0: number, sr: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.floor(sr * seconds));
  const height = Math.log2(f0 / 262); // octaves above middle C
  const stiffness = Math.min(2e-3, Math.max(5e-5, 2e-4 * Math.pow(2, 1.3 * height)));
  const top = Math.min(sr * 0.45, 9000);
  const felt = 1100 * Math.pow(2, 0.45 * height); // above this the hammer gives little
  const base = 0.75 * Math.pow(2, 0.62 * height); // how fast the first partial dies, per second
  const spread = Math.pow(2, UNISON / 1200);
  for (let n = 1; n <= 48; n++) {
    const f = n * f0 * Math.sqrt((1 + stiffness * n * n) / (1 + stiffness));
    if (f > top) break;
    const struck = Math.sin(Math.PI * n * STRIKE) / Math.sin(Math.PI * STRIKE);
    const board = (f * f) / (f * f + 75 * 75); // a soundboard barely moves in the lowest octave
    const amp = (struck / Math.pow(n, 0.9)) * board / (1 + Math.pow(f / felt, 2.2));
    if (Math.abs(amp) < 2e-4) continue;
    const decay = base * (1 + 0.12 * (n - 1)) + 2.2e-7 * f * f;
    // the string that moves with the bridge gives its sound away quickly, the other one keeps it
    addPartial(out, sr, f * spread, 0.62 * amp, 2.4 * decay);
    addPartial(out, sr, f / spread, 0.38 * amp, 0.55 * decay);
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  // hammer felt and the knock of the board
  const rnd = noise(Math.round(f0 * 1000));
  const hiss = Math.min(out.length, Math.floor(0.05 * sr));
  const soft = 1 - Math.exp((-2 * Math.PI * Math.min(4200, 1400 + 3 * f0)) / sr);
  let low = 0;
  for (let i = 0; i < hiss; i++) {
    low += soft * (rnd() - low);
    out[i] += peak * 0.11 * low * Math.min(1, i / (0.0012 * sr)) * Math.exp(-i / (0.0075 * sr));
  }
  for (const [f, a] of [[96, 0.05], [152, 0.045], [231, 0.03]] as const) addPartial(out, sr, f, peak * a, 38);
  // same loudness for every zone: level the first third of a second, where a note is judged
  const span = Math.min(out.length, Math.floor(0.35 * sr));
  let energy = 0;
  for (let i = 0; i < span; i++) energy += out[i] * out[i];
  const k = 0.2 / Math.sqrt(energy / span || 1);
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}

/** The rendered note nearest to `freq`: MIDI numbers divisible by three. */
export const pianoZone = (freq: number) => 3 * Math.round((69 + 12 * Math.log2(freq / 440)) / 3);

const LOWEST = 33;
const HIGHEST = 96;
const secondsOf = (zone: number) => (zone < 60 ? 3.8 : zone < 81 ? 3 : 2);

const zones = new Map<string, { buf: AudioBuffer; f0: number }>();

/** The buffer a note at `freq` is played from, and the pitch it was rendered at. */
export function pianoBuffer(ctx: BaseAudioContext, freq: number): { buf: AudioBuffer; f0: number } {
  const zone = Math.min(HIGHEST, Math.max(LOWEST, pianoZone(freq)));
  const key = `${ctx.sampleRate}:${zone}`;
  const hit = zones.get(key);
  if (hit) return hit;
  const f0 = 440 * Math.pow(2, (zone - 69) / 12);
  const data = renderPiano(f0, ctx.sampleRate, secondsOf(zone));
  const buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
  buf.getChannelData(0).set(data);
  const entry = { buf, f0 };
  zones.set(key, entry);
  return entry;
}

let warming = false;
/** Compute the zones ahead of time, one per idle moment, from the middle of the keyboard out. */
export function warmPiano(ctx: BaseAudioContext) {
  if (warming) return;
  warming = true;
  const todo: number[] = [];
  for (let z = LOWEST; z <= HIGHEST; z += 3) todo.push(z);
  todo.sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
  const step = () => {
    const z = todo.shift();
    if (z === undefined) return;
    pianoBuffer(ctx, 440 * Math.pow(2, (z - 69) / 12));
    setTimeout(step, 12);
  };
  setTimeout(step, 60);
}
