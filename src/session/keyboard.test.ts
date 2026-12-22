import { describe, expect, it } from 'vitest';
import { BlockSchedule, RetryQueue, WeaknessModel, type Slot } from '../adaptive/model';
import { DEFAULTS, type Settings } from '../settings';
import type { DegreeExercise } from '../data/db';
import { buildQuestion, type Question } from './question';
import { KEYBOARD_KEYS, KEYBOARD_LOW, KEY_RUN, WHITE_KEYS, accidentals, fitToKeyboard, keyOf, keysIn, keyboardReference, octavesOnKeyboard, pianoKeys, semiOf } from './keyboard';
import { midiToHz, pc } from '../music/theory';

function withSettings(change: (s: Settings) => void = () => {}): Settings {
  const s = structuredClone(DEFAULTS);
  s.single.keys = s.dictation.keys = true;
  change(s);
  return s;
}

/** A run of questions as the trainer asks them, with an answer missed now and then. */
function ask(exercise: DegreeExercise, s: Settings, n: number): Question[] {
  const schedule = new BlockSchedule();
  const model = new WeaknessModel([]);
  const retries = new RetryQueue();
  const out: Question[] = [];
  let prev: Question | null = null;
  for (let index = 0; index < n; index++) {
    const q: Question = buildQuestion({ exercise, s, slot: schedule.next() as Slot, model, index, prevRef: prev, prevTargetPc: prev && pc(prev.target[prev.target.length - 1]), prev, retries });
    if (index % 3 === 0) retries.miss(q.mode, pc(q.target[0]), index, { register: 1, timbre: 'harp' });
    out.push(q);
    prev = q;
  }
  return out;
}

describe('the keys in play', () => {
  it('counts the sharps or flats of a key', () => {
    expect([0, 7, 5, 2, 10, 9, 3, 4, 8, 11, 1, 6].map((p) => accidentals(p, 'major'))).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6]);
    expect([9, 4, 2].map((p) => accidentals(p, 'minor'))).toEqual([0, 1, 1]);
  });

  it('starts with C, G, F and widens to all twelve', () => {
    expect(keysIn('basic', 'major')).toEqual([0, 5, 7]);
    expect(keysIn('basic', 'minor')).toEqual([2, 4, 9]);
    expect(keysIn('near', 'major')).toEqual([0, 2, 3, 5, 7, 9, 10]);
    expect(keysIn('all', 'major')).toHaveLength(12);
  });

  it('keeps the pitch of the piano, or moves it by up to 50 cents', () => {
    const cents = (shift: 'off' | 'half' | 'on') => Array.from({ length: 400 }, () => keyboardReference('major', { octave: true, keySet: 'all', shift, piano: false }));
    for (const r of cents('off')) expect(r.tonicHz).toBeCloseTo(midiToHz(KEYBOARD_LOW + r.tonicPc), 6);
    expect(cents('on').every((r) => r.detuneCents !== 0 && Math.abs(r.detuneCents) <= 50)).toBe(true);
    const still = cents('half').filter((r) => r.detuneCents === 0).length;
    expect(still).toBeGreaterThan(130);
    expect(still).toBeLessThan(270);
  });
});

describe('the keyboard on screen', () => {
  it('is three octaves with the real C4-B4 in the middle', () => {
    expect(KEYBOARD_KEYS).toBe(36);
    expect(midiToHz(KEYBOARD_LOW + 12 + 9)).toBeCloseTo(440, 6);
    expect(WHITE_KEYS).toBe(21);
    expect(pianoKeys.slice(0, 12).map((k) => (k.black ? 'b' : 'w')).join('')).toBe('wbwbwwbwbwbw');
  });

  it('lays the black keys over the gaps, inside the keyboard and apart from each other', () => {
    const black = pianoKeys.filter((k) => k.black);
    black.forEach((k, i) => {
      const gap = pianoKeys[k.key + 1].left; // where the two white keys meet
      expect(k.left).toBeLessThan(gap);
      expect(k.left + k.width).toBeGreaterThan(gap);
      if (i) expect(k.left).toBeGreaterThan(black[i - 1].left + black[i - 1].width + 0.3);
    });
  });

  it('holds every degree of every key in three octaves', () => {
    for (let t = 0; t < 12; t++)
      for (let p = 0; p < 12; p++) {
        const octs = octavesOnKeyboard(p, t);
        expect(octs).toHaveLength(3);
        for (const o of octs) expect(semiOf(keyOf(p + 12 * o, t), t)).toBe(p + 12 * o);
      }
  });

  it('moves a line by whole octaves only', () => {
    const line = [0, 7, 4, 12];
    const moved = fitToKeyboard(line, 5);
    expect(pc(moved[0] - line[0])).toBe(0);
    expect(moved.map((x) => x - moved[0])).toEqual(line.map((x) => x - line[0]));
    expect(fitToKeyboard(line, 0, 24)[0]).toBe(12); // the nearest place where all of it fits
  });
});

