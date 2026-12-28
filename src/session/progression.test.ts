import { describe, expect, it } from 'vitest';
import { ProgressionModel, progressionPatterns } from '../adaptive/progression';
import { BlockSchedule, RetryQueue, type Slot } from '../adaptive/model';
import { DEFAULTS, type Settings } from '../settings';
import type { ProgressionTrialRec } from '../data/db';
import { canFollow, keyStaysClear, rootsIn } from '../music/progression';
import { pc } from '../music/theory';
import { PROGRESSION_RUN, buildProgressionQuestion, type ProgressionQuestion } from './progressionQuestion';
import { bassScene, chordScene, chordsScene, unfoldScene, voicedAs } from './progressionScenes';
import { UNSURE } from './heard';
import { countSlips, slipped } from './rescue';
import { opensKey } from './question';
import { KEY_RUN } from './keyboard';

const withProgression = (p: Partial<Settings['progression']>): Settings => ({ ...DEFAULTS, progression: { ...DEFAULTS.progression, ...p } });

/** An answered question as the trainer logs it. */
export function recordOf(q: ProgressionQuestion, answer: number[], index = 0, at: Partial<ProgressionTrialRec> = {}): ProgressionTrialRec {
  const t0 = 1_000_000 + index * 20_000;
  const correct = q.roots.map((r, i) => r === answer[i]);
  return {
    sessionId: 1,
    exercise: 'progression',
    task: 'function',
    index,
    mode: q.mode,
    pool: q.pool,
    contextPlayed: !!q.context,
    keyRun: q.keyRun,
    tonicPc: q.tonicPc,
    detuneCents: q.detuneCents,
    tonicHz: q.tonicHz,
    timbre: q.timbre,
    contextTimbre: q.contextTimbre,
    step: q.step,
    roots: q.roots,
    qualities: q.roots.map(() => 'maj'),
    voiced: q.voiced,
    selection: q.slot.selection,
    blockPos: q.slot.blockPos,
    pairPos: q.slot.pairPos,
    patterns: q.patterns,
    answer,
    correct,
    allCorrect: correct.every(Boolean),
    tPresented: t0,
    tAudioStart: t0 + 4000,
    tAudioEnd: t0 + 9000,
    tPlays: [t0 + 4000],
    tInputs: q.roots.map((_, i) => t0 + 4000 + i * q.step * 1000 + 1500),
    tSubmit: t0 + 10_000,
    rtMs: 1000,
    sincePrevMs: null,
    replays: 0,
    contextReplays: 0,
    ...at,
  };
}

/** A session as the trainer runs it; `answer` says what is pressed. */
function session(s: Settings, n: number, answer: (q: ProgressionQuestion) => number[] = (q) => q.roots) {
  const schedule = new BlockSchedule();
  const model = new ProgressionModel();
  const retries = new RetryQueue();
  const out: ProgressionQuestion[] = [];
  let prev: ProgressionQuestion | null = null;
  for (let index = 0; index < n; index++) {
    const q: ProgressionQuestion = buildProgressionQuestion({ s, slot: schedule.next(), model, index, prev, retries });
    const rec = recordOf(q, answer(q), index);
    q.roots.forEach((r, i) => (rec.correct[i] ? retries.pass(q.mode, r, index) : retries.miss(q.mode, r, index)));
    model.add(rec);
    out.push(q);
    prev = q;
  }
  return out;
}

const RANDOM: Slot = { selection: 'random', blockPos: 0, pairPos: 0 };
const build = (p: Partial<Settings['progression']>, slot = RANDOM) => buildProgressionQuestion({ s: withProgression(p), slot, model: new ProgressionModel(), index: 0, prev: null });

