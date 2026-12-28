import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChordModel, analyzeChords, chordLatency, chordOk, chordOutcomes, chordPatterns, isRightFor } from './chord';
import { SELECTION_RECENCY } from './model';
import type { ChordTrialRec } from '../data/db';
import { type ChordAnswer, type ChordReply, type Quality, type Shape, voicing } from '../music/chords';

const ALL: Quality[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];
const MERGED: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus'];
const SPLIT: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];
const T0 = 1_780_000_000_000;
const C4 = 261.6256;
let made = 0;

interface Extra {
  latency?: number; // ms from the chord's first note to the answer
  replayed?: boolean; // the chord was played a second time before the answer
}

/**
 * One answered chord question. `answer` is the button pressed ('ok' = the right one); the
 * right button is worked out here, not by the code under test: sus4 and sus2 share "sus"
 * unless the trial says they were split.
 */
function rec(quality: Quality, answer: ChordReply | 'ok', at: Partial<ChordTrialRec> & Extra = {}): ChordTrialRec {
  const { latency = 2000, replayed = false, ...over } = at;
  const i = made++;
  const splitSus = over.splitSus ?? false;
  const answerKey: ChordAnswer = !splitSus && (quality === 'sus4' || quality === 'sus2') ? 'sus' : quality;
  const given = answer === 'ok' ? answerKey : answer;
  const inversion = over.inversion ?? 0;
  const registerOctave = over.registerOctave ?? 0;
  const notes = voicing(quality, inversion).map((x) => x + 12 * registerOctave);
  const start = T0 + i * 20_000 + 400;
  const t: ChordTrialRec = {
    sessionId: 1,
    exercise: 'chord',
    task: 'quality',
    index: i,
    qualityPool: ALL,
    choices: splitSus ? SPLIT : MERGED,
    splitSus,
    rootPc: 0,
    detuneCents: 0,
    refHz: C4,
    registerOctave,
    timbre: 'epiano',
    play: 'block',
    dur: 1.6,
    quality,
    inversion,
    notes,
    notesHz: notes.map((n) => C4 * 2 ** (n / 12)),
    selection: 'random',
    blockPos: i % 4,
    pairPos: i % 2,
    patterns: [],
    answerKey,
    answer: given,
    correct: given === answerKey,
    tPresented: start - 400,
    tAudioStart: start,
    tAudioEnd: start + 1600,
    tPlays: replayed ? [start, start + 2500] : [start],
    tSubmit: start + latency,
    rtMs: latency - 1600,
    sincePrevMs: i ? 20_000 : null,
    replays: replayed ? 1 : 0,
    ...over,
  };
  return { ...t, patterns: chordPatterns(t) };
}

const many = (n: number, quality: Quality, answer: ChordReply | 'ok', at: Partial<ChordTrialRec> & Extra = {}) =>
  Array.from({ length: n }, () => rec(quality, answer, at));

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

describe('chord trial scoring', () => {
  it('pattern keys: the chord, and the chord in its inversion, register, timbre and playback', () => {
    expect(chordPatterns({ quality: 'dim', inversion: 1, registerOctave: 1, timbre: 'harp', play: 'arp' })).toEqual([
      'q:dim',
      'inv:dim@1',
      'reg:dim@1',
      'tim:dim@harp',
      'play:dim@arp',
    ]);
    expect(chordPatterns({ quality: 'sus4', inversion: 0, registerOctave: 0, timbre: 'epiano', play: 'block' })).toEqual([
      'q:sus4',
      'inv:sus4@0',
      'reg:sus4@0',
      'tim:sus4@epiano',
      'play:sus4@block',
    ]);
  });

  it('a clean hit is right and unaided', () => {
    expect(chordOk(rec('maj', 'ok'))).toBe(true);
    expect(chordOk(rec('maj', 'ok', { aided: 0 }))).toBe(true);
    expect(chordOk(rec('maj', 'ok', { aided: 1 }))).toBe(false);
    expect(chordOk(rec('maj', 'min'))).toBe(false);
    expect(chordOk(rec('maj', 'min', { aided: 2 }))).toBe(false);
    // slow or replayed is still a hit: only the weakness model discounts it
    expect(chordOk(rec('maj', 'ok', { replayed: true, latency: 30_000 }))).toBe(true);
    expect(chordOk(rec('sus2', 'ok'))).toBe(true);
    expect(chordOk(rec('sus2', 'sus4', { splitSus: true }))).toBe(false);
  });

  it('latency runs from the first note of the first playback to the answer', () => {
    expect(chordLatency(rec('maj', 'ok', { latency: 2345 }))).toBe(2345);
    // time spent on a replay counts as deliberation
    expect(chordLatency(rec('maj', 'ok', { latency: 7000, replayed: true }))).toBe(7000);
  });

  it('weights: wrong 1, after the hint 0.6, slow or replayed 0.3, clean 0', () => {
    const errs = (t: ChordTrialRec, slowMs = Infinity) => chordOutcomes(t, slowMs).map((o) => o.err);
    const five = (x: number) => [x, x, x, x, x];
    expect(errs(rec('dim', 'ok'))).toEqual(five(0));
    expect(errs(rec('dim', 'min'))).toEqual(five(1));
    expect(errs(rec('dim', 'ok', { aided: 1 }))).toEqual(five(0.6));
    expect(errs(rec('dim', 'ok', { replayed: true }))).toEqual(five(0.3));
    expect(errs(rec('dim', 'ok', { latency: 3001 }), 3000)).toEqual(five(0.3));
    // slower than the threshold, not as slow as
    expect(errs(rec('dim', 'ok', { latency: 3000 }), 3000)).toEqual(five(0));
    expect(errs(rec('dim', 'ok', { latency: 60_000 }))).toEqual(five(0));
    // a miss stays a miss, and the hint outweighs slowness and replays
    expect(errs(rec('dim', 'min', { aided: 2, replayed: true, latency: 9000 }), 3000)).toEqual(five(1));
    expect(errs(rec('dim', 'ok', { aided: 1, replayed: true, latency: 9000 }), 3000)).toEqual(five(0.6));
    expect(errs(rec('dim', 'ok', { replayed: true, latency: 9000 }), 3000)).toEqual(five(0.3));
  });

  it('one outcome per pattern key of the trial', () => {
    const t = rec('sus2', 'ok', { inversion: 2, registerOctave: 1, timbre: 'flute', play: 'arp' });
    expect(chordOutcomes(t, Infinity).map((o) => o.key)).toEqual(['q:sus2', 'inv:sus2@2', 'reg:sus2@1', 'tim:sus2@flute', 'play:sus2@arp']);
  });
});

