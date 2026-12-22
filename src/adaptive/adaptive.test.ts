import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY, WeaknessModel, latency, noteLatencies, outcomes, trialOk, units, withHints } from './model';
import { analyze, keyHold, mastery, nightOf, nightPoints, patternHits, pct, wilson } from './stats';
import { buildQuestion, type Question } from '../session/question';
import { DEFAULTS, type Settings } from '../settings';
import { pc } from '../music/theory';
import type { SessionRec, TrialRec } from '../data/db';

function record(q: Question, answer: number[], i: number, latencyMs = 1500, at: Partial<TrialRec> = {}): TrialRec {
  const t0 = 1_000_000 + i * 10_000;
  const correct = q.target.map((s, k) => pc(s) === answer[k]);
  return {
    sessionId: 1 + Math.floor(i / 40),
    exercise: q.exercise,
    index: i,
    mode: q.mode,
    choiceSet: q.choiceSet,
    degreePool: q.degreePool,
    contextPlayed: !!q.context,
    contextKind: q.context?.kind,
    drone: q.drone,
    tonicPc: q.tonicPc,
    detuneCents: q.detuneCents,
    tonicHz: q.tonicHz,
    timbre: q.timbre,
    contextTimbre: q.contextTimbre,
    noteDur: q.noteDur,
    target: q.target,
    registerOctave: q.registerOctave,
    selection: q.slot.selection,
    blockPos: q.slot.blockPos,
    pairPos: q.slot.pairPos,
    biasPattern: q.biasPattern,
    patterns: q.patterns,
    answer,
    correct,
    allCorrect: correct.every(Boolean),
    tPresented: t0,
    tAudioStart: t0 + 3000,
    tAudioEnd: t0 + 4000,
    tPlays: [t0 + 3000],
    tInputs: answer.map((_, k) => t0 + 3000 + k * q.noteDur * 1000 + latencyMs),
    tSubmit: t0 + 3000 + latencyMs,
    rtMs: latencyMs - 1000,
    sincePrevMs: 10_000,
    replays: 0,
    contextReplays: 0,
    probes: 0,
    ...at,
  };
}

/** A user who hears everything except 4, and answers "4" whenever unsure about 3 or 4. */
const answerOf = (target: number) => {
  const p = pc(target);
  if (p === 5 || p === 4) return Math.random() < 0.5 ? 5 : 4;
  return p;
};

describe('block schedule', () => {
  it('mixes two random and two biased per block', () => {
    const s = new BlockSchedule();
    for (let b = 0; b < 50; b++) {
      const block = [s.next(), s.next(), s.next(), s.next()];
      const sel = block.map((x) => x.selection).join(',');
      expect(['random,random,biased,biased', 'biased,biased,random,random']).toContain(sel);
      expect(block.map((x) => x.pairPos)).toEqual([0, 1, 0, 1]);
    }
  });
});

describe('adaptive single-note training', () => {
  it('biased questions concentrate on the weak degrees and stats correct for guessing', () => {
    const model = new WeaknessModel();
    const schedule = new BlockSchedule();
    const trials: TrialRec[] = [];
    let prev = null as Question | null;
    for (let i = 0; i < 600; i++) {
      const q = buildQuestion({
        exercise: 'single',
        s: DEFAULTS,
        slot: schedule.next(),
        model,
        index: i,
        prevRef: prev,
        prevTargetPc: prev ? pc(prev.target[0]) : null,
      });
      const t = record(q, [answerOf(q.target[0])], i);
      model.add(t);
      trials.push(t);
      prev = q;
    }
    const share = (sel: string) => {
      const ts = trials.filter((t) => t.selection === sel);
      return ts.filter((t) => [4, 5].includes(pc(t.target[0]))).length / ts.length;
    };
    // random: 2/7 of questions are 3 or 4; biased should be well above that
    expect(share('random')).toBeLessThan(0.45);
    expect(share('biased')).toBeGreaterThan(0.5);

    const a = analyze(trials);
    const four = a.degrees.find((d) => d.pc === 5)!;
    const three = a.degrees.find((d) => d.pc === 4)!;
    const one = a.degrees.find((d) => d.pc === 0)!;
    expect(four.hit).toBeGreaterThan(0.35);
    expect(four.corrected).toBeLessThan(four.hit); // false alarms pull it down
    expect(one.corrected).toBeGreaterThan(0.9);
    expect(three.dprime).toBeLessThan(one.dprime);
    // the weakest pattern targets 3 or 4 (also as "4 after x")
    expect(a.weak[0].key).toMatch(/^(deg|reg|tim|ctx):M:(4|5)\b/);
  });
});

