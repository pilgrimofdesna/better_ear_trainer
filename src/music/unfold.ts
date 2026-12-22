// 풀어 듣기 (since v0.14): the chords of a question unpacked into a piano texture.
//
// Why it exists: this is the user's goal, shown on the chords they have just named. They hear a
// pad harmony as one mass and want to play it as broken chords and as two lines against each
// other. So after the answer the same progression is played that way at the piano, a new
// setting every time it is asked for, and it always walks home to I. The answer trains the ear;
// this shows the hands what the answer is good for. Nothing of it sounds before the answer.
//
// Two textures:
// - broken: open tenths in the left hand; the pad's own top voice becomes the tune, with
//   passing notes between;
// - duet: two single lines, written the way first-year counterpoint is. A bass that walks
//   between the roots is chosen first, then the best upper line over it by dynamic programming:
//   chord tones on the strong beats, mostly steps, thirds and sixths rather than octaves and
//   fifths, contrary motion, no parallels, and a leading tone that resolves. Weak beats are
//   filled with passing and neighbour notes. A little chance in the costs makes each one new.
import type { NoteEvent } from './context';
import { type Mode, SCALES, pc, uniform } from './theory';
import { TONIC_MIDI, nearestTo, parallel, placesOf, tonesOf } from './progression';

export type Texture = 'broken' | 'duet';
export type Part = 'bass' | 'upper';
export interface PartNote extends NoteEvent {
  part: Part;
}
export interface Unfolding {
  texture: Texture;
  events: PartNote[]; // in the order they sound
  chords: { root: number; t: number; end: number; tail: boolean }[]; // tail: added on the way home
  length: number;
}

interface Bar {
  root: number;
  beats: number;
  tail: boolean;
}
type Line = [semi: number, beats: number][];

/** The chords that lead from the last one back to I. */
const HOME: Record<Mode, Record<number, number[]>> = {
  major: { 0: [], 2: [7, 0], 4: [5, 0], 5: [0], 7: [0], 9: [7, 0] },
  minor: { 0: [], 3: [7, 0], 5: [0], 7: [0], 8: [7, 0], 10: [0] },
};

function barsOf(mode: Mode, roots: readonly number[]): Bar[] {
  const tail = HOME[mode][roots[roots.length - 1]] ?? [0];
  return [...roots.map((root) => ({ root, beats: 4, tail: false })), ...tail.map((root, i) => ({ root, beats: i === tail.length - 1 ? 4 : 2, tail: true }))];
}

const BASS = [36, 50] as const; // C2 to D3
const TUNE = [60, 80] as const; // C4 to G♯5
const range = ([lo, hi]: readonly [number, number], tonicPc: number) => [lo - TONIC_MIDI - tonicPc, hi - TONIC_MIDI - tonicPc] as const;

/** The scale over a chord: V in minor has the leading tone. */
const scaleOver = (mode: Mode, root: number) => (mode === 'minor' && root === 7 ? [0, 2, 3, 5, 7, 8, 11] : SCALES[mode]);

/** Scale tones on the way from one note to another, neither end included. */
export function stepsBetween(a: number, b: number, mode: Mode, root: number): number[] {
  const scale = scaleOver(mode, root);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  let out: number[] = [];
  for (let x = lo + 1; x < hi; x++) if (scale.includes(pc(x))) out.push(x);
  // next to the leading tone the 6th of minor is raised too: no augmented second in a line
  if (mode === 'minor' && [lo, ...out, hi].some((x) => pc(x) === 11)) out = out.map((x) => (pc(x) === 8 ? x + 1 : x));
  return a < b ? out : out.reverse();
}

/** The next scale tone above (+1) or below (-1). */
function neighbour(x: number, dir: 1 | -1, mode: Mode, root: number): number {
  const near = stepsBetween(x, x + dir * 5, mode, root);
  return near[0] ?? x + dir * 2;
}

function weighted<T>(options: [T, number][]): T {
  let r = Math.random() * options.reduce((s, [, w]) => s + w, 0);
  for (const [o, w] of options) {
    r -= w;
    if (r <= 0) return o;
  }
  return options[options.length - 1][0];
}

