import { describe, expect, it } from 'vitest';
import { examSlot } from './exam';
import { buildQuestion, type Question } from './question';
import { buildChordQuestion, type ChordQuestion } from './chordQuestion';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY, WeaknessModel, type Slot } from '../adaptive/model';
import { ChordModel } from '../adaptive/chord';
import { DEFAULTS, type Settings } from '../settings';
import { pc } from '../music/theory';
import type { DegreeExercise } from '../data/db';

const chromatic: Settings = {
  ...DEFAULTS,
  single: { ...DEFAULTS.single, preset: 'chromatic' },
  dictation: { ...DEFAULTS.dictation, preset: 'chromatic', length: 3 },
};

/** Questions the way the trainer asks them, with a missed ♯4 waiting in the retry queue. */
function degreeRun(exercise: DegreeExercise, exam: boolean, n = 60): Question[] {
  const model = new WeaknessModel([], 150, SELECTION_RECENCY);
  const schedule = new BlockSchedule();
  const retries = new RetryQueue();
  retries.miss('major', 6, 0);
  const qs: Question[] = [];
  let prev: Question | null = null;
  for (let i = 0; i < n; i++) {
    const slot = schedule.next();
    const q = buildQuestion({
      exercise,
      s: chromatic,
      slot: exam ? examSlot(slot) : slot,
      model,
      index: i,
      prevRef: prev,
      prevTargetPc: prev ? pc(prev.target[prev.target.length - 1]) : null,
      prev,
      retries,
    });
    qs.push(q);
    prev = q;
  }
  return qs;
}

function chordRun(exam: boolean, n = 60): ChordQuestion[] {
  const model = new ChordModel([], SELECTION_RECENCY);
  const schedule = new BlockSchedule();
  const qs: ChordQuestion[] = [];
  let prev: ChordQuestion | null = null;
  for (let i = 0; i < n; i++) {
    const slot = schedule.next();
    const q = buildChordQuestion({ s: DEFAULTS, slot: exam ? examSlot(slot) : slot, model, prev });
    qs.push(q);
    prev = q;
  }
  return qs;
}

describe('시험 모드', () => {
  it('is off unless the user turns it on', () => {
    expect(DEFAULTS.exam).toBe(false);
  });

  it('draws every question at random and keeps the block positions for the log', () => {
    const schedule = new BlockSchedule();
    for (let i = 0; i < 12; i++) {
      const slot: Slot = schedule.next();
      expect(examSlot(slot)).toEqual({ ...slot, selection: 'random' });
    }
  });

  it('never asks a weak-spot question, a retry of a miss or a contrast pair', () => {
    for (const exercise of ['single', 'dictation'] as const) {
      // practice: the same setup does ask them, so the exam run below is a real check
      const practice = degreeRun(exercise, false);
      expect(practice.some((q) => q.biasPattern)).toBe(true);
      const exam = degreeRun(exercise, true);
      for (const q of exam) {
        expect(q.slot.selection).toBe('random');
        expect(q.biasPattern).toBeUndefined();
        expect(q.biasLevel).toBeUndefined();
      }
    }
    expect(chordRun(false).some((q) => q.biasPattern)).toBe(true);
    for (const q of chordRun(true)) {
      expect(q.slot.selection).toBe('random');
      expect(q.biasPattern).toBeUndefined();
    }
  });

  it('the single-note retry of a miss shows up in practice, so its absence in an exam means something', () => {
    expect(degreeRun('single', false).some((q) => q.biasPattern?.startsWith('retry:'))).toBe(true);
  });
});