describe('adaptive dictation', () => {
  it('biased melodies include the weak degree more often', () => {
    const model = new WeaknessModel();
    const schedule = new BlockSchedule();
    const s = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 4 } };
    const counts = { random: [0, 0], biased: [0, 0] };
    let prev = null as Question | null;
    for (let i = 0; i < 160; i++) {
      const q = buildQuestion({ exercise: 'dictation', s, slot: schedule.next(), model, index: i, prevRef: prev, prevTargetPc: null });
      model.add(record(q, q.target.map(answerOf), i));
      const c = counts[q.slot.selection];
      c[0] += q.target.filter((x) => pc(x) === 5).length;
      c[1] += q.target.length;
      prev = q;
    }
    expect(counts.biased[0] / counts.biased[1]).toBeGreaterThan(counts.random[0] / counts.random[1]);
  });
});

// ---- simulated users over many sessions ----

/** Deterministic Math.random so the simulations below give the same numbers on every run. */
function seed(n: number) {
  let a = n >>> 0;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
}

const wrongChoice = (q: Question, target: number) => {
  const others = q.choiceSet.filter((c) => c !== pc(target));
  return others[Math.floor(Math.random() * others.length)];
};

interface SimOpts {
  exercise: 'single' | 'dictation';
  s?: Settings;
  sessions: number;
  perSession: number;
  /** answer for each target note; `prev` is the previous question of the same session */
  answer: (q: Question, prev: Question | null) => number[];
  at?: Partial<TrialRec>;
}

/** The same record `ms` later. */
function later(t: TrialRec, ms: number): TrialRec {
  const on = (x: number) => x + ms;
  return { ...t, tPresented: on(t.tPresented), tAudioStart: on(t.tAudioStart), tAudioEnd: on(t.tAudioEnd), tSubmit: on(t.tSubmit), tPlays: t.tPlays?.map(on), tInputs: t.tInputs.map(on) };
}
const DAY = 86_400_000;

/** Runs sessions the way the trainer does: model rebuilt from history, fresh schedule per session. One session a day, always at the same hour. */
function simulate(o: SimOpts): TrialRec[] {
  const s = o.s ?? DEFAULTS;
  const trials: TrialRec[] = [];
  for (let si = 0; si < o.sessions; si++) {
    const model = new WeaknessModel(trials);
    const schedule = new BlockSchedule();
    let prev: Question | null = null;
    for (let k = 0; k < o.perSession; k++) {
      const q = buildQuestion({
        exercise: o.exercise,
        s,
        slot: schedule.next(),
        model,
        index: k,
        prevRef: prev,
        prevTargetPc: prev ? pc(prev.target[prev.target.length - 1]) : null,
      });
      const t = later(record(q, o.answer(q, prev), k, 1500, { sessionId: si + 1, index: k, ...o.at }), si * DAY);
      model.add(t);
      trials.push(t);
      prev = q;
    }
  }
  return trials;
}

const sum = (rs: { ok: number; n: number }[]) => rs.reduce((a, r) => ({ ok: a.ok + r.ok, n: a.n + r.n }), { ok: 0, n: 0 });

describe('weak-pattern trend', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stays flat at the recent end for a user with no weakness and no learning', () => {
    const early: { ok: number; n: number }[] = [];
    const recent: { ok: number; n: number }[] = [];
    for (const k of [1, 2, 3, 4]) {
      seed(k);
      const flat = (q: Question) => [Math.random() < 0.75 ? pc(q.target[0]) : wrongChoice(q, q.target[0])];
      const a = analyze(simulate({ exercise: 'single', sessions: 30, perSession: 40, answer: flat }));
      expect(a.nights).toHaveLength(30);
      early.push(...a.nights.slice(1, 20).map((p) => p.weakRandom));
      recent.push(...a.nights.slice(-3).map((p) => p.weakRandom));
    }
    const e = sum(early);
    const r = sum(recent);
    expect(r.n).toBeGreaterThan(40);
    // a weak set picked from the final model drags this to ~35-45%; picked prospectively it stays near 75%
    expect(pct(r)).toBeGreaterThan(0.6);
    expect(Math.abs(pct(r) - pct(e))).toBeLessThan(0.15);
  });

  it('flags a trial as weak from earlier trials only', () => {
    seed(21);
    const flat = (q: Question) => [Math.random() < 0.75 ? pc(q.target[0]) : wrongChoice(q, q.target[0])];
    const trials = simulate({ exercise: 'single', sessions: 12, perSession: 40, answer: flat });
    const last = trials[trials.length - 1].sessionId;
    // the same log with the last session's results reversed
    const flipped = trials.map((t) => (t.sessionId === last ? { ...t, correct: t.correct.map((c) => !c), allCorrect: !t.allCorrect } : t));
    expect(analyze(flipped).nights.slice(0, -1)).toEqual(analyze(trials).nights.slice(0, -1));
  });
});

