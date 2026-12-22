import { describe, expect, it } from 'vitest';
import {
  CHORD_NAMES,
  CHORD_TONES,
  INVERSION_NAMES,
  PULL_NAMES,
  QUALITIES,
  ROLL_STEP,
  SHAPE_NAMES,
  STACK,
  answerButtons,
  answerFor,
  chordEvents,
  describeChord,
  formula,
  formulaFromBass,
  inversionsOf,
  isSus,
  qualitiesOf,
  resolutionOf,
  separateEvents,
  shownName,
  soundOf,
  soundingShape,
  stackFromBass,
  susNear,
  voicing,
  type ChordAnswer,
  type Quality,
  type Shape,
} from './chords';

// The textbook definition of each triad, written out here on its own: the two intervals
// stacked on the root, in semitones. Every expectation below is worked out from this table
// (or from a chord spelt by hand), never from the module's own tables.
const M2 = 2;
const m3 = 3;
const M3 = 4;
const P4 = 5;
const BUILT: Record<Quality, readonly [number, number]> = {
  maj: [M3, m3],
  min: [m3, M3],
  dim: [m3, m3],
  aug: [M3, M3],
  sus4: [P4, M2],
  sus2: [M2, P4],
};
const ALL: Quality[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];
const INTERVAL_KO: Record<number, string> = { [M2]: '장2도', [m3]: '단3도', [M3]: '장3도', [P4]: '완전4도' };
// how a chord tone is spelt from the root: thirds and fifths by their size, the sus tones as 2 and 4
const SPELT: Record<number, string> = { 0: '1', 2: '2', 3: '♭3', 4: '3', 5: '4', 6: '♭5', 7: '5', 8: '♯5' };

const rootPosition = (q: Quality) => [0, BUILT[q][0], BUILT[q][0] + BUILT[q][1]];
const pc = (x: number) => ((x % 12) + 12) % 12;
const pcSet = (notes: number[]) => [...new Set(notes.map(pc))].sort((a, b) => a - b);
/** Intervals above the lowest note: all the ear gets when there is no key around the chord. */
const aboveBass = (notes: number[]) => notes.slice(1).map((n) => n - notes[0]);
/** The root-position chord with these intervals above the bass, if there is one. */
const heardAs = (notes: number[]): Quality | null => ALL.find((q) => aboveBass(rootPosition(q)).join() === aboveBass(notes).join()) ?? null;

/** Every non-empty set of qualities, in the canonical order. */
const POOLS: Quality[][] = Array.from({ length: 63 }, (_, k) => ALL.filter((_q, i) => (k + 1) & (1 << i)));

