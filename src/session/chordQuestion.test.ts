import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHORD_DUR, ROLLED_DUR, buildChordQuestion, chordPool, chordTimbres, type ChordQuestion } from './chordQuestion';
import { ChordModel, chordPatterns } from '../adaptive/chord';
import { BlockSchedule, SELECTION_RECENCY, type Slot } from '../adaptive/model';
import { DEFAULTS, type Settings } from '../settings';
import type { ChordTrialRec } from '../data/db';
import type { ChordAnswer, ChordPlay, Quality } from '../music/chords';
import type { TimbreId } from '../audio/timbres';

const ALL: Quality[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];
const MERGED: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus'];
const SPLIT: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];

// Every voicing spelt by hand on C, in semitones from the root: root position, first
// inversion (the root on top), second inversion (the top chord tone under the root).
const BY_HAND: Record<Quality, number[][]> = {
  maj: [[0, 4, 7], [4, 7, 12], [-5, 0, 4]],
  min: [[0, 3, 7], [3, 7, 12], [-5, 0, 3]],
  dim: [[0, 3, 6], [3, 6, 12], [-6, 0, 3]],
  aug: [[0, 4, 8], [4, 8, 12], [-4, 0, 4]],
  sus4: [[0, 5, 7], [5, 7, 12], [-5, 0, 5]],
  sus2: [[0, 2, 7], [2, 7, 12], [-5, 0, 2]],
};
/** The right button, worked out here: sus4 and sus2 share "sus" unless they are split. */
const buttonOf = (q: Quality, split: boolean): ChordAnswer => (!split && (q === 'sus4' || q === 'sus2') ? 'sus' : q);

// Pitches from A4 = 440 Hz: F3 is 16 semitones below it, E4 is 5 below.
const A4 = 440;
const F3 = A4 * 2 ** (-16 / 12);
const E4 = A4 * 2 ** (-5 / 12);
const HALF_SEMITONE = 2 ** (50 / 1200);

const RANDOM: Slot = { selection: 'random', blockPos: 0, pairPos: 0 };
const FIRST: Slot = { selection: 'biased', blockPos: 0, pairPos: 0 };
const SECOND: Slot = { selection: 'biased', blockPos: 1, pairPos: 1 };

const withChord = (chord: Partial<Settings['chord']>, rest: Partial<Settings> = {}): Settings => ({
  ...DEFAULTS,
  ...rest,
  chord: { ...DEFAULTS.chord, ...chord },
});

/** Deterministic Math.random so the draws below give the same numbers on every run. */
function seed(n: number) {
  let a = n >>> 0;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
}

const draw = (s: Settings, n: number, slot: Slot = RANDOM, model = new ChordModel(), prev: ChordQuestion | null = null) =>
  Array.from({ length: n }, () => buildChordQuestion({ s, slot, model, prev }));
const share = (qs: ChordQuestion[], f: (q: ChordQuestion) => boolean) => qs.filter(f).length / qs.length;
/** `x` lies within `tol` of `want`. */
const near = (x: number, want: number, tol: number, what = '') => {
  expect(x, what).toBeGreaterThan(want - tol);
  expect(x, what).toBeLessThan(want + tol);
};

const T0 = 1_780_000_000_000;

/** The record the trainer writes for an answered question. */
function record(q: ChordQuestion, answer: ChordAnswer, i: number, at: Partial<ChordTrialRec> = {}): ChordTrialRec {
  const t0 = T0 + i * 12_000;
  const start = t0 + 400;
  const end = start + ((q.play === 'arp' ? 2 * q.rollStep : 0) + q.dur) * 1000;
  return {
    sessionId: 1,
    exercise: 'chord',
    task: 'quality',
    index: i,
    qualityPool: q.qualityPool,
    choices: q.choices,
    splitSus: q.splitSus,
    rootPc: q.rootPc,
    detuneCents: q.detuneCents,
    refHz: q.refHz,
    registerOctave: q.registerOctave,
    timbre: q.timbre,
    play: q.play,
    dur: q.dur,
    quality: q.quality,
    inversion: q.inversion,
    notes: q.notes,
    notesHz: q.notes.map((n) => q.refHz * 2 ** (n / 12)),
    selection: q.slot.selection,
    blockPos: q.slot.blockPos,
    pairPos: q.slot.pairPos,
    biasPattern: q.biasPattern,
    patterns: q.patterns,
    answerKey: q.answerKey,
    answer,
    correct: answer === q.answerKey,
    tPresented: t0,
    tAudioStart: start,
    tAudioEnd: end,
    tPlays: [start],
    tSubmit: start + 2000,
    rtMs: start + 2000 - end,
    sincePrevMs: i ? 12_000 : null,
    replays: 0,
    ...at,
  };
}