describe('sequential effects', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows no gap after right vs wrong answers for a history-independent user', () => {
    seed(7);
    // never hears 4 (pc 5), always right otherwise; the previous question plays no part
    const user = (q: Question) => [pc(q.target[0]) === 5 ? wrongChoice(q, q.target[0]) : pc(q.target[0])];
    const a = analyze(simulate({ exercise: 'single', sessions: 75, perSession: 40, answer: user }));
    const { afterOk, afterBad } = a.sequential;
    expect(afterBad.n).toBeGreaterThan(50);
    // pooled over biased questions too, this gap is large: misses cluster on biased pairs
    expect(Math.abs(pct(afterOk) - pct(afterBad))).toBeLessThan(0.1);
  });

  it('classifies transitions by the question that really came before', () => {
    seed(11);
    // right only right after a question of the same mode
    const user = (q: Question, prev: Question | null) => [
      prev && prev.slot.selection === q.slot.selection ? pc(q.target[0]) : wrongChoice(q, q.target[0]),
    ];
    const trials = simulate({ exercise: 'single', sessions: 20, perSession: 40, answer: user });
    const a = analyze(trials);
    expect(a.overall.first.n).toBeGreaterThan(0);
    expect(a.overall.first.ok).toBe(0);
    expect(a.overall.clean.ok).toBe(a.overall.clean.n);
    expect(a.overall.sessionFirst.ok).toBe(0);
    // RR|RR block boundaries: some pairPos-0 random questions follow a random one
    const secondOfPair = trials.filter((t) => t.selection === 'random' && t.pairPos === 1).length;
    expect(a.overall.clean.n).toBeGreaterThan(secondOfPair);
    // the headline tiles follow the clean toggle
    expect(pct(a.overall.random)).toBeLessThan(1);
    const c = analyze(trials, { cleanOnly: true });
    expect(c.overall.random.ok).toBe(c.overall.random.n);
    expect(c.overall.biased.ok).toBe(c.overall.biased.n);
  });
});