describe('triads', () => {
  it('are the textbook chords, root first', () => {
    expect([...QUALITIES]).toEqual(ALL);
    for (const q of ALL) expect([...CHORD_TONES[q]], q).toEqual(rootPosition(q));
    expect(ALL.filter(isSus)).toEqual(['sus4', 'sus2']);
  });

  it('every quality in every inversion keeps its three pitch classes, in close position', () => {
    for (const q of ALL) {
      const root = rootPosition(q);
      for (const inv of [0, 1, 2]) {
        const v = voicing(q, inv);
        expect(v, `${q} inversion ${inv}`).toHaveLength(3);
        expect(v[0]).toBeLessThan(v[1]);
        expect(v[1]).toBeLessThan(v[2]);
        expect(v[2] - v[0]).toBeLessThanOrEqual(12);
        expect(pcSet(v)).toEqual(pcSet(root));
        // the inversion number names the chord tone in the bass; the others follow in chord order
        expect(v.map(pc)).toEqual([0, 1, 2].map((k) => pc(root[(inv + k) % 3])));
      }
      expect(voicing(q)).toEqual(root);
      expect(voicing(q, 0)).toEqual(root);
      // first inversion: the root on top; second: the top chord tone under the root, so the register stays put
      expect(voicing(q, 1)[2]).toBe(12);
      expect(voicing(q, 2)[1]).toBe(0);
      expect(voicing(q, 2)[0]).toBe(root[2] - 12);
    }
    // by hand on C: E G C, G C E, G♭ C E♭, D G C
    expect(voicing('maj', 1)).toEqual([4, 7, 12]);
    expect(voicing('maj', 2)).toEqual([-5, 0, 4]);
    expect(voicing('dim', 2)).toEqual([-6, 0, 3]);
    expect(voicing('sus2', 1)).toEqual([2, 7, 12]);
  });

  it('all eighteen voicings, spelt by hand on C', () => {
    const byHand: Record<Quality, number[][]> = {
      maj: [[0, 4, 7], [4, 7, 12], [-5, 0, 4]], // C E G · E G C · G C E
      min: [[0, 3, 7], [3, 7, 12], [-5, 0, 3]], // C E♭ G · E♭ G C · G C E♭
      dim: [[0, 3, 6], [3, 6, 12], [-6, 0, 3]], // C E♭ G♭ · E♭ G♭ C · G♭ C E♭
      aug: [[0, 4, 8], [4, 8, 12], [-4, 0, 4]], // C E G♯ · E G♯ C · G♯ C E
      sus4: [[0, 5, 7], [5, 7, 12], [-5, 0, 5]], // C F G · F G C · G C F
      sus2: [[0, 2, 7], [2, 7, 12], [-5, 0, 2]], // C D G · D G C · G C D
    };
    for (const q of ALL) expect([0, 1, 2].map((inv) => voicing(q, inv)), q).toEqual(byHand[q]);
    // a number outside 0..2 names the same inversion three steps away
    expect(voicing('min', 4)).toEqual([3, 7, 12]);
    expect(voicing('sus4', -1)).toEqual([-5, 0, 5]);
    expect(voicing('dim', -2)).toEqual([3, 6, 12]);
  });

  it('inversion numbers outside 0..2 wrap', () => {
    for (const q of ALL) {
      for (const [given, same] of [
        [3, 0],
        [4, 1],
        [5, 2],
        [6, 0],
        [-1, 2],
        [-2, 1],
        [-3, 0],
        [-4, 2],
      ]) {
        expect(voicing(q, given), `${q} inversion ${given}`).toEqual(voicing(q, same));
      }
    }
  });

  it('hands out a fresh list each time', () => {
    const v = voicing('maj');
    v[0] = 99;
    v.push(100);
    expect(voicing('maj')).toEqual([0, 4, 7]);
    expect([...CHORD_TONES.maj]).toEqual([0, 4, 7]);
  });
});

describe('inversions that are a different thing to hear', () => {
  it('an augmented triad has one: turned over it is the same stack of major thirds', () => {
    for (const inv of [0, 1, 2]) expect(aboveBass(voicing('aug', inv))).toEqual([M3, M3 + M3]);
    expect(inversionsOf('aug', false)).toEqual([0]);
    expect(inversionsOf('aug', true)).toEqual([0]);
  });

  it('sus chords stay in root position once sus4 and sus2 are answered apart', () => {
    // Csus2 (C D G) and Gsus4 (G C D) are the same three notes
    expect(pcSet(rootPosition('sus2'))).toEqual(pcSet(rootPosition('sus4').map((x) => x + 7)));
    expect(inversionsOf('sus4', true)).toEqual([0]);
    expect(inversionsOf('sus2', true)).toEqual([0]);
    expect(inversionsOf('sus4', false)).toEqual([0, 1, 2]);
    expect(inversionsOf('sus2', false)).toEqual([0, 1, 2]);
  });

  it('Maj, min and dim have all three either way', () => {
    for (const q of ['maj', 'min', 'dim'] as const) {
      expect(inversionsOf(q, false)).toEqual([0, 1, 2]);
      expect(inversionsOf(q, true)).toEqual([0, 1, 2]);
    }
  });
});