function rootLine(bars: Bar[], tonicPc: number): number[] {
  const out: number[] = [];
  for (const { root } of bars) {
    const at = placesOf(root, BASS, tonicPc);
    const prev = out[out.length - 1];
    out.push(prev === undefined ? at[Math.floor(Math.random() * at.length)] : nearestTo(at, prev));
  }
  return out;
}

// ---- broken chords ----

/** Notes of the left hand above its root; `t` stands for the chord's third, an octave up. */
const FIGURES: (0 | 7 | 12 | 't' | 19)[][] = [
  [0, 7, 12, 't', 19, 't', 12, 7],
  [0, 7, 't', 7, 12, 7, 't', 7],
  [0, 7, 't', 19, 't', 7], // six to the bar
];

function broken(mode: Mode, bars: Bar[], tonicPc: number, tops: readonly number[]): Record<Part, Line[]> {
  const roots = rootLine(bars, tonicPc);
  const tune: number[] = [];
  bars.forEach((bar, i) => {
    const prev = tune[i - 1];
    if (i < tops.length) return tune.push(tops[i]);
    const last = i === bars.length - 1;
    const tones = tonesOf(mode, bar.root).slice(0, last ? 2 : 3);
    const at = tones.flatMap((p) => placesOf(p, TUNE, tonicPc));
    // ti goes up to do; otherwise the nearest tone that moves
    return tune.push(pc(prev) === 11 && at.includes(prev + 1) ? prev + 1 : nearestTo(at.filter((x) => x !== prev), prev));
  });
  const figure = FIGURES[Math.floor(Math.random() * FIGURES.length)];
  const bass: Line[] = [];
  const upper: Line[] = [];
  bars.forEach((bar, i) => {
    const third = 12 + tonesOf(mode, bar.root)[1] - tonesOf(mode, bar.root)[0];
    const last = i === bars.length - 1;
    const step = 4 / figure.length;
    const notes = last ? ([0, 7, 12, 't'] as const) : figure.slice(0, Math.round(bar.beats / step));
    bass.push(
      notes.map((f, k) => {
        const x = roots[i] + (f === 't' ? third : f);
        return [x > tune[i] - 3 ? x - 12 : x, last && k === notes.length - 1 ? bar.beats - k * step : step];
      }),
    );
    if (last) return upper.push([[tune[i], bar.beats]]);
    const [x, y] = [tune[i], tune[i + 1]];
    const mid = stepsBetween(x, y, mode, bar.root);
    const lead = bar.beats === 4 ? 3 : 1;
    if (mid.length === 1) return upper.push([[x, lead], [mid[0], bar.beats - lead]]);
    if (mid.length === 2) return upper.push([[x, bar.beats - 1], [mid[0], 0.5], [mid[1], 0.5]]);
    // a step or the same note: hold it, or turn round it first
    if (mid.length === 0 && bar.beats === 4 && Math.random() < 0.6) {
      const n = neighbour(x, y > x ? -1 : 1, mode, bar.root);
      return upper.push([[x, 2.5], [n, 0.5], [x, 1]]);
    }
    return upper.push([[x, bar.beats]]);
  });
  return { bass, upper };
}

// ---- two lines ----

function bassFigure(b: number, next: number | undefined, mode: Mode, bar: Bar, floor: number): Line {
  if (next === undefined || bar.beats < 4) return [[b, bar.beats]];
  const [r, t] = tonesOf(mode, bar.root);
  const third = b + t - r;
  const mid = stepsBetween(b, next, mode, bar.root);
  const options: [Line, number][] = [[[[b, 4]], 0.7]];
  if (mid.length === 1) options.push([[[b, 3], [mid[0], 1]], 4]);
  if (mid.length === 2) options.push([[[b, 2], [mid[0], 1], [mid[1], 1]], 4]);
  if (mid.length === 3) options.push([[[b, 1], [mid[0], 1], [mid[1], 1], [mid[2], 1]], 3]);
  if (mid.length === 0 && b - 5 >= floor) options.push([[[b, 2], [b - 5, 2]], 1.5]);
  if (Math.abs(next - third) >= 1 && Math.abs(next - third) <= 2) options.push([[[b, 2], [third, 2]], 3]);
  return weighted(options);
}