describe('dictation patterns', () => {
  afterEach(() => vi.restoreAllMocks());
  const s5 = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 5 } };

  it('learns a middle-note weakness through the position pattern', () => {
    seed(3);
    const user = (q: Question) => q.target.map((x, i) => (i === 2 ? wrongChoice(q, x) : pc(x)));
    const trials = simulate({ exercise: 'dictation', s: s5, sessions: 8, perSession: 40, answer: user });
    const model = new WeaknessModel(trials);
    const posRate = (i: number) => {
      const ks = [0, 2, 4, 5, 7, 9, 11].map((p) => `pos:M:${p}@${i}`).filter((k) => model.evidence(k) > 1);
      return ks.reduce((a, k) => a + model.errorRate(k), 0) / ks.length;
    };
    expect(posRate(2)).toBeGreaterThan(0.8);
    expect(posRate(1)).toBeLessThan(0.2);
    expect(posRate(3)).toBeLessThan(0.2);
    const weak = analyze(trials).weak;
    expect(weak[0].key).toMatch(/^pos:M:\d+@2$/);
    expect(weak.filter((w) => /^pos:M:\d+@2$/.test(w.key)).length).toBeGreaterThanOrEqual(3);
  });

  it('leaves hinted notes out of every score', () => {
    seed(5);
    const s4 = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 4, firstHint: true } };
    // the hinted first note is always right; the rest is a coin flip
    const user = (q: Question) => q.target.map((x, i) => (i === 0 || Math.random() < 0.5 ? pc(x) : wrongChoice(q, x)));
    const trials = simulate({ exercise: 'dictation', s: s4, sessions: 10, perSession: 40, answer: user, at: { hinted: [0] } });
    const scoredNotes = trials.length * 3;

    const a = analyze(trials);
    expect(a.degrees.reduce((x, d) => x + d.n, 0)).toBe(scoredNotes);
    expect([...a.confusion.values()].reduce((x, y) => x + y, 0)).toBe(scoredNotes);
    expect(a.overall.random.n + a.overall.biased.n).toBe(scoredNotes);
    // melodies start on 1/3/5; counting the hint would lift those degrees well above 50%
    const tonic = a.degrees.find((d) => d.pc === 0)!;
    expect(tonic.hit).toBeGreaterThan(0.38);
    expect(tonic.hit).toBeLessThan(0.62);

    const model = new WeaknessModel(trials);
    for (const p of [0, 4, 7]) expect(model.evidence(`pos:M:${p}@0`)).toBe(0);
    expect(model.errorRate('deg:M:0')).toBeGreaterThan(0.35);

    const t = trials[0];
    expect(noteLatencies(t)[0]).toBeNaN();
    expect(patternHits(t, [`pos:M:${pc(t.target[0])}@0`])).toEqual([]);
    expect(units(t)).toHaveLength(3);
    // a mistyped hint note doesn't fail the melody
    const mistyped = { ...t, answer: [99, ...t.target.slice(1).map(pc)], correct: [false, true, true, true], allCorrect: false };
    expect(trialOk(mistyped)).toBe(true);
    expect(outcomes(mistyped, Infinity).every((o) => o.err === 0)).toBe(true);
  });

  it('recovers the hint flag of old records from the session settings', () => {
    seed(9);
    const trials = simulate({ exercise: 'dictation', sessions: 2, perSession: 4, answer: (q) => q.target.map(pc) });
    const sessions = [
      { id: 1, exercise: 'dictation', settings: { dictation: { firstHint: true } } },
      { id: 2, exercise: 'dictation', settings: { dictation: { firstHint: false } } },
    ] as SessionRec[];
    const out = withHints(trials, sessions);
    expect(out.filter((t) => t.sessionId === 1).every((t) => t.hinted?.[0] === 0)).toBe(true);
    expect(out.filter((t) => t.sessionId === 2).every((t) => !t.hinted)).toBe(true);
  });
});

describe('latency', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is measured from the first presentation and never negative', () => {
    seed(13);
    const s4 = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 4 } };
    const [base] = simulate({ exercise: 'dictation', s: s4, sessions: 1, perSession: 1, answer: (q) => q.target.map(pc) });
    const T = base.tAudioStart;
    const dur = base.noteDur * 1000;
    // notes 1-2 entered, a replay at T+6 s, notes 3-4 entered after it
    const replayed = { ...base, tPlays: [T, T + 6120], replays: 1, tInputs: [T + 3000, T + 3500, T + 9000, T + 9500] };
    expect(noteLatencies(replayed)).toEqual([3000, 3500 - dur, 9000 - 2 * dur, 9500 - 3 * dur]);
    // a replayed correct answer counts as shaky even when quick
    expect(outcomes(replayed, Infinity).every((o) => o.err === 0.3)).toBe(true);
    // an input before its note sounded is not a reaction to it
    const early = { ...base, tInputs: [T + 200, T + 300, T + 3000, T + 3100] };
    expect(noteLatencies(early)[1]).toBeNaN();
    expect(noteLatencies(early)[0]).toBe(200);
    // old records: the onset was overwritten by a replay, so nothing can be measured
    const legacy = { ...replayed, tPlays: undefined, tAudioStart: T + 6120 };
    expect(noteLatencies(legacy).every(Number.isNaN)).toBe(true);
    expect(latency(legacy)).toBeNaN();
    const a = analyze([legacy]);
    expect(a.rtBins.reduce((x, b) => x + b.r.n, 0)).toBe(0);
    expect(a.degrees.every((d) => Number.isNaN(d.medianRt))).toBe(true);
  });
});

describe('condition spread', () => {
  afterEach(() => vi.restoreAllMocks());

  it('bands tonic height by the nearest semitone, low to high', () => {
    seed(17);
    const [base] = simulate({ exercise: 'single', sessions: 1, perSession: 1, answer: (q) => [pc(q.target[0])] });
    const hz = (p: number, cents: number) => 130.8128 * 2 ** ((p + cents / 100) / 12);
    const ts = [
      { p: 9, c: 0 },
      { p: 3, c: -49 },
      { p: 3, c: 49 },
      { p: 2, c: 49 },
      { p: 6, c: 0 },
      { p: 11, c: 49 },
      { p: 0, c: -49 },
    ].map(({ p, c }, i) => ({ ...base, index: i, tonicPc: p, detuneCents: c, tonicHz: hz(p, c) }));
    const rows = analyze(ts).conditions.tonic;
    expect(rows.map((r) => r.k)).toEqual(['낮음 (C3–D3)', '중저 (D♯3–F3)', '중고 (F♯3–G♯3)', '높음 (A3–B3)']);
    expect(rows.map((r) => r.r.n)).toEqual([2, 2, 1, 2]);
  });
});