/** A history record that never came from a question: one chord in one set of conditions. */
function past(
  quality: Quality,
  ok: boolean,
  cond: { inversion?: number; registerOctave?: number; timbre?: TimbreId; play?: ChordPlay } = {},
  wrong: ChordAnswer = quality === 'maj' ? 'min' : 'maj',
): ChordTrialRec {
  const inversion = cond.inversion ?? 0;
  const registerOctave = cond.registerOctave ?? 0;
  const timbre = cond.timbre ?? 'epiano';
  const play = cond.play ?? 'block';
  const notes = BY_HAND[quality][inversion].map((x) => x + 12 * registerOctave);
  const q: ChordQuestion = {
    slot: RANDOM,
    rootPc: 0,
    detuneCents: 0,
    refHz: 261.6256,
    registerOctave,
    quality,
    inversion,
    notes,
    play,
    rollStep: 0.3,
    dur: play === 'arp' ? 1.2 : 1.6,
    timbre,
    qualityPool: ALL,
    choices: MERGED,
    splitSus: false,
    answerKey: buttonOf(quality, false),
    patterns: [],
  };
  return record(q, ok ? q.answerKey : wrong, 0);
}

interface Sim {
  s: Settings;
  sessions: number;
  perSession: number;
  answer: (q: ChordQuestion) => ChordAnswer;
}

/** Runs sessions the way the trainer does: model rebuilt from history, fresh schedule per session. */
function simulate(o: Sim) {
  const history: ChordTrialRec[] = [];
  const qs: ChordQuestion[] = [];
  const before: (ChordQuestion | null)[] = []; // the question asked just before, in the same session
  let i = 0;
  for (let si = 0; si < o.sessions; si++) {
    const model = new ChordModel(history, SELECTION_RECENCY);
    const schedule = new BlockSchedule();
    let prev: ChordQuestion | null = null;
    for (let k = 0; k < o.perSession; k++, i++) {
      const q = buildChordQuestion({ s: o.s, slot: schedule.next(), model, prev });
      const t = record(q, o.answer(q), i, { sessionId: si + 1, index: k });
      model.add(t);
      history.push(t);
      qs.push(q);
      before.push(prev);
      prev = q;
    }
  }
  return { qs, before, history };
}

describe('chordPool', () => {
  it('is the chords the settings name, in the usual order', () => {
    expect(chordPool(DEFAULTS)).toEqual(ALL);
    expect(chordPool(withChord({ qualities: ['sus2', 'dim', 'maj'] }))).toEqual(['maj', 'dim', 'sus2']);
    expect(chordPool(withChord({ qualities: ['min', 'maj'] }))).toEqual(['maj', 'min']);
    expect(chordPool(withChord({ qualities: ['aug', 'sus4'] }))).toEqual(['aug', 'sus4']);
    // split: sus4 and sus2 are two answers, so they are enough on their own
    expect(chordPool(withChord({ qualities: ['sus2', 'sus4'], splitSus: true }))).toEqual(['sus4', 'sus2']);
  });

  it('falls back to every chord when the settings leave fewer than two answer buttons', () => {
    expect(chordPool(withChord({ qualities: [] }))).toEqual(ALL);
    expect(chordPool(withChord({ qualities: ['dim'] }))).toEqual(ALL);
    expect(chordPool(withChord({ qualities: ['dim'], splitSus: true }))).toEqual(ALL);
    // merged, sus4 and sus2 are one button
    expect(chordPool(withChord({ qualities: ['sus4', 'sus2'] }))).toEqual(ALL);
    expect(chordPool(withChord({ qualities: ['sus4'], splitSus: true }))).toEqual(ALL);
    // a name this version does not know (settings saved by another version) is not a chord in play
    expect(chordPool(withChord({ qualities: ['maj', 'seventh' as Quality] }))).toEqual(ALL);
    expect(chordPool(withChord({ qualities: ['maj', 'min', 'seventh' as Quality] }))).toEqual(['maj', 'min']);
  });

  it('hands out a list of its own', () => {
    const s = withChord({ qualities: ['dim'] });
    chordPool(s).length = 0;
    expect(chordPool(s)).toEqual(ALL);
    chordPool(DEFAULTS).pop();
    expect(chordPool(DEFAULTS)).toEqual(ALL);
    expect(DEFAULTS.chord.qualities).toEqual(ALL);
  });
});

describe('chordTimbres', () => {
  it('leaves out the glass bell and keeps the rest in order', () => {
    expect(chordTimbres(['glass', 'epiano', 'musicbox', 'harp', 'flute'])).toEqual(['epiano', 'musicbox', 'harp', 'flute']);
    expect(chordTimbres(['harp', 'glass', 'pad'])).toEqual(['harp', 'pad']);
    expect(chordTimbres(['flute'])).toEqual(['flute']);
    expect(chordTimbres(DEFAULTS.timbres)).not.toContain('glass');
  });

  it('falls back to the electric piano when the glass bell is the only voice turned on', () => {
    expect(chordTimbres(['glass'])).toEqual(['epiano']);
    expect(chordTimbres([])).toEqual(['epiano']);
  });

  it('a question never uses the glass bell', () => {
    seed(197);
    const only = withChord({}, { timbres: ['glass'] });
    for (const slot of [RANDOM, FIRST]) expect(draw(only, 100, slot).every((q) => q.timbre === 'epiano')).toBe(true);
    const some = withChord({}, { timbres: ['glass', 'harp', 'flute'] });
    for (const slot of [RANDOM, FIRST]) {
      const qs = draw(some, 400, slot);
      near(share(qs, (q) => q.timbre === 'harp'), 1 / 2, 0.1);
      near(share(qs, (q) => q.timbre === 'flute'), 1 / 2, 0.1);
    }
  });
});

