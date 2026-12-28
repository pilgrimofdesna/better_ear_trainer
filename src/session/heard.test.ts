import { describe, expect, it } from 'vitest';
import type { TrialRec } from '../data/db';
import { WeaknessModel, noteLatencies, outcomes, trialOk, units } from '../adaptive/model';
import { analyze, heardReport, mastery, pct } from '../adaptive/stats';
import { buildQuestion } from './question';
import { UNSURE, heardAs } from './heard';
import { DEFAULTS, type Settings } from '../settings';
import { pc, type Mode } from '../music/theory';

const ALL = Array.from({ length: 12 }, (_, p) => p);
let made = 0;

/** One answered question: the notes asked and what was pressed for each. */
function trial(target: number[], answer: number[], at: Partial<TrialRec> = {}): TrialRec {
  const i = made++;
  const t0 = 1_780_000_000_000 + i * 20_000;
  const correct = target.map((s, k) => pc(s) === answer[k]);
  return {
    sessionId: 1,
    exercise: target.length > 1 ? 'dictation' : 'single',
    index: i,
    mode: 'minor',
    choiceSet: ALL,
    degreePool: ALL,
    contextPlayed: true,
    contextKind: 'cadence',
    drone: false,
    tonicPc: 0,
    detuneCents: 0,
    tonicHz: 130.81,
    timbre: 'glass',
    contextTimbre: 'glass',
    noteDur: 0.5,
    target,
    registerOctave: 0,
    selection: 'random',
    blockPos: 0,
    pairPos: 0,
    patterns: [],
    answer,
    correct,
    allCorrect: correct.every(Boolean),
    tPresented: t0,
    tAudioStart: t0 + 3000,
    tAudioEnd: t0 + 4000,
    tPlays: [t0 + 3000],
    tInputs: answer.map((_, k) => t0 + 3000 + k * 500 + 1500),
    tSubmit: t0 + 3000 + (answer.length - 1) * 500 + 1500,
    rtMs: 500,
    sincePrevMs: null,
    replays: 0,
    contextReplays: 0,
    probes: 0,
    ...at,
  };
}
const times = <T,>(n: number, make: () => T) => Array.from({ length: n }, make);

describe('every tone can be answered', () => {
  it('whatever the set, the mode, the drone and the way of answering; what is asked stays the set', () => {
    for (const exercise of ['single', 'dictation'] as const)
      for (const preset of ['triad', 'diatonic', 'chromatic'] as const)
        for (const mode of ['major', 'minor'] as Mode[])
          for (const drone of [false, true])
            for (const keys of [false, true]) {
              const s: Settings = structuredClone(DEFAULTS);
              Object.assign(s[exercise], { preset, modes: [mode], drone, keys });
              const q = buildQuestion({ exercise, s, slot: { selection: 'random', blockPos: 0, pairPos: 0 }, model: new WeaknessModel(), index: 0, prevRef: null, prevTargetPc: null });
              expect(q.choiceSet).toEqual(ALL);
              expect(q.degreePool.length).toBe({ triad: 3, diatonic: 7, chromatic: 12 }[preset] - (drone ? 1 : 0));
              for (const t of q.target) expect(q.degreePool).toContain(pc(t));
            }
  });

  it('a tone that is never asked can be what a note is taken for', () => {
    // me heard as do under a drone, where do is not asked
    const pool = ALL.slice(1);
    const ts = [...times(6, () => trial([3], [0], { drone: true, degreePool: pool })), ...times(30, () => trial([7], [7], { drone: true, degreePool: pool }))];
    const me = mastery(ts).find((r) => r.pc === 3)!;
    expect(me.stage).toBe('confused');
    expect(me.top).toEqual({ answer: 0, share: 1 });
    expect(new WeaknessModel(ts).confusions('minor', 3)[0].answer).toBe(0);
    // the partner of a contrast pair still comes from the tones in play
    expect(new WeaknessModel(ts).confuser('minor', 3, pool)).toBeNull();
    const a = analyze(ts);
    expect(a.confusion.get('3>0')).toBe(6);
    expect(a.degrees.map((d) => d.pc)).toEqual([3, 7]);
    expect(a.chance).toBeCloseTo(1 / 11); // a guess is among the tones that can come
  });
});