describe('a few early misses do not pin the biased half', () => {
  it('a now-perfect user who first missed 1 and 3 is soon asked every degree again', () => {
    const model = new WeaknessModel([], 150, SELECTION_RECENCY);
    const schedule = new BlockSchedule();
    let prev = null as Question | null;
    const ask = (i: number) =>
      buildQuestion({ exercise: 'single', s: DEFAULTS, slot: schedule.next(), model, index: i, prevRef: prev, prevTargetPc: prev ? pc(prev.target[0]) : null });
    // 40 questions where 1 and 3 are always missed (mis-taps, getting used to the app)
    for (let i = 0; i < 40; i++) {
      const q = ask(i);
      const p = pc(q.target[0]);
      model.add(record(q, [p === 0 || p === 4 ? 7 : p], i));
      prev = q;
    }
    // then 120 perfect answers; look at the last 80
    const biased: number[] = [];
    let repeats = 0;
    for (let i = 40; i < 160; i++) {
      const q = ask(i);
      const p = pc(q.target[0]);
      if (q.slot.selection === 'biased') {
        if (prev && pc(prev.target[0]) === p) repeats++;
        if (i >= 80) biased.push(p);
      }
      model.add(record(q, [p], i));
      prev = q;
    }
    const share13 = biased.filter((p) => p === 0 || p === 4).length / biased.length;
    expect(repeats).toBe(0); // never the note just asked
    expect(share13).toBeLessThan(0.6); // 2 of 7 degrees: 0.29 when unbiased
    expect(new Set(biased).size).toBeGreaterThanOrEqual(6);
  });
});

// ---- v0.9: mode-specific weakness, contrast pairs, re-asks, difficulty, new scoring ----

describe('weakness is tracked per mode', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a degree that only fails in minor is weak there and fine in major', () => {
    seed(31);
    const s = { ...DEFAULTS, single: { ...DEFAULTS.single, modes: ['major', 'minor'] as ('major' | 'minor')[], preset: 'chromatic' as const } };
    // 6 (pc 9) is always missed in minor (answered as ♭6) and always right in major
    const user = (q: Question) => [q.mode === 'minor' && pc(q.target[0]) === 9 ? 8 : pc(q.target[0])];
    const trials = simulate({ exercise: 'single', s, sessions: 6, perSession: 40, answer: user });
    const model = new WeaknessModel(trials);
    expect(model.errorRate('deg:m:9')).toBeGreaterThan(0.7);
    expect(model.errorRate('deg:M:9')).toBeLessThan(0.25);
    expect(model.confusions('minor', 9)[0].answer).toBe(8);
    expect(model.confuser('minor', 9, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toBe(8);
    expect(model.confuser('major', 9, [0, 2, 4, 5, 7, 9, 11])).toBeNull();
    const row = mastery(trials).find((r) => r.mode === 'minor' && r.pc === 9)!;
    expect(row.stage).toBe('confused');
    expect(row.top!.answer).toBe(8);
    expect(mastery(trials).find((r) => r.mode === 'major' && r.pc === 9)!.stage).toBe('solid');
  });
});