interface Strong {
  bar: number;
  bass: number; // sounding in the bass on this beat
  third: number; // pitch class of the chord's third
  second: boolean; // the bar's third beat
}

const LEAP = [1.3, 0, 0, 0.2, 0.2, 0.9, 5, 1.6, 2.8, 2.8, 6, 6, 3];

/** The upper notes on the strong beats: the cheapest path through the chord tones. */
function upperLine(mode: Mode, bars: Bar[], strong: Strong[], tonicPc: number): number[] {
  const [lo, hi] = range(TUNE, tonicPc);
  const centre = 69.5 - TONIC_MIDI - tonicPc;
  const last = strong.length - 1;
  const alone = (x: number, k: number) => {
    const s = strong[k];
    const iv = pc(x - s.bass);
    let c = 0.015 * (x - centre) ** 2 + Math.random();
    if (k === last) return c + (pc(x) === 7 ? 1.5 : 0);
    if (iv === 0) c += 0.9;
    else if (iv === 7) c += 0.5;
    else if (iv === 5) c += 0.8;
    else if (![3, 4, 8, 9].includes(iv)) c += 1.5;
    if (pc(x) === 11 && pc(s.bass) === 11) c += 5; // never two leading tones
    return c;
  };
  const move = (y: number, x: number, k: number) => {
    const [a, b] = [strong[k - 1], strong[k]];
    const d = Math.abs(x - y);
    let c = d > 12 ? 9 : LEAP[d];
    if (parallel(a.bass, y, b.bass, x)) c += 9;
    const both = Math.sign(x - y) * Math.sign(b.bass - a.bass);
    if (both < 0) c -= 0.4;
    if (both > 0 && d > 2 && [0, 7].includes(pc(x - b.bass))) c += 1.5;
    if (pc(y) === 11 && bars[a.bar].root === 7 && b.bar !== a.bar && x !== y + 1) c += 4;
    // the two notes of a bar should say what the chord is
    if (b.second && ![pc(x), pc(y), pc(a.bass), pc(b.bass)].includes(b.third)) c += 2;
    return c;
  };
  const tonesAt = (k: number) => {
    const tones = tonesOf(mode, bars[strong[k].bar].root).map(pc);
    const out: number[] = [];
    for (let x = lo; x <= hi; x++) if (tones.includes(pc(x))) out.push(x);
    return out;
  };
  let front = tonesAt(0).map((x) => ({ x, cost: alone(x, 0), path: [x] }));
  for (let k = 1; k < strong.length; k++) {
    front = tonesAt(k).map((x) => {
      const own = alone(x, k);
      const best = front.map((f) => ({ f, cost: f.cost + move(f.x, x, k) })).reduce((a, b) => (b.cost < a.cost ? b : a));
      return { x, cost: best.cost + own, path: [...best.f.path, x] };
    });
  }
  return front.reduce((a, b) => (b.cost < a.cost ? b : a)).path;
}

/** From strong-beat note `x` to the next one `y`, two beats later. `busy`: the bass moves meanwhile. */
function between(x: number, y: number, mode: Mode, root: number, busy: boolean): Line {
  const mid = stepsBetween(x, y, mode, root);
  if (mid.length === 1) return [[x, 1], [mid[0], 1]];
  if (mid.length === 2) return Math.random() < 0.7 ? [[x, 1], [mid[0], 0.5], [mid[1], 0.5]] : [[x, 1.5], [mid[1], 0.5]];
  if (x === y) return [[x, 1], [neighbour(x, Math.random() < 0.5 ? 1 : -1, mode, root), 1]];
  if (!mid.length && !(busy && Math.random() < 0.7)) return [[x, 1], [neighbour(x, y > x ? -1 : 1, mode, root), 0.5], [x, 0.5]];
  const inside = tonesOf(mode, root).map(pc);
  const stop = mid.find((m) => inside.includes(pc(m)));
  return mid.length > 2 && stop !== undefined ? [[x, 1], [stop, 1]] : [[x, 2]];
}

const soundingAt = (line: Line, beat: number) => {
  let t = 0;
  for (const [semi, beats] of line) {
    if (beat < t + beats - 1e-9) return semi;
    t += beats;
  }
  return line[line.length - 1][0];
};