describe('answer buttons', () => {
  it('sus4 and sus2 share the sus button unless they are split', () => {
    expect(ALL.map((q) => answerFor(q, false))).toEqual(['maj', 'min', 'dim', 'aug', 'sus', 'sus']);
    expect(ALL.map((q) => answerFor(q, true))).toEqual(['maj', 'min', 'dim', 'aug', 'sus4', 'sus2']);
  });

  it('come in one fixed order whatever order the qualities are given in', () => {
    expect(answerButtons(ALL, false)).toEqual(['maj', 'min', 'dim', 'aug', 'sus']);
    expect(answerButtons(ALL, true)).toEqual(['maj', 'min', 'dim', 'aug', 'sus4', 'sus2']);
    expect(answerButtons(['sus2', 'dim', 'maj'], false)).toEqual(['maj', 'dim', 'sus']);
    expect(answerButtons(['sus2', 'dim', 'maj'], true)).toEqual(['maj', 'dim', 'sus2']);
    expect(answerButtons(['sus2', 'aug', 'sus4', 'min'], true)).toEqual(['min', 'aug', 'sus4', 'sus2']);
    // one sus chord is enough for the merged button, and two do not make two buttons
    expect(answerButtons(['sus4', 'min'], false)).toEqual(['min', 'sus']);
    expect(answerButtons(['sus4', 'sus2'], false)).toEqual(['sus']);
    expect(answerButtons(['sus4', 'sus2'], true)).toEqual(['sus4', 'sus2']);
    expect(answerButtons(['maj', 'maj'], false)).toEqual(['maj']);
    expect(answerButtons([], false)).toEqual([]);
    expect(answerButtons([], true)).toEqual([]);
  });

  it('the qualities behind a button are those in play', () => {
    expect(qualitiesOf('sus', ALL)).toEqual(['sus4', 'sus2']);
    expect(qualitiesOf('sus', ['maj', 'sus2'])).toEqual(['sus2']);
    expect(qualitiesOf('sus', ['maj', 'min'])).toEqual([]);
    expect(qualitiesOf('maj', ALL)).toEqual(['maj']);
    expect(qualitiesOf('sus4', ALL)).toEqual(['sus4']);
    expect(qualitiesOf('sus2', ['sus4', 'maj'])).toEqual([]);
    expect(qualitiesOf('dim', ['maj'])).toEqual([]);
  });

  it('for any set of qualities the buttons cover every chord exactly once', () => {
    for (const pool of POOLS) {
      for (const split of [false, true]) {
        const buttons = answerButtons(pool, split);
        const behind = buttons.flatMap((b) => qualitiesOf(b, pool));
        expect([...behind].sort(), `${pool} split ${split}`).toEqual([...pool].sort());
        expect(new Set(buttons).size).toBe(buttons.length);
        for (const b of buttons) {
          expect(qualitiesOf(b, pool).length).toBeGreaterThan(0);
          for (const q of qualitiesOf(b, pool)) expect(answerFor(q, split)).toBe(b);
        }
        // sus and its two halves are never offered together
        expect(buttons.includes('sus') && (buttons.includes('sus4') || buttons.includes('sus2'))).toBe(false);
      }
    }
  });
});

