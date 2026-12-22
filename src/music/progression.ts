// Chord functions and progressions, for 화음 진행 듣기 (since v0.14).
//
// Why it exists: the user's goal is to arrange at the piano, in real time, what they hear or
// imagine, above all to take a pad harmony that sounds like one blurred mass and unpack it into
// broken chords and lines. The app trained degrees, melodies, and the quality of a lone chord
// with no key around it. Nothing asked where a chord stands in its key, and that (the bass note
// and the function) is what the hands need first. So: diatonic chords in a held key, voiced like
// a pad, and the answer is each chord's roman numeral.
//
// What is asked for now is the root-position triads that carry most songs. Inversions and
// borrowed chords are left for later; every trial already stores the notes that sounded.
import { type Mode, SCALES, pc, pick } from './theory';
import { CHORD_TONES, type Quality } from './chords';
import { moveCost, voicings, type NoteEvent } from './context';

export interface ChordFunction {
  root: number; // semitones above do, 0..11: what an answer is stored as
  numeral: string;
  quality: Quality;
}

/** Diatonic triads by scale degree. Minor takes the V of the harmonic minor; ii° and vii° are left out. */
export const FUNCTIONS: Record<Mode, readonly ChordFunction[]> = {
  major: [
    { root: 0, numeral: 'I', quality: 'maj' },
    { root: 2, numeral: 'ii', quality: 'min' },
    { root: 4, numeral: 'iii', quality: 'min' },
    { root: 5, numeral: 'IV', quality: 'maj' },
    { root: 7, numeral: 'V', quality: 'maj' },
    { root: 9, numeral: 'vi', quality: 'min' },
  ],
  minor: [
    { root: 0, numeral: 'i', quality: 'min' },
    { root: 3, numeral: 'III', quality: 'maj' },
    { root: 5, numeral: 'iv', quality: 'min' },
    { root: 7, numeral: 'V', quality: 'maj' },
    { root: 8, numeral: 'VI', quality: 'maj' },
    { root: 10, numeral: 'VII', quality: 'maj' },
  ],
};

export const functionOf = (mode: Mode, root: number): ChordFunction => FUNCTIONS[mode].find((f) => f.root === root) ?? FUNCTIONS[mode][0];
export const numeralOf = (mode: Mode, root: number) => functionOf(mode, root).numeral;

/** The chord's three pitches in root position, root first, in semitones from do. */
export const tonesOf = (mode: Mode, root: number): number[] => CHORD_TONES[functionOf(mode, root).quality].map((t) => root + t);

/** Column 0..6 of a chord's answer button: its scale degree, as on the degree pad's bottom row. */
export const columnOf = (mode: Mode, root: number) => (mode === 'minor' && root === 11 ? 6 : SCALES[mode].indexOf(root));

export type ChordSet = 'three' | 'four' | 'six';

const IN_SET: Record<Mode, Record<ChordSet, number[]>> = {
  major: { three: [0, 5, 7], four: [0, 5, 7, 9], six: [0, 2, 4, 5, 7, 9] },
  minor: { three: [0, 5, 7], four: [0, 5, 7, 8], six: [0, 3, 5, 7, 8, 10] },
};
export const rootsIn = (set: ChordSet, mode: Mode): number[] => IN_SET[mode][set] ?? IN_SET[mode].four;

// How often one chord follows another, in round numbers: the ways of moving that songs use
// most, so the ear learns moves it will meet. A pair that is missing is never asked.
const START: Record<Mode, Record<number, number>> = {
  major: { 0: 2.5, 5: 2, 9: 1.8, 2: 1.2, 7: 1, 4: 0.6 },
  minor: { 0: 2.5, 8: 1.8, 5: 1.6, 7: 1, 3: 0.6, 10: 0.7 },
};
const NEXT: Record<Mode, Record<number, Record<number, number>>> = {
  major: {
    0: { 5: 3, 7: 3, 9: 3, 2: 1.5, 4: 1 },
    2: { 7: 5, 5: 1, 9: 0.5, 0: 0.5, 4: 0.5 },
    4: { 9: 3, 5: 3, 2: 0.5, 0: 0.3 },
    5: { 7: 3, 0: 3, 9: 1.5, 4: 1.2, 2: 1 },
    7: { 0: 4, 9: 3, 5: 1.5, 4: 1.5, 2: 0.3 },
    9: { 5: 3, 7: 2, 2: 2, 4: 1.5, 0: 1 },
  },
  minor: {
    0: { 5: 3, 7: 3, 8: 2, 10: 2, 3: 1 },
    3: { 8: 3, 10: 2, 5: 2, 0: 1, 7: 0.7 },
    5: { 7: 3, 0: 2.5, 10: 1.5, 8: 1, 3: 0.5 },
    7: { 0: 4, 8: 2, 5: 0.7, 3: 0.3 },
    8: { 10: 2, 7: 2, 5: 2, 3: 2, 0: 1 },
    10: { 3: 3, 0: 2.5, 8: 2, 5: 0.7, 7: 0.7 },
  },
};

export const canFollow = (mode: Mode, a: number, b: number) => (NEXT[mode][a]?.[b] ?? 0) > 0;

/** Every move between two chords of the pool that a question may contain. */
export const movesIn = (mode: Mode, pool: readonly number[]): [number, number][] =>
  pool.flatMap((a) => pool.filter((b) => canFollow(mode, a, b)).map((b) => [a, b] as [number, number]));

function draw(weights: Record<number, number>, pool: readonly number[]): number {
  const from = pool.filter((r) => (weights[r] ?? 0) > 0);
  if (!from.length) return pick(pool);
  let x = Math.random() * from.reduce((s, r) => s + weights[r], 0);
  for (const r of from) {
    x -= weights[r];
    if (x <= 0) return r;
  }
  return from[from.length - 1];
}