describe('a run of questions in one key', () => {
  it('gives the context once, then keeps key and instrument for the run', () => {
    const qs = session(withProgression({ set: 'six', modes: ['major', 'minor'] }), 120);
    let start = 0;
    qs.forEach((q, i) => {
      if (q.context) {
        start = i;
        expect(q.keyRun).toBe(0);
        // the second question of a pair stays in the key of the first, so a run may be one longer
        if (i) expect(qs[i - 1].keyRun).toBeGreaterThanOrEqual(PROGRESSION_RUN - 1);
        if (i) expect(qs[i - 1].keyRun).toBeLessThanOrEqual(PROGRESSION_RUN);
        if (i) expect(q.tonicPc).not.toBe(qs[i - 1].tonicPc);
        return;
      }
      expect(q.keyRun).toBe(i - start);
      for (const k of ['mode', 'tonicHz', 'timbre', 'contextTimbre'] as const) expect(q[k]).toBe(qs[start][k]);
    });
  });

  it('asks only chords in play, in orders that keep the key, and never the same twice in a row', () => {
    for (const set of ['three', 'four', 'six'] as const) {
      const qs = session(withProgression({ set, modes: ['major', 'minor'], length: 3 }), 80);
      qs.forEach((q, i) => {
        expect(q.pool).toEqual(rootsIn(set, q.mode));
        expect(q.roots).toHaveLength(3);
        for (const r of q.roots) expect(q.pool).toContain(r);
        for (let k = 1; k < 3; k++) expect(canFollow(q.mode, q.roots[k - 1], q.roots[k])).toBe(true);
        expect(keyStaysClear(q.mode, q.roots)).toBe(true);
        expect(q.patterns).toEqual(progressionPatterns(q.mode, q.roots));
        expect(q.voiced.map((v) => pc(v[0]))).toEqual(q.roots);
        if (i && qs[i - 1].mode === q.mode) expect(q.roots).not.toEqual(qs[i - 1].roots);
      });
    }
  });

  it('a skipped context goes with the next question of the key', () => {
    const first = build({});
    const cut = first.context!;
    const next = buildProgressionQuestion({ s: withProgression({}), slot: RANDOM, model: new ProgressionModel(), index: 1, prev: first, cutContext: cut });
    expect(next.context).toBe(cut);
    expect(next.keyRun).toBe(1);
  });

  it('at random, no chord of the set is left out (iii three times rarer than I in songs is still asked)', () => {
    const n = new Map<number, number>();
    for (let i = 0; i < 1500; i++) for (const r of build({ set: 'six', length: 3 }).roots) n.set(r, (n.get(r) ?? 0) + 1);
    const counts = [...n.values()];
    expect(counts).toHaveLength(6);
    expect(Math.max(...counts) / Math.min(...counts)).toBeLessThan(3);
  });

  it('strikes the context when the chords are a pad, which would smear a scale', () => {
    expect(build({ sound: 'pad' })).toMatchObject({ timbre: 'pad', contextTimbre: 'epiano' });
    expect(build({ sound: 'piano' })).toMatchObject({ timbre: 'piano', contextTimbre: 'piano' });
  });
});

describe('weak-spot questions', () => {
  it('the second of a pair exchanges exactly one chord', () => {
    const qs = session(withProgression({ set: 'six', length: 3 }), 200, (q) => q.roots.map((r) => (r === 9 ? 4 : r)));
    let pairs = 0;
    qs.forEach((q, i) => {
      if (!q.biasPattern?.startsWith('pair:')) return;
      pairs++;
      const before = qs[i - 1];
      expect(q.slot.pairPos).toBe(1);
      expect(q.tonicHz).toBe(before.tonicHz);
      expect(q.roots.filter((r, k) => r !== before.roots[k])).toHaveLength(1);
    });
    expect(pairs).toBeGreaterThan(30);
  });

  it('go to the chord that is missed', () => {
    // vi is always taken for iii
    const qs = session(withProgression({ set: 'six', length: 3 }), 400, (q) => q.roots.map((r) => (r === 9 ? 4 : r))).slice(80);
    const share = (selection: string, pairPos: number) => {
      const of = qs.filter((q) => q.slot.selection === selection && q.slot.pairPos === pairPos);
      return of.filter((q) => q.roots.includes(9)).length / of.length;
    };
    expect(share('biased', 0)).toBeGreaterThan(0.95);
    expect(share('biased', 1)).toBeLessThan(0.6); // its twin mostly has iii in the place of vi
    expect(share('random', 0)).toBeLessThan(0.75);
  });
});