describe('names', () => {
  it('chips, buttons and feedback use Maj, min, dim, aug, sus, sus4, sus2', () => {
    expect(CHORD_NAMES).toEqual({ maj: 'Maj', min: 'min', dim: 'dim', aug: 'aug', sus: 'sus', sus4: 'sus4', sus2: 'sus2' });
    expect(Object.values(CHORD_NAMES).join('')).not.toMatch(/[장단감증]/);
  });

  it('the formula spells the chord tones from the root', () => {
    for (const q of ALL) expect(formula(q), q).toBe(rootPosition(q).map((x) => SPELT[x]).join(' · '));
    expect(formula('maj')).toBe('1 · 3 · 5');
    expect(formula('dim')).toBe('1 · ♭3 · ♭5');
    expect(formula('aug')).toBe('1 · 3 · ♯5');
    expect(formula('sus4')).toBe('1 · 4 · 5');
    expect(formula('sus2')).toBe('1 · 2 · 5');
  });

  it('from the bass the formula follows the notes that actually sound', () => {
    for (const q of ALL) {
      for (const inv of [0, 1, 2]) {
        expect(formulaFromBass(q, inv), `${q} inversion ${inv}`).toBe(voicing(q, inv).map((x) => SPELT[pc(x)]).join(' · '));
      }
      expect(formulaFromBass(q, 0)).toBe(formula(q));
      expect(formulaFromBass(q, 3)).toBe(formulaFromBass(q, 0));
      expect(formulaFromBass(q, 4)).toBe(formulaFromBass(q, 1));
      expect(formulaFromBass(q, -1)).toBe(formulaFromBass(q, 2));
    }
    expect(formulaFromBass('maj', 1)).toBe('3 · 5 · 1');
    expect(formulaFromBass('maj', 2)).toBe('5 · 1 · 3');
    expect(formulaFromBass('min', 1)).toBe('♭3 · 5 · 1');
    expect(formulaFromBass('dim', 2)).toBe('♭5 · 1 · ♭3');
  });

  it('STACK names the two intervals of the root-position chord, lowest first', () => {
    for (const q of ALL) {
      expect(STACK[q], q).toBe(`${INTERVAL_KO[BUILT[q][0]]} + ${INTERVAL_KO[BUILT[q][1]]}`);
      expect(STACK[q]).toBe(stackFromBass(CHORD_TONES[q]));
    }
  });

  it('stackFromBass names the gaps between neighbouring notes', () => {
    expect(stackFromBass([-5, 0, 4])).toBe('완전4도 + 장3도'); // G C E
    expect(stackFromBass([0, 7])).toBe('완전5도');
    expect(stackFromBass([0, 12])).toBe('옥타브');
    expect(stackFromBass([0, 1, 7, 18])).toBe('단2도 + 증4도 + 장7도');
    expect(stackFromBass([0, 8, 17, 27])).toBe('단6도 + 장6도 + 단7도');
    expect(stackFromBass([0])).toBe('');
    expect(stackFromBass([])).toBe('');
    // a gap wider than an octave still gets a name of some kind
    expect(stackFromBass([0, 14])).not.toContain('undefined');
    expect(stackFromBass([0, 14])).toContain('14');
  });

  it('the name shown for a sounding chord: an inverted sus is only "sus"', () => {
    for (const q of ALL) expect(shownName(q, 0)).toBe(CHORD_NAMES[q]);
    for (const q of ['maj', 'min', 'dim', 'aug'] as const) {
      expect(shownName(q, 1)).toBe(CHORD_NAMES[q]);
      expect(shownName(q, 2)).toBe(CHORD_NAMES[q]);
    }
    for (const q of ['sus4', 'sus2'] as const) {
      expect(shownName(q, 1)).toBe('sus');
      expect(shownName(q, 2)).toBe('sus');
      expect(shownName(q, 3)).toBe(CHORD_NAMES[q]); // wraps to root position
      expect(shownName(q, -1)).toBe('sus');
    }
  });

  it('inversion and shape names', () => {
    expect([...INVERSION_NAMES]).toEqual(['기본 위치', '첫째 자리바꿈', '둘째 자리바꿈']);
    const shapes: Shape[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2', 'quartal'];
    expect(shapes.map((s) => SHAPE_NAMES[s])).toEqual(['Maj', 'min', 'dim', 'aug', 'sus4', 'sus2', 'sus (4도 쌓기)']);
  });
});

describe('describeChord', () => {
  it('root position: the formula and how it is stacked', () => {
    for (const q of ALL) {
      expect(describeChord(q, 0), q).toEqual({
        name: CHORD_NAMES[q],
        position: '',
        detail: `${rootPosition(q).map((x) => SPELT[x]).join(' · ')} (${INTERVAL_KO[BUILT[q][0]]} + ${INTERVAL_KO[BUILT[q][1]]})`,
      });
    }
    expect(describeChord('dim', 0)).toEqual({ name: 'dim', position: '', detail: '1 · ♭3 · ♭5 (단3도 + 단3도)' });
    expect(describeChord('sus4', 0)).toEqual({ name: 'sus4', position: '', detail: '1 · 4 · 5 (완전4도 + 장2도)' });
  });

  it('inverted Maj, min and dim: which inversion, and the chord tones from the bass up', () => {
    expect(describeChord('maj', 1)).toEqual({ name: 'Maj', position: '첫째 자리바꿈', detail: '아래부터 3 · 5 · 1' });
    expect(describeChord('maj', 2)).toEqual({ name: 'Maj', position: '둘째 자리바꿈', detail: '아래부터 5 · 1 · 3' });
    expect(describeChord('min', 1)).toEqual({ name: 'min', position: '첫째 자리바꿈', detail: '아래부터 ♭3 · 5 · 1' });
    expect(describeChord('min', 2)).toEqual({ name: 'min', position: '둘째 자리바꿈', detail: '아래부터 5 · 1 · ♭3' });
    expect(describeChord('dim', 1)).toEqual({ name: 'dim', position: '첫째 자리바꿈', detail: '아래부터 ♭3 · ♭5 · 1' });
    expect(describeChord('dim', 2)).toEqual({ name: 'dim', position: '둘째 자리바꿈', detail: '아래부터 ♭5 · 1 · ♭3' });
    expect(describeChord('maj', 4)).toEqual(describeChord('maj', 1));
    expect(describeChord('min', -1)).toEqual(describeChord('min', 2));
  });

  it('inverted sus: just "sus", with the intervals that really sound from the bass up', () => {
    for (const q of ['sus4', 'sus2'] as const) {
      for (const inv of [1, 2]) {
        const v = voicing(q, inv);
        const gaps = [v[1] - v[0], v[2] - v[1]];
        expect(describeChord(q, inv), `${q} inversion ${inv}`).toEqual({
          name: 'sus',
          position: '',
          detail: `아래부터 ${INTERVAL_KO[gaps[0]]} + ${INTERVAL_KO[gaps[1]]}`,
        });
      }
    }
    // by hand on C: F G C, G C F, D G C, G C D
    expect(describeChord('sus4', 1).detail).toBe('아래부터 장2도 + 완전4도');
    expect(describeChord('sus4', 2).detail).toBe('아래부터 완전4도 + 완전4도');
    expect(describeChord('sus2', 1).detail).toBe('아래부터 완전4도 + 완전4도');
    expect(describeChord('sus2', 2).detail).toBe('아래부터 완전4도 + 장2도');
  });

  it('aug is described in root position whatever inversion is asked for', () => {
    const root = { name: 'aug', position: '', detail: '1 · 3 · ♯5 (장3도 + 장3도)' };
    for (const inv of [-2, -1, 0, 1, 2, 3, 4]) expect(describeChord('aug', inv)).toEqual(root);
  });
});

describe('what a chord sounds like', () => {
  it('follows the real interval content of the voicing, for every chord and inversion', () => {
    for (const q of ALL) {
      for (const inv of [0, 1, 2]) {
        const v = voicing(q, inv);
        const heard = heardAs(v);
        const fourths = v[1] - v[0] === P4 && v[2] - v[1] === P4;
        const expected = heard ? { shape: heard, inversion: 0 } : fourths ? { shape: 'quartal', inversion: 0 } : { shape: q, inversion: inv };
        expect(soundingShape(q, inv), `${q} inversion ${inv}`).toEqual(expected);
      }
    }
  });

  it('a sus4 over its fourth is a root-position sus2, a sus2 over its fifth a root-position sus4', () => {
    // Csus4 = C F G; from F: F G C = Fsus2
    expect(aboveBass(voicing('sus4', 1))).toEqual(aboveBass(rootPosition('sus2')));
    expect(soundingShape('sus4', 1)).toEqual({ shape: 'sus2', inversion: 0 });
    // Csus2 = C D G; from G: G C D = Gsus4
    expect(aboveBass(voicing('sus2', 2))).toEqual(aboveBass(rootPosition('sus4')));
    expect(soundingShape('sus2', 2)).toEqual({ shape: 'sus4', inversion: 0 });
  });

  it('the remaining inversion of either sus is a stack of two fourths', () => {
    // G C F and D G C
    expect(aboveBass(voicing('sus4', 2))).toEqual([P4, P4 + P4]);
    expect(aboveBass(voicing('sus2', 1))).toEqual([P4, P4 + P4]);
    expect(soundingShape('sus4', 2)).toEqual({ shape: 'quartal', inversion: 0 });
    expect(soundingShape('sus2', 1)).toEqual({ shape: 'quartal', inversion: 0 });
  });

  it('root-position sus chords are themselves', () => {
    expect(soundingShape('sus4', 0)).toEqual({ shape: 'sus4', inversion: 0 });
    expect(soundingShape('sus2', 0)).toEqual({ shape: 'sus2', inversion: 0 });
    expect(soundingShape('sus4', 3)).toEqual({ shape: 'sus4', inversion: 0 });
  });

  it('a sus inversion numbered outside 0..2 sounds as the inversion it wraps to', () => {
    expect(soundingShape('sus4', 4)).toEqual({ shape: 'sus2', inversion: 0 }); // F G C again
    expect(soundingShape('sus4', -1)).toEqual({ shape: 'quartal', inversion: 0 }); // G C F
    expect(soundingShape('sus2', -1)).toEqual({ shape: 'sus4', inversion: 0 }); // G C D
    expect(soundingShape('sus2', 4)).toEqual({ shape: 'quartal', inversion: 0 }); // D G C
  });

  it('the sounding shape always has the pitch classes that sound, and is a shape the name on screen covers', () => {
    // transposing the root-position chord of the shape must give the notes of the voicing
    const quartal = [0, P4, P4 + P4];
    for (const q of ALL) {
      for (const inv of [0, 1, 2]) {
        const v = voicing(q, inv);
        const { shape, inversion } = soundingShape(q, inv);
        const model = shape === 'quartal' ? quartal : rootPosition(shape);
        // the bass of the sounding shape is chord tone number `inversion`, so its root sits that far below
        const root = v[0] - model[inversion];
        expect(pcSet(model.map((x) => x + root)), `${q} inversion ${inv}`).toEqual(pcSet(v));
        // feedback calls an inverted sus just "sus": that covers sus4, sus2 and the stack of fourths
        if (isSus(q) && inv > 0) expect(['sus4', 'sus2', 'quartal']).toContain(shape);
        else expect(shape).toBe(q);
      }
    }
  });

  it('aug is aug in root position in any inversion', () => {
    for (const inv of [-3, -2, -1, 0, 1, 2, 3, 4, 5]) expect(soundingShape('aug', inv)).toEqual({ shape: 'aug', inversion: 0 });
  });

  it('Maj, min and dim keep their quality and inversion: no inversion is another root-position chord', () => {
    for (const q of ['maj', 'min', 'dim'] as const) {
      for (const inv of [1, 2]) {
        expect(heardAs(voicing(q, inv))).toBeNull();
        expect(soundingShape(q, inv)).toEqual({ shape: q, inversion: inv });
      }
      expect(soundingShape(q, -1)).toEqual({ shape: q, inversion: 2 });
      expect(soundingShape(q, 4)).toEqual({ shape: q, inversion: 1 });
    }
  });
});

describe('the sus beside another chord', () => {
  // nearer: the sus whose middle note is closer to the chord's own middle note
  const nearer = (q: Quality): Quality => (Math.abs(BUILT[q][0] - P4) < Math.abs(BUILT[q][0] - M2) ? 'sus4' : 'sus2');

  it('sus2 sits beside a minor third, sus4 beside a major third', () => {
    expect(ALL.map(nearer)).toEqual(['sus4', 'sus2', 'sus2', 'sus4', 'sus4', 'sus2']);
    for (const q of ALL) expect(susNear(q), q).toBe(nearer(q));
  });

  it('a button that names one chord plays that chord', () => {
    const single: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];
    for (const a of single) for (const real of ALL) expect(soundOf(a, real)).toBe(a);
    expect(soundOf('sus4', 'min', ['min', 'sus2'])).toBe('sus4');
  });

  it('the merged sus button plays the sus that sounded, or else the nearer one', () => {
    expect(ALL.map((real) => soundOf('sus', real))).toEqual(['sus4', 'sus2', 'sus2', 'sus4', 'sus4', 'sus2']);
    for (const real of ALL) expect(soundOf('sus', real, ALL)).toBe(soundOf('sus', real));
  });

  it('with only one sus in play the merged button plays that one', () => {
    expect(soundOf('sus', 'min', ['maj', 'min', 'sus4'])).toBe('sus4');
    expect(soundOf('sus', 'maj', ['maj', 'min', 'sus4'])).toBe('sus4');
    expect(soundOf('sus', 'sus4', ['maj', 'min', 'sus4'])).toBe('sus4');
    expect(soundOf('sus', 'maj', ['maj', 'min', 'sus2'])).toBe('sus2');
    expect(soundOf('sus', 'dim', ['dim', 'sus2'])).toBe('sus2');
    expect(soundOf('sus', 'sus2', ['dim', 'sus2'])).toBe('sus2');
  });

  it('with no sus in play the merged button still names the nearer sus', () => {
    expect(soundOf('sus', 'min', ['maj', 'min'])).toBe('sus2');
    expect(soundOf('sus', 'maj', ['maj', 'min'])).toBe('sus4');
    expect(soundOf('sus', 'aug', [])).toBe('sus4');
  });

  it('for any pool the merged button plays a sus chord, one that is in play when there is one', () => {
    for (const pool of POOLS) {
      const have: Quality[] = pool.filter(isSus);
      for (const real of pool) {
        const s = soundOf('sus', real, pool);
        expect(isSus(s), `${pool} beside ${real}`).toBe(true);
        if (have.length) expect(have).toContain(s);
        if (isSus(real)) expect(s).toBe(real);
        else if (have.includes(nearer(real))) expect(s).toBe(nearer(real));
      }
    }
  });
});

