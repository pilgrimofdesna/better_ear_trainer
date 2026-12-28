import { describe, expect, it } from 'vitest';
import type { ProgressionTrialRec } from '../data/db';
import { UNSURE } from '../session/heard';
import { ProgressionModel, analyzeProgressions, chordLatencies, progressionHits, progressionOutcomes, progressionPatterns, rootMotion } from './progression';

const POOL = [0, 2, 4, 5, 7, 9];

function trial(index: number, roots: number[], answer: number[], at: Partial<ProgressionTrialRec> = {}): ProgressionTrialRec {
  const t0 = 1_000_000 + index * 20_000;
  const correct = roots.map((r, i) => r === answer[i]);
  return {
    sessionId: 1,
    exercise: 'progression',
    task: 'function',
    index,
    mode: 'major',
    pool: POOL,
    contextPlayed: index % 6 === 0,
    keyRun: index % 6,
    tonicPc: 0,
    detuneCents: 0,
    tonicHz: 130.81,
    timbre: 'pad',
    contextTimbre: 'epiano',
    step: 1.5,
    roots,
    qualities: roots.map(() => 'maj'),
    voiced: roots.map((r) => [r - 12, r, r + 4, r + 7]),
    selection: 'random',
    blockPos: 0,
    pairPos: 0,
    patterns: progressionPatterns('major', roots),
    answer,
    correct,
    allCorrect: correct.every(Boolean),
    tPresented: t0,
    tAudioStart: t0 + 4000,
    tAudioEnd: t0 + 8500,
    tPlays: [t0 + 4000],
    tInputs: roots.map((_, i) => t0 + 4000 + i * 1500 + 1200),
    tSubmit: t0 + 9000,
    rtMs: 500,
    sincePrevMs: null,
    replays: 0,
    contextReplays: 0,
    ...at,
  };
}

describe('scoring a progression', () => {
  it('names its chords and the moves between them', () => {
    expect(progressionPatterns('major', [0, 5, 0])).toEqual(['fn:M:0', 'fn:M:5', 'mv:M:0>5', 'mv:M:5>0']);
    expect(progressionPatterns('minor', [8])).toEqual(['fn:m:8']);
  });

  it('scores chord by chord; the hint makes none of them a clean hit', () => {
    expect(progressionHits(trial(0, [0, 5, 7], [0, 2, 7]))).toEqual([true, false, true]);
    expect(progressionHits(trial(0, [0, 5, 7], [0, 5, 7], { aided: 1 }))).toEqual([false, false, false]);
  });

  it('a move counts as missed when either chord was', () => {
    const errs = Object.fromEntries(progressionOutcomes(trial(0, [0, 5, 7], [0, 2, 7]), Infinity).map((o) => [o.key, o.err]));
    expect(errs).toEqual({ 'fn:M:0': 0, 'fn:M:5': 1, 'mv:M:0>5': 1, 'fn:M:7': 0, 'mv:M:5>7': 1 });
  });

  it('a right answer that needed a replay or the hint counts in part', () => {
    expect(progressionOutcomes(trial(0, [0], [0], { tPlays: [1, 2] }), Infinity)[0].err).toBeCloseTo(0.3);
    expect(progressionOutcomes(trial(0, [0], [0], { aided: 1 }), Infinity)[0].err).toBeCloseTo(0.6);
  });

  it('measures each answer from the moment its own chord began', () => {
    expect(chordLatencies(trial(0, [0, 5, 7], [0, 5, 7]))).toEqual([1200, 1200, 1200]);
    const early = trial(0, [0, 5], [0, 5]);
    early.tInputs[1] = early.tAudioStart + 1000; // pressed before the second chord sounded
    expect(chordLatencies(early)[1]).toBeNaN();
  });
});

describe('모르겠음', () => {
  const blank = () => trial(1, [0, 9, 7], [0, UNSURE, 7]);

  it('is a miss without being a confusion, and has no answer time', () => {
    expect(progressionHits(blank())).toEqual([true, false, true]);
    expect(progressionOutcomes(blank(), Infinity).find((o) => o.key === 'fn:M:9')!.err).toBe(1);
    expect(chordLatencies(blank()).map(Number.isFinite)).toEqual([true, false, true]);
    const model = new ProgressionModel(Array.from({ length: 6 }, blank));
    expect(model.errorRate('fn:M:9')).toBeGreaterThan(0.6);
    for (const r of POOL) expect(model.confused('major', 9, r)).toBe(0);
  });

  it('has its own count in the statistics', () => {
    const six = analyzeProgressions(Array.from({ length: 6 }, blank)).rows.find((r) => r.root === 9)!;
    expect(six).toMatchObject({ n: 6, hit: 0, unsure: 6, top: null, stage: 'weak' });
    expect(six.answers.size).toBe(0);
  });
});

describe('the weak-spot model', () => {
  it('finds the chord that is missed and what it is taken for', () => {
    const m = new ProgressionModel();
    for (let i = 0; i < 30; i++) m.add(trial(i, [0, 9, 5], [0, i % 3 ? 4 : 9, 5]));
    expect(m.errorRate('fn:M:9')).toBeGreaterThan(m.errorRate('fn:M:0') + 0.3);
    expect(m.weakest('fn:')[0].key).toBe('fn:M:9');
    expect(m.confused('major', 9, 4)).toBe(20);
    expect(m.confused('major', 4, 9)).toBe(20); // either way round
    expect(m.confused('minor', 9, 4)).toBe(0);
  });
});

describe('statistics', () => {
  const trials = Array.from({ length: 24 }, (_, i) => trial(i, [0, 9, 5], [0, i % 4 ? 4 : 9, 5], { selection: i % 2 ? 'biased' : 'random' }));
  const a = analyzeProgressions(trials);

  it('counts chords, whole questions and sessions', () => {
    expect(a).toMatchObject({ count: 24, chords: 72, sessions: 1, aided: 0 });
    expect(a.overall.random.n + a.overall.biased.n).toBe(72);
    expect(a.whole).toEqual({ ok: 6, n: 12 }); // the random half; every other one of those has vi right
  });

  it('says how firmly each chord is known, and what it is mixed up with', () => {
    const row = (root: number) => a.rows.find((r) => r.root === root)!;
    expect(row(0)).toMatchObject({ n: 24, hit: 1, stage: 'solid' });
    expect(row(9)).toMatchObject({ n: 24, hit: 0.25, stage: 'confused', top: { answer: 4, share: 1 } });
    // iii was never asked, so it has no row, but pressing it is not lost: vi's answers show it
    expect(a.rows.map((r) => r.root)).toEqual([0, 5, 9]);
    expect(row(9).answers.get(4)).toBe(18);
  });

  it('splits by root motion, place in the question and questions since the context', () => {
    expect(a.motion.third).toEqual({ ok: 24 + 6, n: 48 }); // I to vi and vi to IV
    expect(a.place.map((r) => r.n)).toEqual([24, 24, 24]);
    expect(a.sinceKey.map((r) => r.n)).toEqual([12, 24, 36]);
  });

  it('calls a root motion by its shorter way round', () => {
    expect([[0, 7], [0, 5], [9, 5], [5, 7], [11, 0], [0, 6]].map(([x, y]) => rootMotion(x, y))).toEqual(['fourth', 'fourth', 'third', 'step', 'step', 'fourth']);
  });

  it('is empty for an empty log', () => {
    expect(analyzeProgressions([])).toMatchObject({ count: 0, chords: 0, rows: [], sessions: 0 });
  });
});