describe('what is heard after the answer', () => {
  const q = build({ set: 'six', length: 4, modes: ['major'] });
  const name = String;

  it('the chords as they were: bass and three voices each, tinted by family', () => {
    const scene = chordsScene(q, '♪ 정답');
    expect(scene.events).toHaveLength(16);
    expect(scene.score.chords.map((c) => c.root)).toEqual(q.roots);
    expect(scene.score.chords.every((c) => c.look !== 'wrong')).toBe(true);
  });

  it('the chords as they were answered: the wrong ones marked, the right ones as they sounded', () => {
    const answer = q.roots.map((r, i) => (i === 1 ? q.pool.find((p) => p !== r)! : r));
    const scene = chordsScene(q, '♪ 내 답', { answer });
    expect(scene.score.chords.map((c) => c.look === 'wrong')).toEqual([false, true, false, false]);
    const voiced = voicedAs(q, answer);
    expect(pc(voiced[1][0])).toBe(answer[1]);
    for (const i of [0, 2, 3]) expect(voiced[i]).toBe(q.voiced[i]);
  });

  it('모르겠음 is a rest: no notes and no cloud, and the chord after it lies near the one before', () => {
    const answer = q.roots.map((r, i) => (i === 1 ? UNSURE : r));
    const voiced = voicedAs(q, answer);
    expect(voiced[1]).toEqual([]);
    for (const i of [0, 2, 3]) expect(voiced[i]).toBe(q.voiced[i]);
    const scene = chordsScene(q, '♪ 내 답', { answer, step: 1 });
    expect(scene.score.chords.map((c) => c.from)).toEqual([0, 2, 3]);
    expect(scene.events.some((e) => e.t === 1)).toBe(false);
    expect(scene.length).toBe(chordsScene(q, '', { step: 1 }).length);
    // first of all, with a wrong chord right after it
    const wrong = q.pool.find((p) => p !== q.roots[1])!;
    expect(voicedAs(q, [UNSURE, wrong, UNSURE, q.roots[3]]).map((v) => v.length)).toEqual([0, 4, 0, 4]);
  });

  it('the bass alone, and one chord by itself', () => {
    expect(bassScene(q, name).events.map((e) => e.semi)).toEqual(q.voiced.map((v) => v[0]));
    const one = chordScene(q, q.roots[2], q.voiced[0]);
    expect(one.events.map((e) => e.semi)).toEqual(q.voiced[q.roots.indexOf(q.roots[2])]);
    const other = q.pool.find((p) => !q.roots.includes(p));
    if (other !== undefined) expect(pc(chordScene(q, other, q.voiced[0]).events[0].semi)).toBe(other);
  });

  it('unpacked: always at the piano, home to I, with a star for every note', () => {
    for (const texture of ['broken', 'duet'] as const) {
      const scene = unfoldScene(q, texture, name);
      expect(scene.sound).toBe('piano');
      expect(scene.score.stars).toHaveLength(scene.events.length);
      expect(scene.score.chords.slice(0, 4).map((c) => c.root)).toEqual(q.roots);
      expect(scene.score.chords.at(-1)!.root).toBe(0);
      expect(scene.score.stars.some((s) => s.name)).toBe(true);
    }
  });
});

describe('a key that was lost', () => {
  it('counts a line as missed when fewer than half of its notes are right', () => {
    expect([[false], [true], [true, false], [true, false, false], [false, false, true, true]].map(slipped)).toEqual([true, false, false, true, false]);
  });

  it('counts misses in a row; a right answer or the context starts anew', () => {
    expect(countSlips(0, false, [false])).toBe(1);
    expect(countSlips(1, false, [false])).toBe(2);
    expect(countSlips(2, false, [true])).toBe(0);
    expect(countSlips(1, true, [false])).toBe(1); // the key had just been given again
  });

  it('a new key comes with every Nth question, on the keyboard with every run', () => {
    const s: Settings = { ...DEFAULTS, contextEvery: 4 };
    expect([0, 1, 2, 3, 4, 5].map((i) => opensKey(s, 'single', null, i))).toEqual([true, false, false, false, true, false]);
    const keys: Settings = { ...s, single: { ...s.single, keys: true } };
    expect(opensKey(keys, 'single', null, 0)).toBe(true);
    expect(opensKey(keys, 'single', { keyRun: 3 }, 4)).toBe(false); // the run decides, not the question number
    expect(opensKey(keys, 'single', { keyRun: KEY_RUN - 1 }, 10)).toBe(true);
  });
});