describe('모르겠음', () => {
  it('is a miss, and no confusion with any tone', () => {
    const t = trial([3], [UNSURE]);
    expect(units(t)).toEqual([false]);
    expect(trialOk(t)).toBe(false);
    expect(outcomes(t, Infinity).every((o) => o.err === 1)).toBe(true);
    const model = new WeaknessModel(times(8, () => trial([3], [UNSURE])));
    expect(model.errorRate('deg:m:3')).toBeGreaterThan(0.7);
    expect(model.confusions('minor', 3)).toEqual([]);
    expect(model.confuser('minor', 3, ALL)).toBeNull();
    const [row] = mastery(times(8, () => trial([3], [UNSURE]))).filter((r) => r.n > 0);
    expect(row).toMatchObject({ pc: 3, hit: 0, top: null, stage: 'weak' });
  });

  it('mostly 모르겠음 is a weak degree, not one that is taken for another', () => {
    const mixed = mastery([...times(9, () => trial([3], [UNSURE])), ...times(3, () => trial([3], [0]))]).find((r) => r.pc === 3)!;
    expect(mixed).toMatchObject({ top: { answer: 0, share: 0.25 }, stage: 'weak' });
    const taken = mastery([...times(3, () => trial([3], [UNSURE])), ...times(3, () => trial([3], [0]))]).find((r) => r.pc === 3)!;
    expect(taken).toMatchObject({ top: { answer: 0, share: 0.5 }, stage: 'confused' });
  });

  it('has no answer time and is not a tone that was pressed', () => {
    expect(noteLatencies(trial([3], [UNSURE]))).toEqual([NaN]);
    const a = analyze([trial([3], [UNSURE]), trial([3], [3]), trial([3], [0])]);
    expect(a.rtBins.reduce((n, b) => n + b.r.n, 0)).toBe(2);
    expect(a.degrees).toHaveLength(1);
    expect(a.degrees[0]).toMatchObject({ pc: 3, n: 3, pressed: 1 });
    expect(pct(a.overall.random)).toBeCloseTo(1 / 3);
    expect(a.confusion.get(`3>${UNSURE}`)).toBe(1);
  });

  it('in a melody leaves the other notes as they were answered', () => {
    const t = trial([0, 2, 4], [0, UNSURE, 4]);
    expect(units(t)).toEqual([true, false, true]);
    const [first, blank, last] = noteLatencies(t);
    expect([first, last]).toEqual([1500, 1500]);
    expect(blank).toBeNaN();
    const a = analyze([t]);
    expect(a.errorTypes).toEqual({ ok: 0, shifted: 0, firstWrong: 0, laterWrong: 1 });
    expect(a.moveShape.n).toBe(0); // no move between answers to measure on either side of the gap
  });

  it('never makes a melody look shifted', () => {
    // re la, answered 모르겠음 (-2) and sol: read as numbers the move would be the right fifth... or any other
    for (let p = 0; p < 12; p++) expect(analyze([trial([2, 9], [UNSURE, p])]).errorTypes.shifted).toBe(0);
    expect(analyze([trial([2, 9], [UNSURE, 9])]).errorTypes.firstWrong).toBe(1);
  });
});

describe('what was told after the answer', () => {
  it('a right answer heard as another tone stays right in the hit rates, and is a miss for the next questions', () => {
    const t = trial([3], [3], { felt: 7, keyboard: true });
    expect(heardAs(t, 0)).toBe(7);
    expect(units(t)).toEqual([true]);
    expect(outcomes(t, Infinity)[0].err).toBe(1);
    const model = new WeaknessModel(times(5, () => trial([3], [3], { felt: 7 })));
    expect(model.confusions('minor', 3)[0].answer).toBe(7);
    expect(model.confuser('minor', 3, ALL)).toBe(7);
    expect(pct(analyze(times(5, () => trial([3], [3], { felt: 7 }))).overall.random)).toBe(1);
  });

  it('a right answer that was not sure counts like one after a hint', () => {
    expect(outcomes(trial([3], [3], { felt: UNSURE }), Infinity)[0].err).toBe(0.6);
    expect(outcomes(trial([3], [3]), Infinity)[0].err).toBe(0);
  });

  it('a wrong key for a note that was heard right is a miss, but no confusion', () => {
    const ts = times(8, () => trial([3], [4], { felt: 3, keyboard: true }));
    expect(outcomes(ts[0], Infinity)[0].err).toBe(1);
    expect(new WeaknessModel(ts).confusions('minor', 3)).toEqual([]);
    expect(mastery(ts).find((r) => r.pc === 3)!.top).toBeNull();
    // a guess that is owned up to is no confusion either
    expect(new WeaknessModel(times(8, () => trial([3], [4], { felt: UNSURE }))).confusions('minor', 3)).toEqual([]);
  });

  it('is summed up per degree, with 모르겠음 beside it', () => {
    const ts = [
      ...times(3, () => trial([3], [UNSURE])),
      trial([3], [3], { felt: 0 }),
      trial([3], [3], { felt: 0 }),
      trial([3], [3], { felt: UNSURE }),
      trial([3], [4], { felt: 3 }),
      trial([3], [4], { felt: 0 }),
      trial([3], [3]),
      trial([4], [UNSURE], { mode: 'major' }),
      ...times(4, () => trial([7], [7])),
    ];
    const h = heardReport(ts);
    expect(h).toMatchObject({ unsure: 4, named: { ok: 8, n: 10 }, hidden: 2, slips: 1 });
    expect(h.rows.map((r) => [r.mode, r.pc])).toEqual([
      ['major', 4],
      ['minor', 3],
    ]); // sol has nothing to tell
    expect(h.rows[1]).toMatchObject({ n: 9, unsure: 3, doubt: 1 });
    expect([...h.rows[1].felt]).toEqual([[0, 3]]);
  });

  it('leaves out notes that were given or not asked', () => {
    const h = heardReport([trial([0, 2], [-1, UNSURE], { unasked: [0] }), trial([0, 2], [UNSURE, 2], { hinted: [0] })]);
    expect(h).toMatchObject({ unsure: 1, named: { ok: 1, n: 1 } });
  });
});