describe('weak-spot pairs', () => {
  afterEach(() => vi.restoreAllMocks());
  const chromatic = { ...DEFAULTS, single: { ...DEFAULTS.single, preset: 'chromatic' as const } };

  function run(n: number, answer: (q: Question) => number, s: Settings = chromatic) {
    const model = new WeaknessModel([], 150, SELECTION_RECENCY);
    const schedule = new BlockSchedule();
    const retries = new RetryQueue();
    const qs: Question[] = [];
    const recs: TrialRec[] = [];
    let prev: Question | null = null;
    for (let i = 0; i < n; i++) {
      const q = buildQuestion({ exercise: 'single', s, slot: schedule.next(), model, index: i, prevRef: prev, prevTargetPc: prev ? pc(prev.target[0]) : null, prev, retries });
      const t = record(q, [answer(q)], i);
      model.add(t);
      if (!t.allCorrect) retries.miss(q.mode, pc(q.target[0]), i, { register: q.registerOctave, timbre: q.timbre });
      else if (q.biasPattern?.startsWith('retry:')) retries.pass(q.mode, pc(q.target[0]), i);
      qs.push(q);
      recs.push(t);
      prev = q;
    }
    return { qs, recs };
  }

  it('the second weak-spot question asks the confused partner in the same key', () => {
    seed(41);
    // ♯4 (6) is always heard as ♭6 (8); everything else is right
    const { qs } = run(400, (q) => (pc(q.target[0]) === 6 ? 8 : pc(q.target[0])));
    const pairs = qs.filter((q, i) => i > 100 && q.biasPattern?.startsWith('pair:'));
    expect(pairs.length).toBeGreaterThan(20);
    let afterSharp4 = 0;
    for (const q of pairs) {
      const first = qs[qs.indexOf(q) - 1];
      expect(q.slot.pairPos).toBe(1);
      expect(first.slot.selection).toBe('biased');
      // same key, register and timbre: only the degree differs
      expect(q.tonicHz).toBe(first.tonicHz);
      expect(q.mode).toBe(first.mode);
      expect(q.registerOctave).toBe(first.registerOctave);
      expect(q.timbre).toBe(first.timbre);
      expect(pc(q.target[0])).not.toBe(pc(first.target[0]));
      if (pc(first.target[0]) === 6) {
        afterSharp4++;
        expect(pc(q.target[0])).toBe(8);
      }
    }
    expect(afterSharp4).toBeGreaterThan(15);
  });

  it('a missed degree comes back within a few questions, in another key, never back to back', () => {
    seed(43);
    // one stubborn miss: 7 (11) is wrong the first time it is ever asked, right afterwards
    let missed = false;
    const { qs } = run(200, (q) => {
      const p = pc(q.target[0]);
      if (p === 11 && !missed) {
        missed = true;
        return 0;
      }
      return p;
    });
    const at = qs.findIndex((q) => pc(q.target[0]) === 11);
    const again = qs.findIndex((q, i) => i > at && q.biasPattern === 'retry:M:11');
    expect(again).toBeGreaterThanOrEqual(at + RetryQueue.SOON);
    expect(again).toBeLessThanOrEqual(at + RetryQueue.SOON + 6); // the next weak-spot slot once due
    expect(qs[again].tonicHz).not.toBe(qs[at].tonicHz);
    expect(qs[again].registerOctave).toBe(qs[at].registerOctave); // same sound, new key
    // and once more after a longer gap, then never again as a retry
    const retries = qs.map((q, i) => (q.biasPattern === 'retry:M:11' ? i : -1)).filter((i) => i >= 0);
    expect(retries).toHaveLength(2);
    expect(retries[1]).toBeGreaterThanOrEqual(retries[0] + RetryQueue.LATER);
  });

  it('a degree that mostly fails is asked where it works, not where it is worst', () => {
    seed(47);
    // 4 (5) is heard only in the middle register
    const user = (q: Question) => (pc(q.target[0]) === 5 && q.registerOctave !== 0 ? 4 : pc(q.target[0]));
    const { qs } = run(600, user, DEFAULTS);
    const late = qs.filter((q, i) => i > 200 && q.biasPattern === 'deg:M:5');
    expect(late.length).toBeGreaterThan(15);
    const easy = late.filter((q) => q.biasLevel === 'easy');
    // while it is failing, the weak-spot question goes to the register that works
    expect(easy.length).toBeGreaterThan(5);
    expect(easy.filter((q) => q.registerOctave === 0).length / easy.length).toBeGreaterThan(0.8);
  });
});