describe('chord playback events', () => {
  const ends = (e: { t: number; dur: number }) => e.t + e.dur;

  it('block: every note starts and ends together', () => {
    const { events, full, length } = chordEvents([0, 4, 7], { play: 'block', dur: 1.6 });
    expect(events).toEqual([
      { semi: 0, t: 0, dur: 1.6, vel: 0.5 },
      { semi: 4, t: 0, dur: 1.6, vel: 0.5 },
      { semi: 7, t: 0, dur: 1.6, vel: 0.5 },
    ]);
    expect(full).toBe(0);
    expect(length).toBe(1.6);
  });

  it('block: a start time moves everything, and a roll step changes nothing', () => {
    const { events, full, length } = chordEvents([-5, 0, 4], { play: 'block', dur: 0.9, from: 2, vel: 0.3, step: 0.25 });
    expect(events.map((e) => e.semi)).toEqual([-5, 0, 4]);
    for (const e of events) {
      expect(e.t).toBe(2);
      expect(e.dur).toBe(0.9);
      expect(e.vel).toBe(0.3);
    }
    expect(full).toBe(2);
    expect(length).toBeCloseTo(2.9, 9);
  });

  it('rolled: from the bottom, 0.3 s apart, every note held until the chord ends', () => {
    expect(ROLL_STEP).toBe(0.3);
    const { events, full, length } = chordEvents([0, 3, 7], { play: 'arp', dur: 1.2 });
    expect(events.map((e) => e.semi)).toEqual([0, 3, 7]);
    events.forEach((e, i) => expect(e.t).toBeCloseTo(0.3 * i, 9));
    // the chord is complete when the third note enters, then sounds in full for dur seconds
    expect(full).toBeCloseTo(0.6, 9);
    expect(length).toBeCloseTo(1.8, 9);
    for (const e of events) expect(ends(e)).toBeCloseTo(length, 9);
    expect(events[2].dur).toBeCloseTo(1.2, 9);
    expect(events[0].dur).toBeCloseTo(1.8, 9);
    for (const e of events) expect(e.vel).toBe(0.5);
  });

  it('rolled: start time, step and loudness can be set, for any number of notes', () => {
    const notes = [0, 3, 7, 12];
    const { events, full, length } = chordEvents(notes, { play: 'arp', dur: 0.8, from: 1, step: 0.25, vel: 0.7 });
    expect(events.map((e) => e.semi)).toEqual(notes);
    events.forEach((e, i) => expect(e.t).toBeCloseTo(1 + 0.25 * i, 9));
    expect(full).toBeCloseTo(1.75, 9);
    expect(length).toBeCloseTo(2.55, 9);
    for (const e of events) {
      expect(ends(e)).toBeCloseTo(length, 9);
      expect(e.vel).toBe(0.7);
    }
  });

  it('a block chord and a rolled one of the same notes end the same time after they are complete', () => {
    for (const q of ALL) {
      for (const inv of [0, 1, 2]) {
        const notes = voicing(q, inv);
        for (const play of ['block', 'arp'] as const) {
          const { events, full, length } = chordEvents(notes, { play, dur: 1, from: 0.5 });
          expect(length - full).toBeCloseTo(1, 9);
          expect(full).toBeCloseTo(Math.max(...events.map((e) => e.t)), 9);
          expect(Math.min(...events.map((e) => e.t))).toBe(0.5);
          for (const e of events) expect(ends(e)).toBeCloseTo(length, 9);
        }
      }
    }
  });

  it('separate: one note after another with nothing held', () => {
    const { events, length } = separateEvents([0, 4, 7]);
    expect(events.map((e) => e.semi)).toEqual([0, 4, 7]);
    events.forEach((e, i) => expect(e.t).toBeCloseTo(0.6 * i, 9));
    for (let i = 1; i < events.length; i++) expect(ends(events[i - 1])).toBeLessThanOrEqual(events[i].t);
    for (const e of events) {
      expect(e.dur).toBeGreaterThan(0.3);
      expect(e.vel).toBe(0.55);
    }
    expect(length).toBeCloseTo(1.8, 9);
    expect(ends(events[2])).toBeLessThanOrEqual(length);
  });

  it('separate: step, start time and loudness can be set', () => {
    const { events, length } = separateEvents([0, 3, 6], 0.5, 2, 0.4);
    events.forEach((e, i) => expect(e.t).toBeCloseTo(2 + 0.5 * i, 9));
    for (let i = 1; i < events.length; i++) expect(ends(events[i - 1])).toBeLessThanOrEqual(events[i].t);
    for (const e of events) expect(e.vel).toBe(0.4);
    expect(length).toBeCloseTo(3.5, 9);
  });
});