/**
 * Whether the chords leave do where the key put it. (The Krumhansl check used for melodies is no
 * help here: over three triads it calls I–ii–V G major.) Two things would move it: a run with
 * neither I nor V, such as vi–iii–vi, settles on another chord; and VII–III in minor closes
 * the phrase like V–I of the relative major.
 */
export function keyStaysClear(mode: Mode, roots: readonly number[]): boolean {
  const n = roots.length;
  if (mode === 'minor' && n > 1 && roots[n - 2] === 10 && roots[n - 1] === 3) return false;
  return n < 3 || roots.includes(0) || roots.includes(7);
}

export interface ProgressionWish {
  want?: number; // a chord it must contain
  avoid?: readonly number[] | null; // the previous question's chords: never the same again
}

/** `length` chords from the pool, each following the one before it as chords do in songs. */
export function makeProgression(mode: Mode, length: number, pool: readonly number[], wish: ProgressionWish = {}): number[] {
  if (length === 1) return [wish.want ?? pick(pool)];
  let spare: number[] | null = null;
  for (let tries = 0; tries < 400; tries++) {
    const p = [draw(START[mode], pool)];
    while (p.length < length) p.push(draw(NEXT[mode][p[p.length - 1]], pool));
    if (wish.want !== undefined && !p.includes(wish.want)) continue;
    if (!keyStaysClear(mode, p)) continue;
    spare = p;
    if (wish.avoid && p.join() === wish.avoid.join()) continue;
    return p;
  }
  return spare ?? Array.from({ length }, (_, i) => (i % 2 ? 7 : 0));
}

// ---- voicing ----

/** The tonic in the exercise's register: C3 plus the key's pitch class, as in the other exercises. */
export const TONIC_MIDI = 48;
// like a pad under a song: the root in the bass, E2 to E3, and three close voices from G3 to E5
export const BASS_RANGE = [40, 52] as const;
const UPPER_RANGE = [55, 76] as const;

/** Every place of pitch class `p` between two MIDI notes, in semitones from do. */
export function placesOf(p: number, [lo, hi]: readonly [number, number], tonicPc: number): number[] {
  const out: number[] = [];
  for (let m = lo; m <= hi; m++) if (pc(m - TONIC_MIDI - tonicPc) === pc(p)) out.push(m - TONIC_MIDI - tonicPc);
  return out;
}

export const nearestTo = (xs: readonly number[], to: number) => xs.reduce((a, b) => (Math.abs(b - to) < Math.abs(a - to) ? b : a));

/** Two voices that move together in octaves or fifths: they stop sounding like two. */
export function parallel(a: number, b: number, a2: number, b2: number): boolean {
  if (a === a2 || b === b2) return false;
  const iv = pc(b - a);
  return (iv === 0 || iv === 7) && iv === pc(b2 - a2) && Math.sign(a2 - a) === Math.sign(b2 - b);
}

/** One chord, bass first, as near as it lies to the chord before it (anywhere when there is none). */
export function voiceChord(mode: Mode, root: number, tonicPc: number, prev?: readonly number[]): number[] {
  const at = TONIC_MIDI + tonicPc;
  const basses = placesOf(root, BASS_RANGE, tonicPc);
  const uppers = voicings(tonesOf(mode, root), UPPER_RANGE[0] - at, UPPER_RANGE[1] - at);
  if (!prev) return [pick(basses), ...pick(uppers)];
  const bass = nearestTo(basses, prev[0]);
  const costs = uppers.map((v) => moveCost(v, prev.slice(1)) + 4 * v.filter((x, i) => parallel(prev[0], prev[i + 1], bass, x)).length + 2 * Math.random());
  return [bass, ...uppers[costs.indexOf(Math.min(...costs))]];
}

export function voiceProgression(mode: Mode, roots: readonly number[], tonicPc: number): number[][] {
  const out: number[][] = [];
  for (const root of roots) out.push(voiceChord(mode, root, tonicPc, out[out.length - 1]));
  return out;
}

/**
 * What a chord does in the key: rest (T), leave home (S), or pull back to it (D). Shown as a tint on
 * the answer buttons and the chart, since chords of one family are the ones that get confused.
 */
export type Family = 'T' | 'S' | 'D';
const FAMILY: Record<Mode, Record<number, Family>> = {
  major: { 0: 'T', 2: 'S', 4: 'T', 5: 'S', 7: 'D', 9: 'T' },
  minor: { 0: 'T', 3: 'T', 5: 'S', 7: 'D', 8: 'S', 10: 'D' },
};
export const familyOf = (mode: Mode, root: number): Family => FAMILY[mode][root] ?? 'T';

/** The chords as they are played in a question, `step` seconds apart, the last one held longer. */
export function progressionEvents(voiced: readonly number[][], step: number, from = 0): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = [];
  voiced.forEach((notes, i) => {
    const dur = i === voiced.length - 1 ? step * 1.3 : step * 0.97;
    notes.forEach((semi, k) => events.push({ semi, t: from + i * step, dur, vel: k === 0 ? 0.55 : 0.4 }));
  });
  return { events, length: from + (voiced.length + 0.3) * step };
}

/** The bass line alone: the hint, and 베이스만. */
export function bassEvents(voiced: readonly number[][], step: number, from = 0): { events: NoteEvent[]; length: number } {
  const events = voiced.map((notes, i) => ({ semi: notes[0], t: from + i * step, dur: step * (i === voiced.length - 1 ? 1.2 : 0.95), vel: 0.75 }));
  return { events, length: from + (voiced.length + 0.2) * step };
}