describe('random questions', () => {
  afterEach(() => vi.restoreAllMocks());
  const N = 6000;

  it('merged: each of the five buttons one time in five, sus4 and sus2 sharing theirs', () => {
    seed(201);
    const qs = draw(DEFAULTS, N);
    for (const b of MERGED) near(share(qs, (q) => q.answerKey === b), 1 / 5, 0.03, b);
    near(share(qs, (q) => q.quality === 'sus4'), 1 / 10, 0.025);
    near(share(qs, (q) => q.quality === 'sus2'), 1 / 10, 0.025);
    for (const q of qs) {
      expect(q.answerKey).toBe(buttonOf(q.quality, false));
      expect(q.choices).toEqual(MERGED);
      expect(q.qualityPool).toEqual(ALL);
      expect(q.splitSus).toBe(false);
    }
  });

  it('split: six buttons, one time in six each', () => {
    seed(203);
    const qs = draw(withChord({ splitSus: true }), N);
    for (const b of SPLIT) near(share(qs, (q) => q.answerKey === b), 1 / 6, 0.03, b);
    for (const q of qs) {
      expect(q.answerKey).toBe(q.quality);
      expect(q.choices).toEqual(SPLIT);
      expect(q.splitSus).toBe(true);
    }
  });

  it('only chords in play are asked, each button equally often', () => {
    seed(205);
    const qs = draw(withChord({ qualities: ['sus2', 'dim', 'maj'] }), 3000);
    for (const b of ['maj', 'dim', 'sus'] as const) near(share(qs, (q) => q.answerKey === b), 1 / 3, 0.04, b);
    expect(new Set(qs.map((q) => q.quality))).toEqual(new Set(['maj', 'dim', 'sus2']));
    for (const q of qs) {
      expect(q.choices).toEqual(['maj', 'dim', 'sus']);
      expect(q.qualityPool).toEqual(['maj', 'dim', 'sus2']);
    }
    // one chord in the settings is not a question: every chord comes back
    const all = draw(withChord({ qualities: ['aug'] }), 600);
    expect(new Set(all.map((q) => q.quality))).toEqual(new Set(ALL));
    expect(all[0].choices).toEqual(MERGED);
  });

  it('the notes are the chord in close position, raised by the register', () => {
    seed(207);
    const qs = draw(withChord({ inversions: true, octaves: [0, 1] }), 3000);
    for (const q of qs) {
      expect([0, 1]).toContain(q.registerOctave);
      expect(q.notes, `${q.quality} inversion ${q.inversion} register ${q.registerOctave}`).toEqual(
        BY_HAND[q.quality][q.inversion].map((x) => x + 12 * q.registerOctave),
      );
    }
    near(share(qs, (q) => q.registerOctave === 1), 1 / 2, 0.04);
    // one register in the settings, or none at all
    expect(draw(withChord({ octaves: [1] }), 200).every((q) => q.registerOctave === 1 && q.notes[0] === 12)).toBe(true);
    expect(draw(withChord({ octaves: [] }), 200).every((q) => q.registerOctave === 0 && q.notes[0] === 0)).toBe(true);
  });

  it('the root of register 0 lies between F3 and E4, moved by up to 50 cents', () => {
    seed(209);
    const qs = draw(DEFAULTS, N);
    const perPc = Array<number>(12).fill(0);
    for (const q of qs) {
      expect(Number.isInteger(q.rootPc)).toBe(true);
      expect(q.rootPc).toBeGreaterThanOrEqual(0);
      expect(q.rootPc).toBeLessThanOrEqual(11);
      perPc[q.rootPc]++;
      expect(Math.abs(q.detuneCents)).toBeLessThanOrEqual(50);
      expect(q.refHz).toBeGreaterThanOrEqual(F3 / HALF_SEMITONE - 1e-9);
      expect(q.refHz).toBeLessThanOrEqual(E4 * HALF_SEMITONE + 1e-9);
      // taking the detune away leaves a piano key from F3 (16 below A4) to E4 (5 below), of the pitch class recorded
      const fromA4 = 12 * Math.log2(q.refHz / A4) - q.detuneCents / 100;
      expect(Math.abs(fromA4 - Math.round(fromA4))).toBeLessThan(1e-6);
      expect(Math.round(fromA4)).toBeGreaterThanOrEqual(-16);
      expect(Math.round(fromA4)).toBeLessThanOrEqual(-5);
      expect((((Math.round(fromA4) + 9) % 12) + 12) % 12).toBe(q.rootPc); // A is 9 semitones above C
    }
    perPc.forEach((n, p) => near(n / N, 1 / 12, 0.025, `pitch class ${p}`));
    // the detune is continuous and spread over the whole half semitone either way
    const cents = qs.map((q) => q.detuneCents);
    expect(new Set(cents).size).toBeGreaterThan(0.99 * N);
    expect(Math.min(...cents)).toBeLessThan(-48);
    expect(Math.max(...cents)).toBeGreaterThan(48);
    near(cents.reduce((a, b) => a + b, 0) / N, 0, 2);
    near(share(qs, (q) => Math.abs(q.detuneCents) < 25), 1 / 2, 0.03);
  });

  it('without detune the root is the piano key itself', () => {
    seed(211);
    const qs = draw(withChord({}, { detune: false }), 600);
    // C4, C♯4 … E4, then F3 … B3
    const keys = [0, 1, 2, 3, 4, -7, -6, -5, -4, -3, -2, -1].map((fromC4) => 261.6256 * 2 ** (fromC4 / 12));
    expect(new Set(qs.map((q) => q.rootPc)).size).toBe(12);
    for (const q of qs) {
      expect(q.detuneCents).toBe(0);
      expect(q.refHz).toBeCloseTo(keys[q.rootPc], 3);
    }
    const hz = (p: number) => qs.find((q) => q.rootPc === p)!.refHz;
    expect(hz(0)).toBeCloseTo(261.626, 2); // C4
    expect(hz(4)).toBeCloseTo(329.628, 2); // E4, the highest
    expect(hz(5)).toBeCloseTo(174.614, 2); // F3, the lowest
    expect(hz(9)).toBeCloseTo(220, 6); // A3
  });

  it('inversions only when the setting allows them, never for aug', () => {
    seed(213);
    expect(draw(DEFAULTS, 1000).every((q) => q.inversion === 0)).toBe(true);
    expect(draw(withChord({ splitSus: true }), 1000).every((q) => q.inversion === 0)).toBe(true);
    const qs = draw(withChord({ inversions: true }), N);
    for (const quality of ['maj', 'min', 'dim', 'sus4', 'sus2'] as const) {
      const of = qs.filter((q) => q.quality === quality);
      for (const inv of [0, 1, 2]) near(share(of, (q) => q.inversion === inv), 1 / 3, 0.07, `${quality} inversion ${inv}`);
    }
    const aug = qs.filter((q) => q.quality === 'aug');
    expect(aug.length).toBeGreaterThan(1000);
    expect(aug.every((q) => q.inversion === 0)).toBe(true);
  });

  it('with sus4 and sus2 answered apart, a sus chord is never turned over', () => {
    seed(215);
    const qs = draw(withChord({ inversions: true, splitSus: true }), N);
    for (const quality of ['maj', 'min', 'dim'] as const) {
      const of = qs.filter((q) => q.quality === quality);
      for (const inv of [0, 1, 2]) near(share(of, (q) => q.inversion === inv), 1 / 3, 0.07, `${quality} inversion ${inv}`);
    }
    const fixed = qs.filter((q) => q.quality === 'aug' || q.quality === 'sus4' || q.quality === 'sus2');
    expect(fixed.length).toBeGreaterThan(2500);
    expect(fixed.every((q) => q.inversion === 0)).toBe(true);
  });

  it('playback follows the setting: struck together for 1.6 s, or rolled and then held 1.2 s', () => {
    seed(217);
    expect(CHORD_DUR).toBe(1.6);
    expect(ROLLED_DUR).toBe(1.2);
    expect(draw(withChord({ play: 'block' }), 300).every((q) => q.play === 'block' && q.dur === 1.6)).toBe(true);
    expect(draw(withChord({ play: 'arp' }), 300).every((q) => q.play === 'arp' && q.dur === 1.2 && q.rollStep === 0.3)).toBe(true);
    const mix = draw(withChord({ play: 'mix' }), 2000);
    near(share(mix, (q) => q.play === 'arp'), 1 / 2, 0.05);
    for (const q of mix) {
      expect(['block', 'arp']).toContain(q.play);
      expect(q.dur).toBe(q.play === 'arp' ? 1.2 : 1.6);
      expect(q.rollStep).toBe(0.3);
    }
  });

  it('the voice is one of those turned on, each equally often', () => {
    seed(219);
    const qs = draw(DEFAULTS, 4000); // glass, epiano, musicbox, harp, flute
    for (const t of ['epiano', 'musicbox', 'harp', 'flute'] as const) near(share(qs, (q) => q.timbre === t), 1 / 4, 0.04, t);
  });

  it('the pattern keys are those of the question itself', () => {
    seed(221);
    for (const q of draw(withChord({ inversions: true, play: 'mix' }), 500)) {
      expect(q.patterns).toEqual([
        `q:${q.quality}`,
        `inv:${q.quality}@${q.inversion}`,
        `reg:${q.quality}@${q.registerOctave}`,
        `tim:${q.quality}@${q.timbre}`,
        `play:${q.quality}@${q.play}`,
      ]);
      expect(q.patterns).toEqual(chordPatterns(q));
    }
  });

  it('carries its slot and no weak-spot marks', () => {
    seed(223);
    const slot: Slot = { selection: 'random', blockPos: 3, pairPos: 1 };
    for (const q of draw(DEFAULTS, 50, slot)) {
      expect(q.slot).toBe(slot);
      expect(q.biasPattern).toBeUndefined();
      expect(q.biasLevel).toBeUndefined();
    }
  });

  it('takes nothing from the model or from the question before it', () => {
    seed(225);
    // a history in which dim is always missed, and a weak-spot question just asked
    const model = new ChordModel(Array.from({ length: 30 }, () => past('dim', false, {}, 'min')));
    const [prev] = draw(DEFAULTS, 1, FIRST, model);
    for (const slot of [RANDOM, { selection: 'random', blockPos: 3, pairPos: 1 } as Slot]) {
      const qs = draw(DEFAULTS, 3000, slot, model, prev);
      for (const b of MERGED) near(share(qs, (q) => q.answerKey === b), 1 / 5, 0.04, b);
      expect(qs.every((q) => q.biasPattern === undefined && q.biasLevel === undefined)).toBe(true);
      // a root of its own each time, not the previous question's
      expect(share(qs, (q) => q.refHz === prev.refHz)).toBeLessThan(0.01);
    }
  });
});