describe('dictation composition', () => {
  afterEach(() => vi.restoreAllMocks());
  const base = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, preset: 'chromatic' as const, length: 2 } };
  const build = (s: Settings, i = 0) =>
    buildQuestion({ exercise: 'dictation', s, slot: { selection: 'random', blockPos: 0, pairPos: 0 }, model: new WeaknessModel(), index: i, prevRef: null, prevTargetPc: null });
  const chromaticLines = (s: Settings, n = 400) => {
    let c = 0;
    for (let i = 0; i < n; i++) if (build(s).target.some((x) => ![0, 2, 4, 5, 7, 9, 11].includes(pc(x)))) c++;
    return c / n;
  };

  it('the share of melodies with a chromatic degree follows the setting', () => {
    seed(51);
    const at = (share: number) => chromaticLines({ ...base, dictation: { ...base.dictation, chromaticShare: share } });
    expect(at(0)).toBe(0);
    expect(at(0.3)).toBeGreaterThan(0.2);
    expect(at(0.3)).toBeLessThan(0.4);
    expect(at(1)).toBe(1);
  });

  it('a higher leap setting gives fewer stepwise moves', () => {
    seed(53);
    const steps = (leapBias: number) => {
      const s = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 4, leapBias } };
      let step = 0;
      let all = 0;
      for (let i = 0; i < 200; i++) {
        const t = build(s).target;
        for (let j = 1; j < t.length; j++) {
          all++;
          if (Math.abs(t[j] - t[j - 1]) <= 2) step++;
        }
      }
      return step / all;
    };
    expect(steps(1)).toBeLessThan(steps(0) - 0.12);
  });

  it('"last note only" asks one note and spaces notes when a gap is set', () => {
    seed(55);
    const s = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 3, answer: 'last' as const, gap: 'rest' as const } };
    const q = build(s);
    expect(q.unasked).toEqual([0, 1]);
    expect(q.noteIoi).toBeCloseTo(q.noteDur * 1.7, 9);
    const mix = { ...s, dictation: { ...s.dictation, answer: 'mix' as const, gap: 'none' as const } };
    const kinds = new Set(Array.from({ length: 60 }, () => build(mix).unasked.length));
    expect([...kinds].sort()).toEqual([0, 2]);
    const plain = build(mix);
    expect(plain.noteIoi).toBe(plain.noteDur); // no gap: onset to onset equals the note length
  });
});

describe('scoring of unasked notes and hinted answers', () => {
  afterEach(() => vi.restoreAllMocks());

  it('unasked notes are never scored, and latency follows the note that was asked', () => {
    seed(61);
    const s3 = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 3 } };
    const [base] = simulate({ exercise: 'dictation', s: s3, sessions: 1, perSession: 1, answer: (q) => q.target.map(pc) });
    const T = base.tAudioStart;
    const ioi = base.noteDur * 1.7;
    const t: TrialRec = {
      ...base,
      unasked: [0, 1],
      noteIoi: ioi,
      noteGap: 'rest',
      answer: [-1, -1, pc(base.target[2])],
      correct: [false, false, true],
      allCorrect: true,
      tInputs: [T + 2 * ioi * 1000 + 900],
    };
    expect(units(t)).toEqual([true]);
    expect(trialOk(t)).toBe(true);
    const lat = noteLatencies(t);
    expect(lat[0]).toBeNaN();
    expect(lat[1]).toBeNaN();
    expect(lat[2]).toBeCloseTo(900, 6);
    const a = analyze([t]);
    expect(a.degrees.reduce((x, d) => x + d.n, 0)).toBe(1);
    expect(a.conditions.answerMode[0].k).toBe('마지막 음만');
    expect(a.conditions.gap[0].k).toBe('음 사이 쉼');
    expect(outcomes(t, Infinity).every((o) => o.err === 0)).toBe(true);
    // the model only learns about the asked note
    const model = new WeaknessModel([t]);
    expect(model.evidence(`pos:M:${pc(base.target[0])}@0`)).toBe(0);
    expect(model.evidence(`pos:M:${pc(base.target[2])}@2`)).toBe(1);
  });

  it('a right answer after the hint button is not a clean hit', () => {
    seed(63);
    const [base] = simulate({ exercise: 'single', sessions: 1, perSession: 1, answer: (q) => [pc(q.target[0])] });
    const aided = { ...base, aided: 1 };
    expect(units(base)).toEqual([true]);
    expect(units(aided)).toEqual([false]);
    expect(outcomes(aided, Infinity).every((o) => o.err === 0.6)).toBe(true);
    const a = analyze([base, { ...aided, index: 1 }]);
    expect(a.aided).toBe(1);
    expect(a.degrees[0].hit).toBe(0.5);
  });
});

