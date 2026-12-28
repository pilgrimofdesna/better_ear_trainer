// Weakness model and statistics for 화음 진행 듣기. Scoring follows the other exercises: a right
// answer that was slow or needed a replay counts partly, one after the hint counts mostly as
// a miss, and the random half of the questions is the measurement. Every chord of a question is
// scored on its own, as every note of a melody is. 모르겠음 is a miss, but not a confusion with
// another chord, and its time is not an answer's (session/heard.ts).
import type { ProgressionTrialRec } from '../data/db';
import { type Mode, pc } from '../music/theory';
import { UNSURE } from '../session/heard';
import { type Outcome, WeaknessModel, modeTag } from './model';
import { type Rate, type Stage, wilson } from './stats';

// Pattern keys (M = major, m = minor; chords are named by their root in semitones above do):
//   fn:M:7      a chord
//   mv:M:0>7    a move from one chord to the next
export function progressionPatterns(mode: Mode, roots: readonly number[]): string[] {
  const m = modeTag(mode);
  return [...new Set(roots.flatMap((r, i) => (i ? [`fn:${m}:${r}`, `mv:${m}:${roots[i - 1]}>${r}`] : [`fn:${m}:${r}`])))];
}

/** Each chord: right, and without the hint. */
export const progressionHits = (t: ProgressionTrialRec): boolean[] => t.correct.map((c) => c && !t.aided);
export const progressionOk = (t: ProgressionTrialRec) => t.allCorrect && !t.aided;

/** Time from each chord first sounding to its answer. NaN for an answer given before it sounded, and for 모르겠음. */
export const chordLatencies = (t: ProgressionTrialRec): number[] =>
  t.roots.map((_, i) => (t.tInputs[i] ?? NaN) - (t.tAudioStart + i * t.step * 1000)).map((x, i) => (x >= 0 && t.answer[i] !== UNSURE ? x : NaN));

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const medianOf = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const latencyOf = (t: ProgressionTrialRec) => mean(chordLatencies(t).filter(Number.isFinite));

const SHAKY = 0.3; // right, but slow or replayed
const AIDED = 0.6; // right after the hint

export function progressionOutcomes(t: ProgressionTrialRec, slowMs: number): Outcome[] {
  const m = modeTag(t.mode);
  const soft = t.aided ? AIDED : latencyOf(t) > slowMs || t.tPlays.length > 1 ? SHAKY : 0;
  return t.roots.flatMap((r, i) => {
    const own = { key: `fn:${m}:${r}`, err: t.correct[i] ? soft : 1 };
    return i ? [own, { key: `mv:${m}:${t.roots[i - 1]}>${r}`, err: t.correct[i] && t.correct[i - 1] ? soft : 1 }] : [own];
  });
}

export class ProgressionModel {
  private w: WeaknessModel;
  private rts: number[] = [];
  private conf = new Map<string, number>(); // 'M:9>4': how often (recency-weighted) vi was answered iii

  constructor(
    history: ProgressionTrialRec[] = [],
    private recency = 1,
  ) {
    this.w = new WeaknessModel([], 150, recency);
    for (const t of history) this.add(t);
  }

  /** Answers slower than twice the median clean latency count as shaky. */
  slowThreshold(): number {
    return this.rts.length < 10 ? Infinity : 2 * medianOf(this.rts);
  }

  add(t: ProgressionTrialRec) {
    const slow = this.slowThreshold();
    const lat = latencyOf(t);
    if (progressionOk(t) && t.tPlays.length <= 1 && Number.isFinite(lat)) {
      this.rts.push(lat);
      if (this.rts.length > 300) this.rts.shift();
    }
    this.w.addOutcomes(progressionOutcomes(t, slow));
    const m = modeTag(t.mode);
    t.roots.forEach((r, i) => {
      for (const [k, v] of this.conf) if (k.startsWith(`${m}:${r}>`)) this.conf.set(k, v * this.recency);
      const k = `${m}:${r}>${t.answer[i]}`;
      if (!t.correct[i] && t.answer[i] !== UNSURE) this.conf.set(k, (this.conf.get(k) ?? 0) + 1);
    });
  }

  errorRate = (key: string) => this.w.errorRate(key);
  evidence = (key: string) => this.w.evidence(key);
  sample = (key: string) => this.w.sample(key);
  difficulty = (key: string) => this.w.difficulty(key);
  weakest = (prefix = '', min = 3, limit = 8) => this.w.weakest(prefix, min, limit);

  /** How often two chords are mistaken for each other, either way round. */
  confused(mode: Mode, a: number, b: number): number {
    const m = modeTag(mode);
    return (this.conf.get(`${m}:${a}>${b}`) ?? 0) + (this.conf.get(`${m}:${b}>${a}`) ?? 0);
  }
}

// ---- statistics ----

const rate = (): Rate => ({ ok: 0, n: 0 });
const count = (r: Rate, ok: boolean) => {
  r.n++;
  if (ok) r.ok++;
};

