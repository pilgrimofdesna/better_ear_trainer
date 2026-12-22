import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reach, starAt } from './galaxy';
import { addStars, loadStars, stars, starsOf } from './stars';
import { db, voidTrial, type AnyTrial } from '../data/db';

describe('the galaxy', () => {
  it('gives every star one place, the same on every start', () => {
    expect(starAt(1234)).toEqual(starAt(1234));
    const places = new Set(Array.from({ length: 5000 }, (_, i) => `${starAt(i).x.toFixed(3)},${starAt(i).y.toFixed(3)}`));
    expect(places.size).toBe(5000);
  });

  it('grows outward: no star stands beyond the rim of its time', () => {
    for (const n of [1, 10, 100, 2000, 20000]) {
      const s = starAt(n - 1);
      expect(Math.hypot(s.x, s.y)).toBeLessThanOrEqual(reach(n));
    }
    expect(reach(2100)).toBeGreaterThan(150);
    expect(reach(2100)).toBeLessThan(180); // a phone is 360 px wide
    expect(reach(20000)).toBeLessThan(450);
  });

  it('is denser in the middle than at the rim', () => {
    const far = Array.from({ length: 3000 }, (_, i) => Math.hypot(starAt(i).x, starAt(i).y) / reach(3000));
    const density = (a: number, b: number) => far.filter((r) => r >= a && r < b).length / (b * b - a * a);
    expect(density(0, 0.3)).toBeGreaterThan(2 * density(0.3, 0.6));
    expect(density(0.3, 0.6)).toBeGreaterThan(density(0.6, 1));
  });

  it('has two arms', () => {
    // straightened out along the spiral, the stars crowd around two opposite directions
    let c = 0;
    let n = 0;
    for (let i = 0; i < 3000; i++) {
      const { x, y } = starAt(i);
      const far = Math.hypot(x, y);
      if (far < 40) continue;
      c += Math.cos(2 * (Math.atan2(y, x) - 2.6 * Math.log(far)));
      n++;
    }
    expect(c / n).toBeGreaterThan(0.5);
  });
});

describe('one star for every note heard right', () => {
  const T0 = Date.now() - 3 * 86_400_000;
  const degree = (exercise: 'single' | 'dictation', correct: boolean[], at: object = {}) => ({ sessionId: 1, exercise, index: 0, tPresented: T0, correct, target: correct.map(() => 0), ...at }) as unknown as AnyTrial;
  const chord = (correct: boolean, at: object = {}) => ({ sessionId: 1, exercise: 'chord', index: 0, tPresented: T0, correct, ...at }) as unknown as AnyTrial;
  const progression = (correct: boolean[], at: object = {}) => ({ sessionId: 1, exercise: 'progression', index: 0, tPresented: T0, correct, ...at }) as unknown as AnyTrial;

  it('counts notes and chords, right ones only', () => {
    expect(starsOf(degree('single', [true]))).toBe(1);
    expect(starsOf(degree('single', [false]))).toBe(0);
    expect(starsOf(degree('dictation', [true, false, true, true]))).toBe(3);
    expect(starsOf(chord(true))).toBe(1);
    expect(starsOf(progression([true, true, false]))).toBe(2);
  });

  it('not the notes that were given or not asked for, and nothing of an exam', () => {
    expect(starsOf(degree('dictation', [true, true, true], { hinted: [0] }))).toBe(2);
    expect(starsOf(degree('dictation', [false, false, true], { unasked: [0, 1] }))).toBe(1);
    for (const t of [degree('single', [true], { exam: true }), chord(true, { exam: true }), progression([true], { exam: true })]) expect(starsOf(t)).toBe(0);
  });

  describe('in the log', () => {
    beforeEach(async () => {
      await db.delete();
      await db.open();
    });
    afterEach(() => void (stars.value = null));

    it('are counted over every exercise, without what was withdrawn, tonight apart', async () => {
      const s = await db.sessions.add({ startedAt: T0, exercise: 'single', settings: {}, appVersion: '0', userAgent: '' });
      const now = Date.now();
      const ids: number[] = [];
      for (const t of [degree('single', [true]), chord(true), progression([true, true, false]), degree('dictation', [true, true]), degree('single', [true], { tPresented: now, index: 1 })])
        ids.push(await db.trials.add({ ...t, sessionId: s } as AnyTrial));
      await loadStars();
      expect(stars.value).toMatchObject({ all: 7, tonight: 1 });
      await voidTrial(ids[3], s);
      await loadStars();
      expect(stars.value).toMatchObject({ all: 5, tonight: 1 });
    });

    it('go up with an answer and down with a withdrawn one', () => {
      addStars(2);
      expect(stars.value).toBeNull(); // not before the log has been counted
      stars.value = { all: 10, tonight: 0, night: 0 };
      addStars(2);
      expect(stars.value).toMatchObject({ all: 12, tonight: 2 });
      addStars(-2);
      expect(stars.value).toMatchObject({ all: 10, tonight: 0 });
    });
  });
});