describe('ChordModel', () => {
  afterEach(() => vi.restoreAllMocks());

  it('folds each answer in with its error weight', () => {
    // posterior mean with the Beta(1, 2) prior of the degree model: (1 + err) / (3 + 1) after one answer
    const after = (t: ChordTrialRec) => new ChordModel([t]).errorRate('q:maj');
    expect(new ChordModel().errorRate('q:maj')).toBeCloseTo(1 / 3, 12);
    expect(after(rec('maj', 'ok'))).toBeCloseTo(0.25, 12);
    expect(after(rec('maj', 'ok', { replayed: true }))).toBeCloseTo(0.325, 12);
    expect(after(rec('maj', 'ok', { aided: 1 }))).toBeCloseTo(0.4, 12);
    expect(after(rec('maj', 'dim'))).toBeCloseTo(0.5, 12);
  });

  it('learns each of the five patterns of a trial, and nothing else', () => {
    const m = new ChordModel([rec('dim', 'min', { inversion: 2, registerOctave: 1, timbre: 'flute', play: 'arp' })]);
    for (const k of ['q:dim', 'inv:dim@2', 'reg:dim@1', 'tim:dim@flute', 'play:dim@arp']) {
      expect(m.evidence(k), k).toBe(1);
      expect(m.errorRate(k), k).toBeCloseTo(0.5, 12);
    }
    for (const k of ['q:min', 'inv:dim@0', 'reg:dim@0', 'tim:dim@epiano', 'play:dim@block', 'tim:min@flute']) expect(m.evidence(k), k).toBe(0);
    // the weak-spot helpers of the degree model are passed through
    expect(m.difficulty('q:dim')).toBe('easy');
    expect(m.difficulty('q:min')).toBe('mid');
    expect(m.weakest('q:', 1).map((w) => w.key)).toEqual(['q:dim']);
  });

  it('a history given to the constructor counts the same as adding it answer by answer', () => {
    seed(3);
    const answers: (ChordAnswer | 'ok')[] = ['ok', 'min', 'ok', 'aug', 'sus'];
    const history = Array.from({ length: 60 }, (_, i) => {
      const q = ALL[Math.floor(Math.random() * 4)];
      return rec(q, answers[i % 5] === q ? 'ok' : answers[i % 5], { latency: 800 + 37 * i, registerOctave: i % 2 });
    });
    const a = new ChordModel(history, SELECTION_RECENCY);
    const b = new ChordModel([], SELECTION_RECENCY);
    for (const t of history) b.add(t);
    for (const q of ALL) {
      for (const k of [`q:${q}`, `reg:${q}@0`, `reg:${q}@1`, `tim:${q}@epiano`]) expect(a.errorRate(k), k).toBe(b.errorRate(k));
    }
    expect(a.slowThreshold()).toBe(b.slowThreshold());
  });

  it('the slow threshold needs ten clean latencies', () => {
    const m = new ChordModel();
    expect(m.slowThreshold()).toBe(Infinity);
    for (let i = 0; i < 9; i++) m.add(rec('maj', 'ok', { latency: 1000 }));
    expect(m.slowThreshold()).toBe(Infinity);
    // not clean: a miss, after the hint, replayed, or tapped before the chord began
    m.add(rec('maj', 'min', { latency: 1000 }));
    m.add(rec('maj', 'ok', { latency: 1000, aided: 1 }));
    m.add(rec('maj', 'ok', { latency: 1000, replayed: true }));
    m.add(rec('maj', 'ok', { latency: -50 }));
    expect(m.slowThreshold()).toBe(Infinity);
    m.add(rec('maj', 'ok', { latency: 1000 }));
    expect(m.slowThreshold()).toBe(2000);
  });

  it('the slow threshold is twice the median clean latency', () => {
    const m = new ChordModel();
    for (const latency of [900, 2100, 1500, 700, 1300, 1700, 1100, 500, 1900, 2300, 300]) m.add(rec('maj', 'ok', { latency }));
    expect(m.slowThreshold()).toBe(2600);
  });

  it('an answer slower than the threshold in force counts as shaky', () => {
    const warm = () => new ChordModel(many(10, 'maj', 'ok', { latency: 1000 }));
    const score = (latency: number) => {
      const m = warm();
      m.add(rec('aug', 'ok', { latency }));
      return m.errorRate('q:aug');
    };
    expect(score(1999)).toBeCloseTo(0.25, 12);
    expect(score(2000)).toBeCloseTo(0.25, 12);
    expect(score(2001)).toBeCloseTo(0.325, 12);
    // before there are ten nothing is slow, the tenth answer itself included
    const m = new ChordModel(many(9, 'maj', 'ok', { latency: 1000 }));
    m.add(rec('aug', 'ok', { latency: 60_000 }));
    expect(m.errorRate('q:aug')).toBeCloseTo(0.25, 12);
    expect(m.slowThreshold()).toBe(2000);
  });

  describe('partner', () => {
    /** Share of each result over many draws. */
    const shares = (m: ChordModel, q: Quality, pool: readonly Quality[], split: boolean, n = 4000) => {
      const c = new Map<Quality | null, number>();
      for (let i = 0; i < n; i++) {
        const p = m.partner(q, pool, split);
        c.set(p, (c.get(p) ?? 0) + 1);
      }
      return (...xs: (Quality | null)[]) => xs.reduce((s, x) => s + (c.get(x) ?? 0), 0) / n;
    };

    it('with nothing on record every other button is as likely as the next', () => {
      seed(101);
      const of = shares(new ChordModel(), 'dim', ALL, false);
      expect(of('maj')).toBeGreaterThan(0.22);
      expect(of('maj')).toBeLessThan(0.28);
      expect(of('min')).toBeGreaterThan(0.22);
      expect(of('min')).toBeLessThan(0.28);
      expect(of('aug')).toBeGreaterThan(0.22);
      expect(of('aug')).toBeLessThan(0.28);
      // the sus button is one button: its two chords share its quarter
      expect(of('sus4', 'sus2')).toBeGreaterThan(0.22);
      expect(of('sus4', 'sus2')).toBeLessThan(0.28);
      expect(of('sus4')).toBeGreaterThan(0.09);
      expect(of('sus2')).toBeGreaterThan(0.09);
      expect(of('dim', null)).toBe(0);
    });

    it('dim always answered min: each becomes the usual partner of the other', () => {
      seed(103);
      const m = new ChordModel(many(30, 'dim', 'min'));
      const dim = shares(m, 'dim', ALL, false);
      const min = shares(m, 'min', ALL, false);
      expect(dim('min')).toBeGreaterThan(0.85);
      expect(min('dim')).toBeGreaterThan(0.85);
      // the floor: every other button stays possible, so the partner cannot be predicted
      expect(dim('min')).toBeLessThan(1);
      expect(dim('maj')).toBeGreaterThan(0);
      expect(dim('aug')).toBeGreaterThan(0);
      expect(dim('sus4', 'sus2')).toBeGreaterThan(0);
      expect(min('maj')).toBeGreaterThan(0);
      expect(min('aug')).toBeGreaterThan(0);
      expect(min('sus4', 'sus2')).toBeGreaterThan(0);
      // a chord that is in neither confusion is paired as before
      const maj = shares(m, 'maj', ALL, false);
      expect(maj('min')).toBeGreaterThan(0.2);
      expect(maj('min')).toBeLessThan(0.3);
      expect(maj('dim')).toBeGreaterThan(0.2);
      expect(maj('dim')).toBeLessThan(0.3);
    });

    it('is never the chord itself, nor one that shares its answer button', () => {
      seed(107);
      // even with sus4 and sus2 on record as mistaken for each other (from split sessions)
      const m = new ChordModel([...many(30, 'sus4', 'sus2', { splitSus: true }), ...many(30, 'sus2', 'sus4', { splitSus: true }), ...many(10, 'sus4', 'maj')]);
      expect(shares(m, 'sus4', ALL, false)('sus4', 'sus2', null)).toBe(0);
      expect(shares(m, 'sus2', ALL, false)('sus4', 'sus2', null)).toBe(0);
      for (const q of ALL) {
        for (const split of [false, true]) expect(shares(m, q, ALL, split, 500)(q, null), `${q} split ${split}`).toBe(0);
      }
    });

    it('is null when the pool has a single button', () => {
      const m = new ChordModel(many(5, 'sus4', 'maj'));
      expect(m.partner('sus4', ['sus4', 'sus2'], false)).toBeNull();
      expect(m.partner('sus2', ['sus4', 'sus2'], false)).toBeNull();
      expect(m.partner('maj', ['maj'], false)).toBeNull();
      expect(m.partner('maj', ['maj'], true)).toBeNull();
      expect(m.partner('sus4', ['sus4'], true)).toBeNull();
    });

    it('with sus4 and sus2 split, each can be the partner of the other', () => {
      seed(109);
      const fresh = new ChordModel();
      // two buttons: the other one, always
      expect(shares(fresh, 'sus4', ['sus4', 'sus2'], true, 200)('sus2')).toBe(1);
      expect(shares(fresh, 'sus2', ['sus4', 'sus2'], true, 200)('sus4')).toBe(1);
      // six buttons, nothing on record: one of five
      const of = shares(fresh, 'sus4', ALL, true);
      expect(of('sus2')).toBeGreaterThan(0.17);
      expect(of('sus2')).toBeLessThan(0.23);
      expect(of('sus4', null)).toBe(0);
      // sus4 keeps being answered sus2: they become partners both ways
      const m = new ChordModel(many(30, 'sus4', 'sus2', { splitSus: true }));
      expect(shares(m, 'sus4', ALL, true)('sus2')).toBeGreaterThan(0.85);
      expect(shares(m, 'sus2', ALL, true)('sus4')).toBeGreaterThan(0.85);
    });

    it('always comes from the pool', () => {
      seed(113);
      const m = new ChordModel(many(30, 'maj', 'aug'));
      const of = shares(m, 'maj', ['maj', 'min', 'sus2'], false);
      expect(of('min') + of('sus2')).toBe(1);
      expect(of('min')).toBeGreaterThan(0.4);
      expect(of('sus2')).toBeGreaterThan(0.4);
      expect(shares(m, 'maj', ['maj', 'dim'], false, 200)('dim')).toBe(1);
      expect(shares(m, 'dim', ['maj', 'dim'], false, 200)('maj')).toBe(1);
    });

    it('a chord that keeps being answered "sus" is set beside the sus chords, and the other way round', () => {
      seed(127);
      const m = new ChordModel(many(30, 'maj', 'sus'));
      const maj = shares(m, 'maj', ALL, false);
      expect(maj('sus4', 'sus2')).toBeGreaterThan(0.85);
      expect(maj('sus4')).toBeGreaterThan(0.3);
      expect(maj('sus2')).toBeGreaterThan(0.3);
      expect(shares(m, 'sus4', ALL, false)('maj')).toBeGreaterThan(0.85);
      expect(shares(m, 'sus2', ALL, false)('maj')).toBeGreaterThan(0.85);
      // a sus chord taken for min
      const m2 = new ChordModel(many(30, 'sus2', 'min'));
      expect(shares(m2, 'sus2', ALL, false)('min')).toBeGreaterThan(0.85);
      expect(shares(m2, 'min', ALL, false)('sus4', 'sus2')).toBeGreaterThan(0.85);
    });

    it('with the selection recency an old confusion fades once the chord is heard right again', () => {
      seed(131);
      const fading = new ChordModel(many(30, 'dim', 'min'), SELECTION_RECENCY);
      const lasting = new ChordModel(many(30, 'dim', 'min'));
      expect(shares(fading, 'dim', ALL, false)('min')).toBeGreaterThan(0.7);
      // answers to other chords leave it alone
      for (const t of many(40, 'maj', 'ok')) fading.add(t);
      expect(shares(fading, 'dim', ALL, false)('min')).toBeGreaterThan(0.7);
      for (const t of many(40, 'dim', 'ok')) {
        fading.add(t);
        lasting.add(t);
      }
      expect(shares(fading, 'dim', ALL, false)('min')).toBeLessThan(0.33);
      expect(shares(lasting, 'dim', ALL, false)('min')).toBeGreaterThan(0.85);
    });
  });
});

