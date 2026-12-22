import { signal } from '@preact/signals';
import { scored } from '../adaptive/model';
import { nightOf } from '../adaptive/stats';
import { everyTrial, isDegreeTrial, type AnyTrial } from '../data/db';

/**
 * How many stars the sky holds (galaxy.ts): one for every note or chord answered right in
 * practice, with a hint or without. Exam answers are left out, since an exam promises to say
 * nothing about them and a new star would. Null until the log has been read.
 */
export const stars = signal<{ all: number; tonight: number; night: number } | null>(null);

/** Notes or chords right in one trial; notes that were given or not asked for do not count. */
export function starsOf(t: AnyTrial): number {
  if (t.exam) return 0;
  if (t.exercise === 'chord') return t.correct ? 1 : 0;
  return t.correct.filter((ok, i) => ok && (!isDegreeTrial(t) || scored(t, i))).length;
}

export async function loadStars() {
  const night = nightOf(Date.now());
  let all = 0;
  let tonight = 0;
  for (const t of await everyTrial()) {
    const n = starsOf(t);
    all += n;
    if (nightOf(t.tPresented) === night) tonight += n;
  }
  stars.value = { all, tonight, night };
}

/** Stars for the trial just answered, or (with a minus sign) the ones a withdrawn trial takes back. */
export function addStars(n: number) {
  const s = stars.value;
  if (s && n) stars.value = { ...s, all: Math.max(0, s.all + n), tonight: Math.max(0, s.tonight + n) };
}

/** Home asks on every visit: past noon a new night has begun, and the count of the last one is over. */
export function freshNight() {
  if (stars.value && stars.value.night !== nightOf(Date.now())) void loadStars().catch(() => {});
}
