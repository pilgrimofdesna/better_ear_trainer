import { describe, expect, it } from 'vitest';
import { type Mode, SCALES, pc } from './theory';
import {
  BASS_RANGE,
  FUNCTIONS,
  TONIC_MIDI,
  bassEvents,
  canFollow,
  columnOf,
  keyStaysClear,
  makeProgression,
  movesIn,
  numeralOf,
  parallel,
  progressionEvents,
  rootsIn,
  tonesOf,
  voiceProgression,
  type ChordSet,
} from './progression';
import { stepsBetween, unfold, type PartNote, type Texture, type Unfolding } from './unfold';

const MODES: Mode[] = ['major', 'minor'];
const SETS: ChordSet[] = ['three', 'four', 'six'];
const any = (n: number) => Math.floor(Math.random() * n);

describe('chord functions', () => {
  it('are the triads of the key, spelt by hand', () => {
    const spelt = (mode: Mode) => FUNCTIONS[mode].map((f) => `${f.numeral} ${tonesOf(mode, f.root).map(pc).join(' ')}`);
    expect(spelt('major')).toEqual(['I 0 4 7', 'ii 2 5 9', 'iii 4 7 11', 'IV 5 9 0', 'V 7 11 2', 'vi 9 0 4']);
    // the V of the harmonic minor, with the leading tone
    expect(spelt('minor')).toEqual(['i 0 3 7', 'III 3 7 10', 'iv 5 8 0', 'V 7 11 2', 'VI 8 0 3', 'VII 10 2 5']);
  });

  it('every chord has a button of its own, under its scale degree', () => {
    for (const mode of MODES) {
      const columns = FUNCTIONS[mode].map((f) => columnOf(mode, f.root));
      expect(new Set(columns).size).toBe(columns.length);
      for (const c of columns) expect(c).toBeGreaterThanOrEqual(0);
    }
  });

  it('the sets grow from I IV V', () => {
    const names = (set: ChordSet, mode: Mode) => rootsIn(set, mode).map((r) => numeralOf(mode, r)).join(' ');
    expect(SETS.map((s) => names(s, 'major'))).toEqual(['I IV V', 'I IV V vi', 'I ii iii IV V vi']);
    expect(SETS.map((s) => names(s, 'minor'))).toEqual(['i iv V', 'i iv V VI', 'i III iv V VI VII']);
  });
});

describe('progressions', () => {
  it('stay in the set, move as chords do in songs, and never leave do', () => {
    for (const mode of MODES)
      for (const set of SETS)
        for (const length of [1, 2, 3, 4]) {
          const pool = rootsIn(set, mode);
          for (let i = 0; i < 150; i++) {
            const p = makeProgression(mode, length, pool);
            expect(p).toHaveLength(length);
            for (const r of p) expect(pool).toContain(r);
            for (let k = 1; k < p.length; k++) expect(canFollow(mode, p[k - 1], p[k])).toBe(true);
            expect(keyStaysClear(mode, p)).toBe(true);
          }
        }
  });

  it('what would move do is told apart', () => {
    expect(keyStaysClear('major', [9, 4, 9])).toBe(false); // vi iii vi settles on vi
    expect(keyStaysClear('major', [9, 5, 7])).toBe(true);
    expect(keyStaysClear('minor', [10, 3])).toBe(false); // VII III is V I of the relative major
    expect(keyStaysClear('minor', [3, 10, 0])).toBe(true);
  });

  it('hold the chord that is wanted, and are not the last question over again', () => {
    for (const mode of MODES)
      for (const set of SETS)
        for (const length of [1, 2, 3, 4]) {
          const pool = rootsIn(set, mode);
          let last: number[] | null = null;
          for (let i = 0; i < 60; i++) {
            const want = pool[any(pool.length)];
            const p = makeProgression(mode, length, pool, { want, avoid: last });
            expect(p).toContain(want);
            if (length > 1) expect(p).not.toEqual(last);
            last = p;
          }
        }
  });

  it('lists every move a question may contain', () => {
    expect(movesIn('major', [0, 5, 7])).toEqual([[0, 5], [0, 7], [5, 0], [5, 7], [7, 0], [7, 5]]);
  });
});