function duet(mode: Mode, bars: Bar[], tonicPc: number): Record<Part, Line[]> {
  const roots = rootLine(bars, tonicPc);
  const [floor] = range(BASS, tonicPc);
  const bass = bars.map((bar, i) => bassFigure(roots[i], roots[i + 1], mode, bar, floor));
  const strong: Strong[] = bars.flatMap((bar, i) => {
    const third = pc(tonesOf(mode, bar.root)[1]);
    const beats = bar.beats === 4 && i < bars.length - 1 ? [0, 2] : [0];
    return beats.map((b) => ({ bar: i, bass: soundingAt(bass[i], b), third, second: b === 2 }));
  });
  const line = upperLine(mode, bars, strong, tonicPc);
  const upper: Line[] = bars.map(() => []);
  strong.forEach((s, k) => {
    const bar = bars[s.bar];
    if (k === strong.length - 1) return upper[s.bar].push([line[k], bar.beats]);
    const from = s.second ? 2 : 0;
    const busy = soundingAt(bass[s.bar], from) !== soundingAt(bass[s.bar], from + 1) || soundingAt(bass[s.bar], from) !== soundingAt(bass[s.bar], from + 1.5);
    const fill = between(line[k], line[k + 1], mode, bar.root, busy);
    // a weak note that rubs a semitone against the bass is left out
    let t = from;
    const rubs = fill.some(([x, beats], j) => {
      const iv = pc(x - soundingAt(bass[s.bar], t));
      t += beats;
      return j > 0 && (iv === 1 || iv === 11 || (busy && iv === 2));
    });
    return upper[s.bar].push(...(rubs ? ([[line[k], 2]] as Line) : fill));
  });
  return { bass, upper };
}

// ---- performance ----

/**
 * The progression as a piano texture. `tops` is the top voice of the chords as they were
 * heard: the broken setting keeps it, so the tune is recognisably the same harmony.
 */
export function unfold(mode: Mode, roots: readonly number[], tonicPc: number, tops: readonly number[], texture: Texture): Unfolding {
  const bars = barsOf(mode, roots);
  const parts = texture === 'duet' ? duet(mode, bars, tonicPc) : broken(mode, bars, tonicPc, tops);
  const beat = texture === 'duet' ? uniform(0.46, 0.53) : uniform(0.42, 0.48);
  const total = bars.reduce((s, b) => s + b.beats, 0);
  const finalAt = total - bars[bars.length - 1].beats;
  // slows down a little into the last chord, as a player would
  const clock = (b: number) => beat * (b + 0.13 * Math.max(0, Math.min(b, finalAt) - (finalAt - 2)));
  const swell = (b: number) => 0.92 + 0.12 * Math.sin((Math.PI * b) / total);
  const events: PartNote[] = [];
  const chords: Unfolding['chords'] = [];
  let from = 0;
  bars.forEach((bar, i) => {
    const end = from + bar.beats;
    chords.push({ root: bar.root, t: clock(from), end: clock(end), tail: bar.tail });
    for (const part of ['bass', 'upper'] as const) {
      let b = from;
      for (const [semi, beats] of parts[part][i]) {
        const strong = b === from || b - from === 2;
        // broken chords ring until the harmony changes, as with the pedal down
        const until = texture === 'broken' && part === 'bass' ? end : b + beats;
        const vel = part === 'upper' ? (strong ? 0.72 : 0.6) : texture === 'duet' ? (strong ? 0.66 : 0.56) : b === from ? 0.6 : 0.42;
        const t = clock(b) + (strong ? 0 : uniform(0, 0.012));
        events.push({ semi, t, dur: clock(until) - t + (part === 'upper' ? 0.03 : 0), vel: vel * swell(b), part });
        b += beats;
      }
    }
    from = end;
  });
  events.sort((a, b) => a.t - b.t);
  return { texture, events, chords, length: clock(total) };
}

export const TEXTURE_NAMES: Record<Texture, string> = {
  broken: '펼침화음: 벌린 왼손 위로 윗소리가 선율이 돼요',
  duet: '두 성부: 걷는 베이스 위에 제2선율이 붙어요',
};