describe('a chord letting go', () => {
  it('every restless chord moves to a triad at rest, spelt by hand on its root', () => {
    expect(resolutionOf('dim', 0)).toEqual([1, 1, 5]); // B D F to C C E: the tritone closes inward
    expect(resolutionOf('aug', 0)).toEqual([0, 5, 9]); // C E G♯ to C F A: the upper voices push outward
    expect(resolutionOf('sus4', 0)).toEqual([0, 4, 7]);
    expect(resolutionOf('sus2', 0)).toEqual([0, 4, 7]);
  });

  it('Maj and min rest as they are', () => {
    expect(resolutionOf('maj', 0)).toBeNull();
    expect(resolutionOf('min', 2)).toBeNull();
    expect(PULL_NAMES.maj).toBeUndefined();
  });

  it('in every inversion the same notes move the same way, none by more than a whole step', () => {
    for (const q of ['dim', 'aug', 'sus4', 'sus2'] as const) {
      const goal = [...new Set(resolutionOf(q, 0)!.map((x) => ((x % 12) + 12) % 12))].sort((a, b) => a - b);
      for (const inversion of [0, 1, 2]) {
        const to = resolutionOf(q, inversion)!;
        voicing(q, inversion).forEach((x, i) => expect(Math.abs(to[i] - x)).toBeLessThanOrEqual(2));
        expect([...new Set(to.map((x) => ((x % 12) + 12) % 12))].sort((a, b) => a - b)).toEqual(goal);
      }
      expect(PULL_NAMES[q]).toBeTruthy();
    }
  });
});