export interface FunctionRow {
  mode: Mode;
  root: number;
  n: number;
  hit: number; // clean hit rate
  lo: number; // 95% range of hit
  hi: number;
  fa: number; // pressed when another chord sounded (and this button was offered)
  medianRt: number; // of right answers, ms from the chord's onset
  top: { answer: number; share: number } | null; // what it is most often taken for
  stage: Stage;
  answers: Map<number, number>; // every button pressed, right ones included
  unsure: number; // answered 모르겠음
}

/** How far the root moved into a chord: by a fourth or fifth, a third, or a step. */
export const rootMotion = (a: number, b: number): 'fourth' | 'third' | 'step' => {
  const d = pc(b - a);
  const up = Math.min(d, 12 - d);
  return up >= 5 ? 'fourth' : up >= 3 ? 'third' : 'step';
};

/** Trials must be oldest first. */
export function analyzeProgressions(trials: ProgressionTrialRec[]) {
  const overall = { random: rate(), biased: rate() };
  const whole = rate(); // random questions with every chord right
  const motion = { fourth: rate(), third: rate(), step: rate() };
  const place: Rate[] = [];
  const timbre = new Map<string, Rate>();
  const sinceKey = [rate(), rate(), rate()]; // questions since the key was given: 0, 1-2, 3 or more
  const rows = new Map<string, { n: number; hit: number; rts: number[]; offeredNot: number; fa: number; answers: Map<number, number>; unsure: number }>();
  const row = (mode: Mode, root: number) => {
    const k = `${modeTag(mode)}:${root}`;
    if (!rows.has(k)) rows.set(k, { n: 0, hit: 0, rts: [], offeredNot: 0, fa: 0, answers: new Map(), unsure: 0 });
    return rows.get(k)!;
  };
  const okLat: number[] = [];
  let aided = 0;
  let chords = 0;
  let since = 0;
  let prev: ProgressionTrialRec | null = null;
  for (const t of trials) {
    if (t.aided) aided++;
    since = t.contextPlayed || prev?.sessionId !== t.sessionId ? 0 : since + 1;
    prev = t;
    const hits = progressionHits(t);
    const lat = chordLatencies(t);
    if (t.selection === 'random') count(whole, hits.every(Boolean));
    t.roots.forEach((r, i) => {
      chords++;
      count(t.selection === 'random' ? overall.random : overall.biased, hits[i]);
      if (i) count(motion[rootMotion(t.roots[i - 1], r)], hits[i]);
      count((place[i] ??= rate()), hits[i]);
      if (!timbre.has(t.timbre)) timbre.set(t.timbre, rate());
      count(timbre.get(t.timbre)!, hits[i]);
      count(sinceKey[since === 0 ? 0 : since <= 2 ? 1 : 2], hits[i]);
      const x = row(t.mode, r);
      x.n++;
      if (hits[i]) x.hit++;
      if (t.answer[i] === UNSURE) x.unsure++;
      else x.answers.set(t.answer[i], (x.answers.get(t.answer[i]) ?? 0) + 1);
      if (t.correct[i] && Number.isFinite(lat[i])) {
        x.rts.push(lat[i]);
        okLat.push(lat[i]);
      }
      for (const c of t.pool) {
        if (c === r) continue;
        const o = row(t.mode, c);
        o.offeredNot++;
        if (t.answer[i] === c) o.fa++;
      }
    });
  }
  const med = medianOf(okLat);
  const fastMs = Number.isFinite(med) ? Math.min(8000, Math.max(2000, 1.5 * med)) : 4000;
  const table: FunctionRow[] = [...rows.entries()]
    .filter(([, x]) => x.n > 0)
    .map(([k, x]) => {
      const [m, r] = k.split(':');
      const root = +r;
      const hit = x.hit / x.n;
      const [lo, hi] = wilson(x.hit, x.n);
      const medianRt = medianOf(x.rts);
      const wrong = [...x.answers.entries()].filter(([a]) => a !== root).sort((a, b) => b[1] - a[1]);
      const errors = wrong.reduce((s, [, v]) => s + v, x.unsure);
      const top = wrong.length ? { answer: wrong[0][0], share: wrong[0][1] / errors } : null;
      let stage: Stage;
      if (x.n < 6) stage = 'sparse';
      else if (hit >= 0.85) stage = Number.isFinite(medianRt) && medianRt <= fastMs ? 'solid' : 'slow';
      else if (wrong.length && wrong[0][1] >= 3 && top!.share >= 0.4) stage = 'confused';
      else stage = hit >= 0.6 ? 'learning' : 'weak';
      return { mode: (m === 'M' ? 'major' : 'minor') as Mode, root, n: x.n, hit, lo, hi, fa: x.offeredNot ? x.fa / x.offeredNot : 0, medianRt, top, stage, answers: x.answers, unsure: x.unsure };
    })
    .sort((a, b) => (a.mode === b.mode ? a.root - b.root : a.mode === 'major' ? -1 : 1));
  return {
    count: trials.length,
    chords,
    sessions: new Set(trials.map((t) => t.sessionId)).size,
    overall,
    whole,
    rows: table,
    motion,
    place,
    timbre: [...timbre.entries()].map(([k, r]) => ({ k, r })),
    sinceKey,
    fastMs,
    aided,
  };
}

export type ProgressionAnalysis = ReturnType<typeof analyzeProgressions>;