describe('dictation error types', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tells a shifted line from a wrong first note and a wrong later note', () => {
    seed(71);
    const s2 = { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 2 } };
    const [base] = simulate({ exercise: 'dictation', s: s2, sessions: 1, perSession: 1, answer: (q) => q.target.map(pc) });
    const mk = (target: number[], answer: number[], index: number): TrialRec => ({
      ...base,
      index,
      target,
      answer,
      correct: target.map((x, i) => pc(x) === answer[i]),
      allCorrect: target.every((x, i) => pc(x) === answer[i]),
    });
    const a = analyze([
      mk([4, 5], [4, 5], 0), // right
      mk([4, 5], [2, 3], 1), // both a whole tone low: interval kept
      mk([4, 5], [9, 5], 2), // first wrong, second right
      mk([4, 5], [4, 7], 3), // first right, second wrong: right direction, wrong size
      mk([7, 4], [7, 5], 4), // a third down answered as a second down
    ]);
    expect(a.errorTypes).toEqual({ ok: 1, shifted: 1, firstWrong: 1, laterWrong: 2 });
    expect(a.moves.step.n).toBe(4);
    expect(a.moves.third.n).toBe(1);
    expect(a.moveShape.n).toBe(5);
    expect(a.moveShape.direction).toBe(4); // 9→5 goes down where the line went up
    expect(a.moveShape.size).toBe(2);
    expect(a.afterNote.ok.n).toBe(3);
    expect(a.afterNote.bad.n).toBe(2);
  });
});

describe('wilson interval', () => {
  it('is wide for few answers and narrow for many', () => {
    const [lo, hi] = wilson(3, 6);
    expect(hi - lo).toBeGreaterThan(0.5);
    const [lo2, hi2] = wilson(300, 600);
    expect(hi2 - lo2).toBeLessThan(0.1);
    expect(wilson(0, 0)).toEqual([0, 1]);
    expect(wilson(10, 10)[1]).toBe(1);
  });
});

describe('nights', () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).getTime();

  it('run from noon to noon, so one sitting past midnight is one night', () => {
    expect(nightOf(at(20, 23))).toBe(nightOf(at(21, 2)));
    expect(nightOf(at(20, 13))).toBe(nightOf(at(21, 11)));
    expect(nightOf(at(21, 13))).toBe(nightOf(at(20, 13)) + 1);
  });

  it('the trend has one point a night, random questions only', () => {
    const t = (tPresented: number, ok: boolean, selection: 'random' | 'biased' = 'random') => ({ tPresented, ok, selection });
    const points = nightPoints([t(at(20, 23), true), t(at(21, 1), false), t(at(21, 2), true, 'biased'), t(at(21, 22), true)], (x) => [x.ok]);
    expect(points.map((p) => p.random)).toEqual([{ ok: 1, n: 2 }, { ok: 1, n: 1 }]);
  });
});

describe('how well a key holds', () => {
  const run = (hits: boolean[], at: (i: number) => Partial<TrialRec> = () => ({})): TrialRec[] => {
    const slot = { selection: 'random' as const, blockPos: 0, pairPos: 0 };
    return hits.map((ok, i) => {
      const q = buildQuestion({ exercise: 'single', s: { ...DEFAULTS, contextEvery: 12 }, slot, model: new WeaknessModel([]), index: i, prevRef: null, prevTargetPc: null });
      const p = pc(q.target[0]);
      return record(q, [ok ? p : (p + 1) % 12], i, 1500, { sessionId: 1, contextPlayed: i === 0, drone: false, ...at(i) });
    });
  };
  const ns = (h: { since: { n: number }[] }) => h.since.map((r) => r.n);

  it('counts random questions by how many came after the context', () => {
    const { none, drone } = keyHold(run(Array(12).fill(true)));
    expect(ns(none)).toEqual([1, 3, 4, 4]);
    expect(ns(drone)).toEqual([0, 0, 0, 0]);
  });

  it('hearing the context again, or a new session, starts the count anew', () => {
    expect(ns(keyHold(run(Array(6).fill(true), (i) => (i === 3 ? { contextReplays: 1 } : {}))).none)).toEqual([2, 4, 0, 0]);
    expect(ns(keyHold(run(Array(6).fill(true), (i) => ({ sessionId: i < 3 ? 1 : 2 }))).none)).toEqual([2, 4, 0, 0]);
  });

  it('looks at the answer after two alike in a row', () => {
    const { none } = keyHold(run([true, true, false, false, false, true]));
    expect(none.after.hits).toEqual({ ok: 0, n: 1 }); // hit hit > miss
    expect(none.after.misses).toEqual({ ok: 1, n: 2 }); // miss miss > miss, miss miss > hit
  });

  it('keeps questions over a drone apart', () => {
    const { none, drone } = keyHold(run([true, true, true], () => ({ drone: true })));
    expect(none.after.hits.n).toBe(0);
    expect(drone.after.hits).toEqual({ ok: 1, n: 1 });
  });
});