describe('모르겠음', () => {
  const log = () => [...many(6, 'dim', 'unsure'), ...many(2, 'dim', 'min'), ...many(4, 'maj', 'ok')];

  it('is a miss, but dim is not taken for anything by it', () => {
    const [t] = many(1, 'dim', 'unsure');
    expect(chordOk(t)).toBe(false);
    expect(chordOutcomes(t, Infinity).every((o) => o.err === 1)).toBe(true);
    const a = analyzeChords(log());
    const dim = a.rows.find((r) => r.shape === 'dim')!;
    expect(dim).toMatchObject({ n: 8, hit: 0, unsure: 6, top: { answer: 'min', share: 0.25 }, stage: 'weak' });
    expect([...dim.answers]).toEqual([['min', 2]]);
    expect(a.rows.find((r) => r.shape === 'maj')!.unsure).toBe(0);
  });

  it('is no column of its own among the buttons', () => {
    const a = analyzeChords(log());
    expect(a.columns.map((c) => c.answer)).toEqual(MERGED);
    expect(a.columns.reduce((n, c) => n + c.pressed, 0)).toBe(6);
  });

  it('gives no contrast partner a head start', () => {
    seed(5);
    const m = new ChordModel(many(30, 'dim', 'unsure'));
    const got = new Map<Quality, number>();
    for (let i = 0; i < 4000; i++) {
      const p = m.partner('dim', ALL, false)!;
      got.set(p, (got.get(p) ?? 0) + 1);
    }
    for (const q of ['maj', 'min', 'aug'] as const) expect(got.get(q)! / 4000).toBeCloseTo(0.25, 1);
    vi.restoreAllMocks();
  });
});