describe('voicing', () => {
  it('puts the root in the bass and the whole chord above it, in the middle of the piano', () => {
    for (const mode of MODES)
      for (let tonicPc = 0; tonicPc < 12; tonicPc++) {
        const roots = makeProgression(mode, 4, rootsIn('six', mode));
        voiceProgression(mode, roots, tonicPc).forEach((notes, i) => {
          const [bass, ...upper] = notes;
          const midi = (x: number) => x + TONIC_MIDI + tonicPc;
          expect(pc(bass)).toBe(roots[i]);
          expect(midi(bass)).toBeGreaterThanOrEqual(BASS_RANGE[0]);
          expect(midi(bass)).toBeLessThanOrEqual(BASS_RANGE[1]);
          expect(new Set(upper.map(pc))).toEqual(new Set(tonesOf(mode, roots[i]).map(pc)));
          expect(upper).toEqual([...upper].sort((a, b) => a - b));
          expect(Math.min(...upper)).toBeGreaterThan(bass);
          for (const x of upper) {
            expect(midi(x)).toBeGreaterThanOrEqual(55);
            expect(midi(x)).toBeLessThanOrEqual(76);
          }
        });
      }
  });

  it('leads the upper voices by small steps', () => {
    let moved = 0;
    let voices = 0;
    for (let i = 0; i < 200; i++) {
      const mode = MODES[i % 2];
      const v = voiceProgression(mode, makeProgression(mode, 4, rootsIn('six', mode)), any(12));
      for (let k = 1; k < v.length; k++)
        for (let j = 1; j < 4; j++) {
          moved += Math.abs(v[k][j] - v[k - 1][j]);
          voices++;
        }
    }
    expect(moved / voices).toBeLessThan(2.6); // semitones a voice, on average
  });

  it('tells parallel octaves and fifths from other movement', () => {
    expect(parallel(0, 7, 2, 9)).toBe(true); // fifth to fifth, both up
    expect(parallel(0, 12, 5, 17)).toBe(true);
    expect(parallel(0, 7, 2, 11)).toBe(false); // fifth to sixth
    expect(parallel(0, 7, 0, 7)).toBe(false); // nothing moves
    expect(parallel(0, 19, 5, 12)).toBe(false); // contrary
  });

  it('plays the chords one step apart, the last one longer; the bass line is their lowest notes', () => {
    const voiced = voiceProgression('major', [0, 5, 7], 0);
    const { events, length } = progressionEvents(voiced, 1.5, 0.2);
    expect(events).toHaveLength(12);
    expect([...new Set(events.map((e) => +e.t.toFixed(3)))]).toEqual([0.2, 1.7, 3.2]);
    expect(length).toBeCloseTo(0.2 + 3.3 * 1.5);
    expect(Math.max(...events.map((e) => e.t + e.dur))).toBeLessThanOrEqual(length + 1e-9);
    expect(bassEvents(voiced, 1.5).events.map((e) => e.semi)).toEqual(voiced.map((v) => v[0]));
  });
});