describe('keyboard questions', () => {
  const cases: [string, DegreeExercise, (s: Settings) => void][] = [
    ['single', 'single', () => {}],
    ['single, both modes, all keys, shifted', 'single', (s) => { s.single.modes = ['major', 'minor']; s.single.preset = 'chromatic'; s.keyboard.keySet = 'all'; s.keyboard.shift = 'half'; }],
    ['dictation', 'dictation', () => {}],
    ['dictation of 8, chromatic', 'dictation', (s) => { s.dictation.length = 8; s.dictation.preset = 'chromatic'; s.dictation.modes = ['major', 'minor']; s.keyboard.keySet = 'all'; }],
    ['dictation, any octave', 'dictation', (s) => { s.keyboard.octave = false; s.dictation.length = 6; }],
  ];

  it.each(cases)('%s: one key, one pitch and one instrument per run, every note on the keyboard', (_, exercise, change) => {
    const s = withSettings(change);
    const qs = ask(exercise, s, 400);
    qs.forEach((q, i) => {
      for (const t of q.target) {
        expect(keyOf(t, q.tonicPc)).toBeGreaterThanOrEqual(0);
        expect(keyOf(t, q.tonicPc)).toBeLessThan(KEYBOARD_KEYS);
      }
      expect(q.contextTimbre).toBe(q.timbre);
      expect(q.choiceSet).toHaveLength(12);
      expect(q.octave).toBe(s.keyboard.octave);
      expect(keysIn(s.keyboard.keySet, q.mode)).toContain(q.tonicPc);
      const prev = qs[i - 1];
      if (q.keyRun === 0) {
        expect(q.context).not.toBeNull();
        if (prev) expect(q.tonicPc).not.toBe(prev.tonicPc);
        if (prev) expect(prev.keyRun).toBeGreaterThanOrEqual(KEY_RUN - 1);
      } else {
        expect(q.context).toBeNull(); // the context plays once, when the key starts
        expect(q.keyRun).toBe(prev.keyRun! + 1);
        expect(q.keyRun).toBeLessThanOrEqual(KEY_RUN); // a contrast pair may run one over
        expect([q.tonicPc, q.mode, q.tonicHz, q.timbre]).toEqual([prev.tonicPc, prev.mode, prev.tonicHz, prev.timbre]);
      }
    });
  });

  it('asks for every octave of the keyboard', () => {
    const at = new Set(ask('single', withSettings(), 400).map((q) => Math.floor(keyOf(q.target[0], q.tonicPc) / 12)));
    expect([...at].sort()).toEqual([0, 1, 2]);
  });

  it('asks a missed note again in another octave while the key stays', () => {
    const again = ask('single', withSettings(), 600).filter((q) => q.biasPattern?.startsWith('retry:') && q.keyRun! > 0 && q.keyRun! < KEY_RUN);
    expect(again.length).toBeGreaterThan(10);
    for (const q of again) expect(q.registerOctave).not.toBe(1); // ask() logs every miss at register 1
  });

  it('plays a context that was skipped with the next question', () => {
    const s = withSettings();
    const [first] = ask('single', s, 1);
    const base = { exercise: 'single' as const, s, slot: { selection: 'random', blockPos: 1, pairPos: 1 } as Slot, model: new WeaknessModel([]), index: 1, prevRef: first, prevTargetPc: null, prev: first };
    expect(buildQuestion(base).context).toBeNull();
    const q = buildQuestion({ ...base, cutContext: first.context });
    expect(q.context).toBe(first.context);
    expect(q.patterns.some((p) => p.endsWith('@none'))).toBe(false);
  });

  it('leaves the degree pad as it was', () => {
    const s = withSettings((x) => (x.single.keys = x.dictation.keys = false));
    for (const exercise of ['single', 'dictation'] as const)
      for (const q of ask(exercise, s, 60)) {
        expect(q.keyRun).toBeUndefined();
        expect(q.octave).toBe(false);
        expect(q.context).not.toBeNull(); // the default: a new key every question
      }
  });
});

describe('string instruments (audio/strings.ts)', () => {
  const lowest = (q: Question) => 69 + 12 * Math.log2(Math.min(...q.target.map((t) => q.tonicHz * 2 ** (t / 12))) / 440);

  it('gives a question below the violin to the cello, and logs who played', () => {
    for (const exercise of ['single', 'dictation'] as const) {
      const s = withSettings((x) => { x.timbres = ['violin']; x[exercise].keys = false; x.dictation.octave = true; });
      const qs = ask(exercise, s, 300);
      for (const q of qs) {
        // the second of a weak-spot pair keeps the instrument of the first
        if (lowest(q) < 54.45) expect(q.timbre).toBe('cello');
        else if (q.timbre === 'cello') expect(q.slot.pairPos).toBe(1);
        if (exercise === 'single') expect(q.patterns.some((p) => p.startsWith('tim:') && p.endsWith(`@${q.timbre}`))).toBe(true);
      }
      expect(qs.some((q) => q.timbre === 'violin')).toBe(true);
    }
  });

  it('has the cello play a whole key on the keyboard', () => {
    const s = withSettings((x) => (x.timbres = ['violin']));
    for (const q of ask('single', s, 40)) expect([q.timbre, q.contextTimbre]).toEqual(['cello', 'cello']);
  });
});