describe('isRightFor', () => {
  it('a button is right for the shape it names; the merged sus button for every sus shape', () => {
    const shapes: Shape[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2', 'quartal'];
    const buttons: ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus', 'sus4', 'sus2'];
    const right: Record<Shape, ChordAnswer[]> = {
      maj: ['maj'],
      min: ['min'],
      dim: ['dim'],
      aug: ['aug'],
      sus4: ['sus', 'sus4'],
      sus2: ['sus', 'sus2'],
      // a stack of fourths only comes from an inverted sus, which is only asked with the merged button
      quartal: ['sus'],
    };
    for (const s of shapes) expect(buttons.filter((b) => isRightFor(s, b)), s).toEqual(right[s]);
  });
});

describe('analyzeChords', () => {
  // A log small enough to count by hand. Every right answer takes 2 s, except trial 8.
  const two = { qualityPool: ['maj', 'min'] as Quality[], choices: ['maj', 'min'] as ChordAnswer[] };
  const log: ChordTrialRec[] = [
    // session 1
    /*  1 */ rec('maj', 'ok', { sessionId: 1 }),
    /*  2 */ rec('maj', 'ok', { sessionId: 1, inversion: 1, play: 'arp', registerOctave: 1, timbre: 'harp' }),
    /*  3 */ rec('maj', 'min', { sessionId: 1, selection: 'biased' }),
    /*  4 */ rec('min', 'ok', { sessionId: 1, aided: 1 }),
    /*  5 */ rec('min', 'maj', { sessionId: 1, inversion: 2, timbre: 'harp' }),
    /*  6 */ rec('dim', 'min', { sessionId: 1, selection: 'biased' }),
    /*  7 */ rec('dim', 'min', { sessionId: 1 }),
    /*  8 */ rec('dim', 'ok', { sessionId: 1, selection: 'biased', latency: 3500 }),
    // session 2: sus chords, turned over too (merged button)
    /*  9 */ rec('aug', 'ok', { sessionId: 2, registerOctave: 1, timbre: 'flute' }),
    /* 10 */ rec('sus4', 'ok', { sessionId: 2 }),
    /* 11 */ rec('sus4', 'ok', { sessionId: 2, inversion: 1, selection: 'biased', play: 'arp' }), // sounds as a root-position sus2
    /* 12 */ rec('sus4', 'maj', { sessionId: 2, inversion: 2, play: 'arp' }), // a stack of fourths
    /* 13 */ rec('sus2', 'ok', { sessionId: 2, inversion: 2, registerOctave: 1 }), // sounds as a root-position sus4
    /* 14 */ rec('sus2', 'min', { sessionId: 2 }),
    /* 15 */ rec('sus2', 'ok', { sessionId: 2, inversion: 1, selection: 'biased' }), // a stack of fourths
    // session 3: only Maj and min in play
    /* 16 */ rec('maj', 'min', { sessionId: 3, ...two }),
    /* 17 */ rec('min', 'ok', { sessionId: 3, ...two }),
  ];
  const a = analyzeChords(log);
  const row = (shape: Shape) => a.rows.find((r) => r.shape === shape)!;
  const answersOf = (shape: Shape) => Object.fromEntries(row(shape).answers);

  it('totals', () => {
    expect(a.count).toBe(17);
    expect(a.sessions).toBe(3);
    expect(a.aided).toBe(1);
  });

  it('random and weak-spot questions are scored apart, by clean hits', () => {
    // random: 1 2 4 5 7 9 10 12 13 14 16 17, of which 1 2 9 10 13 17 are clean hits (4 was aided)
    expect(a.overall.random).toEqual({ ok: 6, n: 12 });
    // weak-spot: 3 6 8 11 15, of which 8 11 15
    expect(a.overall.biased).toEqual({ ok: 3, n: 5 });
  });

  it('one row per shape that sounded, in a fixed order', () => {
    expect(a.rows.map((r) => r.shape)).toEqual(['maj', 'min', 'dim', 'aug', 'sus4', 'sus2', 'quartal']);
    expect(a.rows.map((r) => r.n)).toEqual([4, 3, 3, 1, 2, 2, 2]);
    expect(a.rows.reduce((s, r) => s + r.n, 0)).toBe(17);
  });

  it('an inverted sus is counted where it sounds', () => {
    // sus4: trial 10 and the sus2 over its fifth (13); sus2: the sus4 over its fourth (11) and trial 14
    expect(row('sus4').n).toBe(2);
    expect(row('sus4').hit).toBe(1);
    expect(answersOf('sus4')).toEqual({ sus: 2 });
    expect(row('sus2').n).toBe(2);
    expect(row('sus2').hit).toBe(0.5);
    expect(answersOf('sus2')).toEqual({ sus: 1, min: 1 });
    // the stacks of fourths: 12 (missed) and 15
    expect(row('quartal').hit).toBe(0.5);
    expect(answersOf('quartal')).toEqual({ maj: 1, sus: 1 });
  });

  it('an aided right answer is not a hit, but it is an answer given', () => {
    // min: 4 (right after the hint), 5 (missed), 17
    expect(row('min').n).toBe(3);
    expect(row('min').hit).toBeCloseTo(1 / 3, 12);
    expect(answersOf('min')).toEqual({ min: 2, maj: 1 });
    expect(row('maj').hit).toBe(0.5);
    expect(answersOf('maj')).toEqual({ maj: 2, min: 2 });
    expect(row('dim').hit).toBeCloseTo(1 / 3, 12);
    expect(answersOf('dim')).toEqual({ min: 2, dim: 1 });
    expect(row('aug').hit).toBe(1);
    expect(answersOf('aug')).toEqual({ aug: 1 });
  });

  it('the usual confusion and its share of the errors', () => {
    expect(row('maj').top).toEqual({ answer: 'min', share: 1 });
    expect(row('min').top).toEqual({ answer: 'maj', share: 1 });
    expect(row('dim').top).toEqual({ answer: 'min', share: 1 });
    expect(row('sus2').top).toEqual({ answer: 'min', share: 1 });
    expect(row('quartal').top).toEqual({ answer: 'maj', share: 1 });
    // no errors: aug, and sus4 where the right "sus" answers are not confusions
    expect(row('aug').top).toBeNull();
    expect(row('sus4').top).toBeNull();
  });

  it('the 95% range brackets the hit rate, the median time is that of the right answers', () => {
    // Wilson interval of 2 of 4, worked out by hand
    expect(row('maj').lo).toBeCloseTo(0.15, 2);
    expect(row('maj').hi).toBeCloseTo(0.85, 2);
    for (const r of a.rows) {
      expect(r.lo).toBeLessThanOrEqual(r.hit);
      expect(r.hi).toBeGreaterThanOrEqual(r.hit);
      expect(r.lo).toBeGreaterThanOrEqual(0);
      expect(r.hi).toBeLessThanOrEqual(1);
    }
    expect(row('maj').medianRt).toBe(2000);
    expect(row('min').medianRt).toBe(2000); // the aided answer was right, so its time counts
    expect(row('dim').medianRt).toBe(3500);
    // ten right answers, nine of them at 2 s: "heard at once" means within 1.5 times the median
    expect(a.fastMs).toBe(3000);
    // too few answers to place any chord
    expect(a.rows.map((r) => r.stage)).toEqual(Array(7).fill('sparse'));
  });

  it('columns: presses and false alarms, from the buttons each trial offered', () => {
    expect(a.columns.map((c) => c.answer)).toEqual(['maj', 'min', 'dim', 'aug', 'sus']);
    const col = (b: ChordAnswer) => a.columns.find((c) => c.answer === b)!;
    // pressed: maj 1 2 5 12 · min 3 4 6 7 14 16 17 · dim 8 · aug 9 · sus 10 11 13 15
    expect(a.columns.map((c) => c.pressed)).toEqual([4, 7, 1, 1, 4]);
    // offered while another chord sounded. Trials 1-15 offer all five buttons, 16-17 only Maj and min:
    //   maj: 4-15 and 17 · min: 1-3, 6-15 and 16 · dim: 1-5 and 9-15 · aug: 1-8 and 10-15 · sus: 1-9
    expect(col('maj').offeredNot).toBe(13);
    expect(col('min').offeredNot).toBe(14);
    expect(col('dim').offeredNot).toBe(12);
    expect(col('aug').offeredNot).toBe(14);
    expect(col('sus').offeredNot).toBe(9);
    // pressed when another chord sounded: maj 5 12 · min 3 6 7 14 16
    expect(a.columns.map((c) => c.fa)).toEqual([2, 5, 0, 0, 0]);
  });

  it('conditions: the inversion group leaves out aug and every turned-over sus', () => {
    // left out: 9 (aug), 11 and 13 (sus sounding as the other sus in root position), 12 and 15 (fourths)
    expect(a.conditions.inversion).toEqual([
      { k: '기본 위치', r: { ok: 4, n: 10 } }, // 1 3 4 6 7 8 10 14 16 17; clean hits 1 8 10 17
      { k: '첫째 자리바꿈', r: { ok: 1, n: 1 } }, // 2
      { k: '둘째 자리바꿈', r: { ok: 0, n: 1 } }, // 5
    ]);
  });

  it('conditions: playback, register and timbre take every trial', () => {
    expect(a.conditions.play).toEqual([
      { k: '동시에', r: { ok: 7, n: 14 } },
      { k: '펼쳐서', r: { ok: 2, n: 3 } }, // 2 11 12
    ]);
    expect(a.conditions.register).toEqual([
      { k: '+0 옥타브', r: { ok: 6, n: 14 } },
      { k: '+1 옥타브', r: { ok: 3, n: 3 } }, // 2 9 13
    ]);
    expect(a.conditions.timbre).toEqual([
      { k: 'epiano', r: { ok: 7, n: 14 } },
      { k: 'flute', r: { ok: 1, n: 1 } }, // 9
      { k: 'harp', r: { ok: 1, n: 2 } }, // 2 5
    ]);
  });

  it('condition levels keep their order whatever came first in the log', () => {
    const b = analyzeChords([
      rec('min', 'ok', { inversion: 2, play: 'arp', registerOctave: 1 }),
      rec('min', 'ok', { inversion: 1, play: 'arp', registerOctave: 1 }),
      rec('min', 'ok', { inversion: 0, play: 'block', registerOctave: 0 }),
    ]);
    expect(b.conditions.inversion.map((x) => x.k)).toEqual(['기본 위치', '첫째 자리바꿈', '둘째 자리바꿈']);
    expect(b.conditions.play.map((x) => x.k)).toEqual(['동시에', '펼쳐서']);
    expect(b.conditions.register.map((x) => x.k)).toEqual(['+0 옥타브', '+1 옥타브']);
  });

  it('an empty log', () => {
    const e = analyzeChords([]);
    expect(e.count).toBe(0);
    expect(e.sessions).toBe(0);
    expect(e.aided).toBe(0);
    expect(e.overall).toEqual({ random: { ok: 0, n: 0 }, biased: { ok: 0, n: 0 } });
    expect(e.rows).toEqual([]);
    expect(e.columns).toEqual([]);
    expect(e.conditions).toEqual({ inversion: [], play: [], register: [], timbre: [] });
    expect(e.fastMs).toBe(2500);
  });

  it('every button that was offered has a column, pressed or not', () => {
    // one question so far: a Maj chord answered "min"
    const one = analyzeChords([rec('maj', 'min')]);
    expect(one.columns).toEqual([
      { answer: 'maj', pressed: 0, fa: 0, offeredNot: 0 },
      { answer: 'min', pressed: 1, fa: 1, offeredNot: 1 },
      { answer: 'dim', pressed: 0, fa: 0, offeredNot: 1 },
      { answer: 'aug', pressed: 0, fa: 0, offeredNot: 1 },
      { answer: 'sus', pressed: 0, fa: 0, offeredNot: 1 },
    ]);
  });

  describe('sus4 and sus2 answered apart', () => {
    const split = { splitSus: true };
    const s = analyzeChords([
      ...many(2, 'sus4', 'sus2', split),
      rec('sus4', 'ok', split),
      rec('sus2', 'sus4', split),
      ...many(2, 'sus2', 'ok', split),
    ]);

    it('each is a row of its own and the other one is a confusion', () => {
      expect(s.rows.map((r) => r.shape)).toEqual(['sus4', 'sus2']);
      expect(s.rows[0].hit).toBeCloseTo(1 / 3, 12);
      expect(Object.fromEntries(s.rows[0].answers)).toEqual({ sus2: 2, sus4: 1 });
      expect(s.rows[0].top).toEqual({ answer: 'sus2', share: 1 });
      expect(s.rows[1].hit).toBeCloseTo(2 / 3, 12);
      expect(Object.fromEntries(s.rows[1].answers)).toEqual({ sus4: 1, sus2: 2 });
      expect(s.rows[1].top).toEqual({ answer: 'sus4', share: 1 });
    });

    it('the columns are the six buttons', () => {
      expect(s.columns).toEqual([
        { answer: 'maj', pressed: 0, fa: 0, offeredNot: 6 },
        { answer: 'min', pressed: 0, fa: 0, offeredNot: 6 },
        { answer: 'dim', pressed: 0, fa: 0, offeredNot: 6 },
        { answer: 'aug', pressed: 0, fa: 0, offeredNot: 6 },
        { answer: 'sus4', pressed: 2, fa: 1, offeredNot: 3 },
        { answer: 'sus2', pressed: 4, fa: 2, offeredNot: 3 },
      ]);
    });

    it('merged and split trials share the sus rows, with a column for each kind of button', () => {
      const m = analyzeChords([
        rec('sus4', 'ok'), // "sus"
        rec('sus4', 'ok', split), // "sus4"
        rec('sus4', 'sus2', split),
        rec('sus4', 'maj'),
      ]);
      expect(m.rows.map((r) => r.shape)).toEqual(['sus4']);
      expect(m.rows[0].n).toBe(4);
      expect(m.rows[0].hit).toBe(0.5);
      expect(Object.fromEntries(m.rows[0].answers)).toEqual({ sus: 1, sus4: 1, sus2: 1, maj: 1 });
      expect(m.columns.map((c) => c.answer)).toEqual(['maj', 'min', 'dim', 'aug', 'sus', 'sus4', 'sus2']);
      const col = (b: ChordAnswer) => m.columns.find((c) => c.answer === b)!;
      // "sus" was offered twice and was right both times; sus2 was offered twice while sus4 sounded
      expect(col('sus')).toEqual({ answer: 'sus', pressed: 1, fa: 0, offeredNot: 0 });
      expect(col('sus4')).toEqual({ answer: 'sus4', pressed: 1, fa: 0, offeredNot: 0 });
      expect(col('sus2')).toEqual({ answer: 'sus2', pressed: 1, fa: 1, offeredNot: 2 });
      expect(col('maj')).toEqual({ answer: 'maj', pressed: 1, fa: 1, offeredNot: 4 });
    });
  });

  describe('stages', () => {
    const stageOf = (trials: ChordTrialRec[], shape: Shape) => analyzeChords(trials).rows.find((r) => r.shape === shape)!.stage;

    it('sparse below six answers', () => {
      expect(stageOf(many(5, 'maj', 'ok'), 'maj')).toBe('sparse');
      expect(stageOf(many(5, 'maj', 'min'), 'maj')).toBe('sparse');
      expect(stageOf(many(6, 'maj', 'ok'), 'maj')).toBe('solid');
    });

    it('solid from 85% clean hits, when the right answers are quick', () => {
      expect(stageOf([...many(17, 'maj', 'ok'), ...many(3, 'maj', 'min')], 'maj')).toBe('solid');
      // 16 of 20 is not enough (two misses each way, so no single confusion stands out)
      expect(stageOf([...many(16, 'maj', 'ok'), ...many(2, 'maj', 'min'), ...many(2, 'maj', 'aug')], 'maj')).toBe('learning');
      // 17 right answers of 20, but two of them after the hint
      expect(stageOf([...many(15, 'maj', 'ok'), ...many(2, 'maj', 'ok', { aided: 1 }), ...many(2, 'maj', 'min'), rec('maj', 'aug')], 'maj')).toBe('learning');
    });

    it('slow when the right answers take more than 1.5 times the median right answer', () => {
      // 51 of the 85 right answers take 2 s, so "quick" is up to 3 s
      const trials = [
        ...many(34, 'maj', 'ok', { latency: 2000 }),
        ...many(6, 'maj', 'min'),
        ...many(17, 'min', 'ok', { latency: 2000 }),
        ...many(3, 'min', 'maj'),
        ...many(17, 'dim', 'ok', { latency: 3000 }),
        ...many(3, 'dim', 'min'),
        ...many(17, 'aug', 'ok', { latency: 3001 }),
        ...many(3, 'aug', 'maj'),
      ];
      const x = analyzeChords(trials);
      expect(x.fastMs).toBe(3000);
      expect(x.rows.map((r) => [r.shape, r.stage])).toEqual([
        ['maj', 'solid'],
        ['min', 'solid'],
        ['dim', 'solid'],
        ['aug', 'slow'],
      ]);
      expect(x.rows.map((r) => r.medianRt)).toEqual([2000, 2000, 3000, 3001]);
    });

    it('"quick" is never under 1.5 s nor over 5 s', () => {
      const withMost = (latency: number, edge: number) =>
        analyzeChords([
          ...many(51, 'maj', 'ok', { latency }),
          ...many(9, 'maj', 'min'),
          ...many(17, 'dim', 'ok', { latency: edge }),
          ...many(3, 'dim', 'min'),
          ...many(17, 'aug', 'ok', { latency: edge + 1 }),
          ...many(3, 'aug', 'maj'),
        ]);
      const quick = withMost(800, 1500);
      expect(quick.fastMs).toBe(1500);
      expect(quick.rows.map((r) => r.stage)).toEqual(['solid', 'solid', 'slow']);
      const slow = withMost(4000, 5000);
      expect(slow.fastMs).toBe(5000);
      expect(slow.rows.map((r) => r.stage)).toEqual(['solid', 'solid', 'slow']);
      // with no right answer at all the default applies
      expect(analyzeChords(many(8, 'maj', 'min')).fastMs).toBe(2500);
    });

    it('confused: one wrong answer given at least three times, and for at least 40% of the errors', () => {
      const three = (n: number) => many(n, 'maj', 'ok');
      // 3 of 7 errors
      const c = analyzeChords([...three(3), ...many(3, 'maj', 'min'), ...many(2, 'maj', 'dim'), ...many(2, 'maj', 'aug')]).rows[0];
      expect(c.stage).toBe('confused');
      expect(c.top).toEqual({ answer: 'min', share: 3 / 7 });
      // exactly 40%: 4 of 10
      expect(stageOf([...three(2), ...many(4, 'maj', 'min'), ...many(3, 'maj', 'dim'), ...many(3, 'maj', 'aug')], 'maj')).toBe('confused');
      // 3 of 8 is under 40%
      expect(stageOf([...three(2), ...many(3, 'maj', 'min'), ...many(3, 'maj', 'dim'), ...many(2, 'maj', 'aug')], 'maj')).toBe('weak');
      // twice is not a habit yet, even when it is every error
      const twice = analyzeChords([...three(4), ...many(2, 'maj', 'min')]).rows[0];
      expect(twice.top).toEqual({ answer: 'min', share: 1 });
      expect(twice.stage).toBe('learning');
      // never right, always the same wrong answer: confused, not just weak
      expect(stageOf(many(6, 'dim', 'min'), 'dim')).toBe('confused');
      // a chord that is right 85% of the time is not confused, whatever its few errors are
      expect(stageOf([...many(17, 'maj', 'ok'), ...many(3, 'maj', 'min')], 'maj')).toBe('solid');
    });

    it('learning from 60% clean hits, weak below', () => {
      const spread = (right: number, wrong: ChordAnswer[]) => [...many(right, 'maj', 'ok'), ...wrong.map((w) => rec('maj', w))];
      expect(stageOf(spread(6, ['min', 'min', 'dim', 'dim']), 'maj')).toBe('learning');
      expect(stageOf(spread(5, ['min', 'min', 'dim', 'dim', 'aug']), 'maj')).toBe('weak');
      // always right, but half the time only after the hint: no confusion to name, and not reliable
      const hinted = analyzeChords([...many(5, 'maj', 'ok'), ...many(5, 'maj', 'ok', { aided: 1 })]).rows[0];
      expect(hinted.hit).toBe(0.5);
      expect(hinted.top).toBeNull();
      expect(hinted.stage).toBe('weak');
    });

    it('the stage of a turned-over sus is judged with the merged button as the right answer', () => {
      // sus4 over its fourth sounds as sus2: seven right "sus" answers are hits, not confusions
      const r = analyzeChords(many(7, 'sus4', 'ok', { inversion: 1 })).rows[0];
      expect(r.shape).toBe('sus2');
      expect(r.hit).toBe(1);
      expect(r.top).toBeNull();
      expect(r.stage).toBe('solid');
    });
  });
});