describe('unfolding', () => {
  interface Made {
    mode: Mode;
    roots: number[];
    tonicPc: number;
    tops: number[];
    u: Unfolding;
  }
  const make = (texture: Texture, n: number): Made[] =>
    Array.from({ length: n }, (_, i) => {
      const mode = MODES[i % 2];
      const roots = makeProgression(mode, 1 + (i % 4), rootsIn(SETS[i % 3], mode));
      const tonicPc = i % 12;
      const tops = voiceProgression(mode, roots, tonicPc).map((v) => Math.max(...v));
      return { mode, roots, tonicPc, tops, u: unfold(mode, roots, tonicPc, tops, texture) };
    });
  const part = (u: Unfolding, p: PartNote['part']) => u.events.filter((e) => e.part === p);
  const rootAt = (u: Unfolding, t: number) => u.chords.find((c) => t >= c.t - 1e-6 && t < c.end - 0.02)!.root;
  /** The scale over a chord, and in minor also the raised sixth that goes with a leading tone. */
  const allowed = (mode: Mode, root: number) => new Set([...SCALES[mode], ...tonesOf(mode, root).map(pc), ...(mode === 'minor' ? [9, 11] : [])]);

  it('keeps the chords of the question and walks home to I', () => {
    for (const texture of ['broken', 'duet'] as const)
      for (const { roots, u } of make(texture, 60)) {
        expect(u.chords.filter((c) => !c.tail).map((c) => c.root)).toEqual(roots);
        expect(u.chords[u.chords.length - 1].root).toBe(0);
        expect(u.chords.filter((c) => c.tail).length).toBeLessThanOrEqual(2);
      }
  });

  it('is playable: notes in order, none empty, all over when it ends', () => {
    for (const texture of ['broken', 'duet'] as const)
      for (const { u } of make(texture, 60)) {
        for (let i = 1; i < u.events.length; i++) expect(u.events[i].t).toBeGreaterThanOrEqual(u.events[i - 1].t);
        for (const e of u.events) {
          expect(e.dur).toBeGreaterThan(0.05);
          expect(e.vel).toBeGreaterThan(0);
          expect(e.vel).toBeLessThanOrEqual(1);
          expect(e.t + e.dur).toBeLessThan(u.length + 0.1);
        }
        expect(u.length).toBeLessThan(15);
      }
  });

  it('uses the notes of the key, and starts every chord on its root', () => {
    for (const texture of ['broken', 'duet'] as const)
      for (const { mode, u } of make(texture, 80)) {
        for (const e of u.events) expect(allowed(mode, rootAt(u, e.t + 0.015)).has(pc(e.semi))).toBe(true);
        for (const c of u.chords) expect(pc(part(u, 'bass').find((e) => Math.abs(e.t - c.t) < 1e-6)!.semi)).toBe(pc(c.root));
      }
  });

  it('broken: the top voice of the pad is the tune, over an open left hand', () => {
    for (const { tops, u } of make('broken', 60)) {
      u.chords.slice(0, tops.length).forEach((c, i) => expect(part(u, 'upper').find((e) => Math.abs(e.t - c.t) < 1e-6)!.semi).toBe(tops[i]));
      const widest = u.chords.map((c) => {
        const left = part(u, 'bass').filter((e) => e.t >= c.t - 1e-6 && e.t < c.end - 0.02).map((e) => e.semi);
        return Math.max(...left) - Math.min(...left);
      });
      expect(Math.max(...widest)).toBeGreaterThanOrEqual(12);
    }
  });

  it('duet: two lines that never cross, with chord tones on the strong beats', () => {
    for (const { mode, u } of make('duet', 120)) {
      const [bass, upper] = [part(u, 'bass'), part(u, 'upper')];
      for (const e of upper) {
        const under = bass.filter((b) => b.t <= e.t + 0.02 && b.t + b.dur > e.t + 0.02);
        for (const b of under) expect(e.semi).toBeGreaterThan(b.semi);
      }
      for (const c of u.chords) {
        const first = upper.find((e) => Math.abs(e.t - c.t) < 1e-6)!;
        expect(tonesOf(mode, c.root).map(pc)).toContain(pc(first.semi));
      }
    }
  });

  it('duet: hardly ever moves in parallel octaves or fifths, and mostly by step', () => {
    let pairs = 0;
    let bad = 0;
    let steps = 0;
    let moves = 0;
    for (const { u } of make('duet', 300)) {
      const at = (p: PartNote['part'], t: number) => part(u, p).find((e) => Math.abs(e.t - t) < 1e-6)!.semi;
      for (let i = 1; i < u.chords.length; i++) {
        const [a, b] = [u.chords[i - 1].t, u.chords[i].t];
        pairs++;
        if (parallel(at('bass', a), at('upper', a), at('bass', b), at('upper', b))) bad++;
      }
      const line = part(u, 'upper').map((e) => e.semi);
      for (let i = 1; i < line.length; i++) {
        moves++;
        if (Math.abs(line[i] - line[i - 1]) <= 2) steps++;
      }
    }
    expect(bad / pairs).toBeLessThan(0.1);
    expect(steps / moves).toBeGreaterThan(0.6);
  });

  it('fills steps from the scale, without the gap between ♭6 and 7 in minor', () => {
    expect(stepsBetween(0, 5, 'major', 0)).toEqual([2, 4]);
    expect(stepsBetween(7, 4, 'major', 0)).toEqual([5]);
    expect(stepsBetween(7, 11, 'minor', 7)).toEqual([9]); // 5 ♮6 7, not 5 ♭6 7
    expect(stepsBetween(8, 5, 'minor', 5)).toEqual([7]);
  });
});