describe('weak-spot questions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('with nothing on record every button is as likely as the next, sus counted once', () => {
    seed(301);
    const qs = draw(DEFAULTS, 5000, FIRST);
    for (const b of MERGED) near(share(qs, (q) => q.answerKey === b), 1 / 5, 0.035, b);
    near(share(qs, (q) => q.quality === 'sus4'), 1 / 10, 0.03);
    const split = draw(withChord({ splitSus: true }), 5000, FIRST);
    for (const b of SPLIT) near(share(split, (q) => q.answerKey === b), 1 / 6, 0.035, b);
  });

  it('a chord that is always missed is asked far more often than chance', () => {
    seed(303);
    // dim is always heard as min; everything else is right
    const { qs } = simulate({ s: DEFAULTS, sessions: 8, perSession: 40, answer: (q) => (q.quality === 'dim' ? 'min' : q.answerKey) });
    const random = qs.filter((q) => q.slot.selection === 'random');
    const firsts = qs.filter((q) => q.slot.selection === 'biased' && q.slot.pairPos === 0);
    const biased = qs.filter((q) => q.slot.selection === 'biased');
    expect(random).toHaveLength(160);
    expect(firsts).toHaveLength(80);
    const dim = (q: ChordQuestion) => q.quality === 'dim';
    near(share(random, dim), 1 / 5, 0.08); // chance
    expect(share(firsts, dim)).toBeGreaterThan(0.6);
    expect(share(biased, dim)).toBeGreaterThan(0.35);
    // the other chords still get a turn
    expect(new Set(biased.map((q) => q.answerKey)).size).toBe(5);
  });

  it('the first of a pair is marked with its chord and the level its conditions were chosen for', () => {
    seed(305);
    const { qs, before } = simulate({ s: withChord({ play: 'mix' }), sessions: 8, perSession: 40, answer: (q) => (q.quality === 'dim' ? 'min' : q.answerKey) });
    const firsts = qs.filter((q) => q.slot.selection === 'biased' && q.slot.pairPos === 0);
    for (const q of firsts) {
      expect(q.biasPattern).toBe(`q:${q.quality}`);
      expect(['easy', 'mid', 'hard']).toContain(q.biasLevel);
    }
    // late on, the chord that always fails is asked the easy way, a chord that never fails the hard way
    const late = firsts.filter((q) => qs.indexOf(q) >= 80);
    const dim = late.filter((q) => q.quality === 'dim');
    expect(dim.length).toBeGreaterThan(20);
    expect(dim.every((q) => q.biasLevel === 'easy')).toBe(true);
    const others = late.filter((q) => q.quality !== 'dim');
    expect(others.every((q) => q.biasLevel !== 'easy')).toBe(true);
    // random questions carry no mark, and every second weak-spot question is a pair
    for (const q of qs) {
      if (q.slot.selection === 'random') expect(q.biasPattern).toBeUndefined();
      else if (q.slot.pairPos === 1) expect(q.biasPattern).toBe(`pair:${before[qs.indexOf(q)]!.quality}>${q.quality}`);
    }
  });

  it('the level follows how often the chord fails', () => {
    seed(307);
    const history = [
      ...Array.from({ length: 12 }, () => past('dim', false)), // always missed
      ...Array.from({ length: 30 }, () => past('maj', true)), // always right
      ...Array.from({ length: 5 }, () => past('min', true)), // sometimes missed
      ...Array.from({ length: 3 }, () => past('min', false)),
    ];
    const qs = draw(DEFAULTS, 3000, FIRST, new ChordModel(history));
    const levels = (quality: Quality) => new Set(qs.filter((q) => q.quality === quality).map((q) => q.biasLevel));
    // a chord that is always right is almost never drawn beside one that always fails, so its
    // level is checked on the model; whenever it is drawn, it carries that level
    expect(new ChordModel(history).difficulty('q:maj')).toBe('hard');
    expect(levels('dim')).toEqual(new Set(['easy']));
    for (const level of levels('maj')) expect(level).toBe('hard');
    expect(levels('min')).toEqual(new Set(['mid']));
    expect(levels('aug')).toEqual(new Set(['mid'])); // never asked yet
    // the chord that always fails takes most of the weak-spot questions
    expect(share(qs, (q) => q.quality === 'dim')).toBeGreaterThan(0.6);
  });

  describe('conditions', () => {
    const TIMBRES: TimbreId[] = ['harp', 'epiano'];
    const s = withChord({ inversions: true, play: 'mix', octaves: [0, 1] }, { timbres: ['glass', ...TIMBRES] });
    /** Two answers in every combination of inversion, register, voice and playback; `ok` says which were right. */
    const everyCondition = (quality: Quality, ok: (c: { inversion: number; registerOctave: number; timbre: TimbreId; play: ChordPlay }) => boolean) => {
      const out: ChordTrialRec[] = [];
      for (const inversion of [0, 1, 2]) {
        for (const registerOctave of [0, 1]) {
          for (const timbre of TIMBRES) {
            for (const play of ['block', 'arp'] as const) {
              const c = { inversion, registerOctave, timbre, play };
              out.push(past(quality, ok(c), c), past(quality, ok(c), c));
            }
          }
        }
      }
      return out;
    };

    it('a chord that mostly fails is asked where it fails least', () => {
      seed(311);
      // dim is only ever heard in the second inversion, low, on the harp, struck together: 2 right of 48
      const best = { inversion: 2, registerOctave: 0, timbre: 'harp', play: 'block' };
      const history = everyCondition('dim', (c) => c.inversion === 2 && c.registerOctave === 0 && c.timbre === 'harp' && c.play === 'block');
      expect(history.filter((t) => t.correct)).toHaveLength(2);
      const qs = draw(s, 600, FIRST, new ChordModel(history)).filter((q) => q.quality === 'dim');
      expect(qs.length).toBeGreaterThan(300);
      for (const q of qs) {
        expect(q.biasPattern).toBe('q:dim');
        expect(q.biasLevel).toBe('easy');
        expect({ inversion: q.inversion, registerOctave: q.registerOctave, timbre: q.timbre, play: q.play }).toEqual(best);
        expect(q.notes).toEqual([-6, 0, 3]);
        expect(q.dur).toBe(1.6);
      }
    });

    it('a chord that mostly works is asked where it is weakest', () => {
      seed(313);
      // Maj fails only in the first inversion, high, on the electric piano, rolled: 5 misses of 51,
      // so Maj is still a chord that mostly works ('hard') but that one cell is clearly weak
      const weak = { inversion: 1, registerOctave: 1, timbre: 'epiano' as TimbreId, play: 'arp' as ChordPlay };
      const history = everyCondition('maj', (c) => !(c.inversion === 1 && c.registerOctave === 1 && c.timbre === 'epiano' && c.play === 'arp'));
      for (let i = 0; i < 3; i++) history.push(past('maj', false, weak));
      expect(history.filter((t) => !t.correct)).toHaveLength(5);
      // every other chord is solid everywhere, so Maj is the weakest chord there is
      for (const quality of ['min', 'dim', 'aug', 'sus4', 'sus2'] as const) history.push(...everyCondition(quality, () => true), ...everyCondition(quality, () => true));
      const qs = draw(s, 4000, FIRST, new ChordModel(history)).filter((q) => q.quality === 'maj');
      expect(qs.length).toBeGreaterThan(800);
      expect(new Set(qs.map((q) => `${q.biasLevel} ${q.biasPattern}`))).toEqual(new Set(["hard q:maj"]));
      // each condition is drawn on its own (Thompson sampling), most often the one with the misses
      const mostOften = <T,>(get: (q: ChordQuestion) => T) => {
        const n = new Map<T, number>();
        for (const q of qs) n.set(get(q), (n.get(get(q)) ?? 0) + 1);
        return [...n.entries()].sort((a, b) => b[1] - a[1])[0][0];
      };
      expect(mostOften((q) => q.inversion)).toBe(1);
      expect(mostOften((q) => q.registerOctave)).toBe(1);
      expect(mostOften((q) => q.timbre)).toBe('epiano');
      expect(mostOften((q) => q.play)).toBe('arp');
      expect(share(qs, (q) => q.inversion === 1)).toBeGreaterThan(0.4); // chance is 1/3
      // but not always: the other conditions keep being checked
      expect(share(qs, (q) => q.inversion === 1 && q.registerOctave === 1 && q.timbre === 'epiano' && q.play === 'arp')).toBeLessThan(1);
    });

    it('a chord in between is asked in any condition', () => {
      seed(317);
      // min is right two times in three, whatever the conditions
      let k = 0;
      const history = everyCondition('min', () => k++ % 6 < 4);
      const qs = draw(s, 3000, FIRST, new ChordModel(history)).filter((q) => q.quality === 'min');
      expect(qs.length).toBeGreaterThan(300);
      expect(qs.every((q) => q.biasLevel === 'mid')).toBe(true);
      for (const inv of [0, 1, 2]) near(share(qs, (q) => q.inversion === inv), 1 / 3, 0.09, `inversion ${inv}`);
      near(share(qs, (q) => q.registerOctave === 1), 1 / 2, 0.09);
      near(share(qs, (q) => q.timbre === 'harp'), 1 / 2, 0.09);
      near(share(qs, (q) => q.play === 'arp'), 1 / 2, 0.09);
    });

    it('conditions come from the settings only', () => {
      seed(319);
      // the history holds inversions, a high register, the harp and rolled chords; the settings allow none of them
      const history = everyCondition('dim', (c) => c.inversion === 2 && c.registerOctave === 1 && c.timbre === 'harp' && c.play === 'arp');
      const plain = withChord({ inversions: false, play: 'block', octaves: [0] }, { timbres: ['glass', 'flute'] });
      for (const q of draw(plain, 300, FIRST, new ChordModel(history))) {
        expect(q.inversion).toBe(0);
        expect(q.registerOctave).toBe(0);
        expect(q.timbre).toBe('flute');
        expect(q.play).toBe('block');
        expect(q.notes).toEqual(BY_HAND[q.quality][0]);
      }
      // aug has no inversion to choose, and a split sus neither
      const turned = draw(withChord({ inversions: true, splitSus: true }), 2000, FIRST);
      expect(turned.filter((q) => q.inversion > 0).length).toBeGreaterThan(300);
      expect(turned.filter((q) => q.inversion > 0).every((q) => ['maj', 'min', 'dim'].includes(q.quality))).toBe(true);
    });

    it('in a real session a chord heard only in the low register is asked there while it is failing', () => {
      seed(323);
      const user = (q: ChordQuestion): ChordAnswer => (q.quality === 'dim' && q.registerOctave !== 0 ? 'min' : q.answerKey);
      const { qs } = simulate({ s: DEFAULTS, sessions: 15, perSession: 40, answer: user });
      const easy = qs.filter((q, i) => i > 80 && q.biasPattern === 'q:dim' && q.biasLevel === 'easy');
      expect(easy.length).toBeGreaterThan(5);
      expect(share(easy, (q) => q.registerOctave === 0)).toBeGreaterThan(0.8);
    });
  });

  describe('the second question of a pair', () => {
    const s = withChord({ inversions: true, play: 'mix', octaves: [0, 1] });

    it('asks another button, on a root and in a sound of its own', () => {
      seed(331);
      // dim is always heard as min, and min as dim half the time
      const user = (q: ChordQuestion): ChordAnswer => (q.quality === 'dim' ? 'min' : q.quality === 'min' && Math.random() < 0.5 ? 'dim' : q.answerKey);
      const { qs, before } = simulate({ s, sessions: 10, perSession: 40, answer: user });
      const seconds = qs.map((q, i) => ({ q, first: before[i] })).filter(({ q }) => q.slot.selection === 'biased' && q.slot.pairPos === 1);
      expect(seconds).toHaveLength(100);
      let turned = 0;
      let sameRoot = 0;
      let sameTimbre = 0;
      for (const { q, first } of seconds) {
        expect(first).not.toBeNull();
        expect(first!.slot.selection).toBe('biased');
        expect(first!.slot.pairPos).toBe(0);
        // a fresh root (the same root would rule out the previous answer and give the pair away)
        if (q.refHz === first!.refHz) sameRoot++;
        expect(q.dur).toBe(q.play === 'arp' ? 1.2 : 1.6);
        expect(q.answerKey).not.toBe(first!.answerKey);
        expect(q.quality).not.toBe(first!.quality);
        expect(ALL).toContain(q.quality);
        if (q.quality === 'aug') expect(q.inversion).toBe(0);
        if (q.inversion > 0) turned++;
        if (q.timbre === first!.timbre) sameTimbre++;
        expect(q.notes).toEqual(BY_HAND[q.quality][q.inversion].map((x) => x + 12 * q.registerOctave));
        expect(q.answerKey).toBe(buttonOf(q.quality, false));
        expect(q.biasPattern).toBe(`pair:${first!.quality}>${q.quality}`);
        expect(q.biasLevel).toBeUndefined();
        expect(q.patterns).toEqual(chordPatterns(q));
      }
      expect(turned).toBeGreaterThan(10);
      expect(sameRoot).toBe(0); // continuous detune: two draws never land on the same pitch
      // the voice is drawn afresh too: it matches the first one only by chance (one in four here)
      expect(sameTimbre).toBeGreaterThan(5);
      expect(sameTimbre).toBeLessThan(50);
      // the first questions of those pairs had roots of their own
      expect(new Set(seconds.map(({ first }) => first!.refHz)).size).toBeGreaterThan(95);
    });

    it('is most often the chord the first one gets mistaken for', () => {
      seed(333);
      const { qs, before } = simulate({ s: DEFAULTS, sessions: 10, perSession: 40, answer: (q) => (q.quality === 'dim' ? 'min' : q.answerKey) });
      const afterDim = qs.filter((q, i) => i > 40 && q.biasPattern?.startsWith('pair:dim>') && before[i]!.quality === 'dim');
      expect(afterDim.length).toBeGreaterThan(40);
      expect(share(afterDim, (q) => q.quality === 'min')).toBeGreaterThan(0.75);
      // and when min opens a pair, dim follows
      const afterMin = qs.filter((q, i) => i > 40 && q.slot.selection === 'biased' && q.slot.pairPos === 1 && before[i]!.quality === 'min');
      if (afterMin.length >= 5) expect(share(afterMin, (q) => q.quality === 'dim')).toBeGreaterThan(0.6);
    });

    it('set by hand: after a first question, whatever the model says about other chords', () => {
      seed(337);
      const model = new ChordModel([...Array.from({ length: 30 }, () => past('sus4', false, {}, 'maj')), ...Array.from({ length: 30 }, () => past('aug', false, {}, 'maj'))]);
      const firsts = draw(s, 40, FIRST, model);
      for (const first of firsts) {
        for (const q of draw(s, 25, SECOND, model, first)) {
          expect(q.refHz).not.toBe(first.refHz);
          expect(q.answerKey).not.toBe(first.answerKey);
          expect(q.biasPattern).toBe(`pair:${first.quality}>${q.quality}`);
        }
      }
      // sus4 keeps being answered Maj: Maj is set beside it, and a sus chord beside Maj
      const sus4 = { ...firsts[0], quality: 'sus4' as Quality, answerKey: 'sus' as ChordAnswer, inversion: 0 };
      expect(share(draw(s, 400, SECOND, model, sus4), (q) => q.quality === 'maj')).toBeGreaterThan(0.85);
      const maj = { ...firsts[0], quality: 'maj' as Quality, answerKey: 'maj' as ChordAnswer, inversion: 0 };
      const besideMaj = draw(s, 400, SECOND, model, maj);
      expect(share(besideMaj, (q) => q.quality === 'aug' || q.answerKey === 'sus')).toBeGreaterThan(0.85);
      expect(share(besideMaj, (q) => q.answerKey === 'sus')).toBeGreaterThan(0.25);
      expect(share(besideMaj, (q) => q.quality === 'aug')).toBeGreaterThan(0.25);
    });

    it('never stays on the sus button when sus4 and sus2 share it; split, either can follow the other', () => {
      seed(339);
      const model = new ChordModel();
      const [any] = draw(DEFAULTS, 1, FIRST, model);
      const sus4 = { ...any, quality: 'sus4' as Quality, answerKey: 'sus' as ChordAnswer };
      const merged = draw(DEFAULTS, 500, SECOND, model, sus4);
      expect(merged.every((q) => q.answerKey !== 'sus' && q.quality !== 'sus4' && q.quality !== 'sus2')).toBe(true);
      for (const b of ['maj', 'min', 'dim', 'aug'] as const) near(share(merged, (q) => q.answerKey === b), 1 / 4, 0.07, b);

      const splitS = withChord({ splitSus: true });
      const split = draw(splitS, 1000, SECOND, model, { ...sus4, answerKey: 'sus4', splitSus: true, choices: SPLIT });
      near(share(split, (q) => q.quality === 'sus2'), 1 / 5, 0.05);
      expect(split.every((q) => q.quality !== 'sus4')).toBe(true);
      // only sus4 and sus2 in play: the pair is always the other one
      const two = withChord({ splitSus: true, qualities: ['sus4', 'sus2'] });
      expect(draw(two, 100, SECOND, model, { ...sus4, answerKey: 'sus4', splitSus: true }).every((q) => q.quality === 'sus2' && q.biasPattern === 'pair:sus4>sus2')).toBe(true);
    });

    it('draws its inversion afresh, among those its chord has and only when inversions are on', () => {
      seed(341);
      const model = new ChordModel();
      const [any] = draw(s, 1, FIRST, model);
      const first = { ...any, quality: 'sus2' as Quality, answerKey: 'sus' as ChordAnswer, inversion: 2, notes: [-5, 0, 2].map((x) => x + 12 * any.registerOctave) };
      const qs = draw(s, 600, SECOND, model, first);
      for (const q of qs) if (q.quality === 'aug') expect(q.inversion).toBe(0);
      const others = qs.filter((q) => q.quality !== 'aug');
      for (const inv of [0, 1, 2]) near(share(others, (q) => q.inversion === inv), 1 / 3, 0.08, `inversion ${inv}`);
      // with inversions turned off since, nothing is turned over
      expect(draw(DEFAULTS, 200, SECOND, model, first).every((q) => q.inversion === 0)).toBe(true);
    });

    it('without a weak-spot question before it, it is a first question itself', () => {
      seed(343);
      const model = new ChordModel(Array.from({ length: 20 }, () => past('dim', false, {}, 'min')));
      const [randomBefore] = draw(DEFAULTS, 1, RANDOM, model);
      const [weakBefore] = draw(DEFAULTS, 1, FIRST, model);
      const cases: (ChordQuestion | null)[] = [
        null, // nothing asked yet
        randomBefore, // the question before was a random one
      ];
      for (const prev of cases) {
        for (const q of draw(DEFAULTS, 200, SECOND, model, prev)) {
          expect(q.biasPattern).toBe(`q:${q.quality}`);
          expect(q.biasLevel).toBeDefined();
          if (prev) expect(q.refHz).not.toBe(prev.refHz);
        }
      }
      // the chord before is no longer in play (the settings changed): a first question again
      const narrowed = withChord({ qualities: ALL.filter((x) => x !== weakBefore.quality) });
      for (const q of draw(narrowed, 200, SECOND, model, weakBefore)) {
        expect(q.biasPattern).toBe(`q:${q.quality}`);
        expect(q.quality).not.toBe(weakBefore.quality);
      }
      // and a first slot right after a weak-spot question does not make a pair
      for (const q of draw(DEFAULTS, 200, FIRST, model, weakBefore)) expect(q.biasPattern).toBe(`q:${q.quality}`);
    });
  });
});
