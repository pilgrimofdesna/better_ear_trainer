// Weakness model and statistics for the chord exercise. Scoring follows the degree
// exercises: a right answer that was slow or needed a replay counts partly, one after the
// hint counts mostly as a miss, and the random half of the questions is the measurement.
// 모르겠음 is a miss that is not a confusion with any chord (session/heard.ts).
import type { ChordTrialRec } from '../data/db';
import { type ChordAnswer, type Quality, type Shape, answerButtons, answerFor, soundingShape } from '../music/chords';
import { type Difficulty, type Outcome, WeaknessModel } from './model';
import { type Rate, type Stage, wilson } from './stats';

// Pattern keys:
//   q:dim            the chord
//   inv:dim@1        in an inversion
//   reg:dim@1        in a register
//   tim:dim@harp     in a timbre
//   play:dim@arp     struck together (block) or rolled (arp)
type PatternFields = Pick<ChordTrialRec, 'quality' | 'inversion' | 'registerOctave' | 'timbre' | 'play'>;
export const chordPatterns = (t: PatternFields): string[] => [
  `q:${t.quality}`,
  `inv:${t.quality}@${t.inversion}`,
  `reg:${t.quality}@${t.registerOctave}`,
  `tim:${t.quality}@${t.timbre}`,
  `play:${t.quality}@${t.play}`,
];

/** Right, and without the hint. */
export const chordOk = (t: ChordTrialRec) => t.correct && !t.aided;

/** From the chord's first note to the answer (time spent on replays counts as deliberation). */
export const chordLatency = (t: ChordTrialRec) => t.tSubmit - t.tAudioStart;

const replayed = (t: ChordTrialRec) => t.tPlays.length > 1;

const SHAKY = 0.3; // right, but slow or replayed
const AIDED = 0.6; // right after the hint

export function chordOutcomes(t: ChordTrialRec, slowMs: number): Outcome[] {
  const soft = t.aided ? AIDED : chordLatency(t) > slowMs || replayed(t) ? SHAKY : 0;
  const err = t.correct ? soft : 1;
  return chordPatterns(t).map((key) => ({ key, err }));
}

const medianOf = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);

/** Every other chord keeps this much weight as a contrast partner, however rarely confused. */
const PARTNER_FLOOR = 0.5;

export class ChordModel {
  private w: WeaknessModel;
  private rts: number[] = [];
  // conf.get('dim').get('min'): how often (recency-weighted) a dim chord was answered "min"
  private conf = new Map<Quality, Map<ChordAnswer, number>>();

  constructor(
    history: ChordTrialRec[] = [],
    private recency = 1,
  ) {
    this.w = new WeaknessModel([], 150, recency);
    for (const t of history) this.add(t);
  }

  /** Answers slower than twice the median clean latency count as shaky. */
  slowThreshold(): number {
    if (this.rts.length < 10) return Infinity;
    return 2 * medianOf(this.rts);
  }

  add(t: ChordTrialRec) {
    const slow = this.slowThreshold();
    const lat = chordLatency(t);
    if (chordOk(t) && !replayed(t) && lat >= 0) {
      this.rts.push(lat);
      if (this.rts.length > 300) this.rts.shift();
    }
    this.w.addOutcomes(chordOutcomes(t, slow));
    let row = this.conf.get(t.quality);
    if (!row) this.conf.set(t.quality, (row = new Map()));
    for (const [a, w] of row) row.set(a, w * this.recency);
    if (!t.correct && t.answer !== 'unsure') row.set(t.answer, (row.get(t.answer) ?? 0) + 1);
  }

  errorRate = (key: string) => this.w.errorRate(key);
  evidence = (key: string) => this.w.evidence(key);
  pick = (candidates: string[]) => this.w.pick(candidates);
  difficulty = (key: string): Difficulty => this.w.difficulty(key);
  pickCondition = (candidates: string[], level: Difficulty) => this.w.pickCondition(candidates, level);
  weakest = (prefix = '', min = 3, limit = 8) => this.w.weakest(prefix, min, limit);

  /**
   * A chord to set beside `q` on the same root: drawn in proportion to how often the two
   * are mistaken for each other (either way round), with a floor so the partner cannot be
   * predicted. Never a chord that shares q's answer button.
   */
  partner(q: Quality, pool: readonly Quality[], splitSus: boolean): Quality | null {
    const own = answerFor(q, splitSus);
    const buttons = answerButtons(pool, splitSus).filter((b) => b !== own);
    if (!buttons.length) return null;
    const behind = (b: ChordAnswer) => pool.filter((x) => answerFor(x, splitSus) === b);
    const weight = (b: ChordAnswer) =>
      PARTNER_FLOOR + (this.conf.get(q)?.get(b) ?? 0) + behind(b).reduce((s, x) => s + (this.conf.get(x)?.get(own) ?? 0), 0);
    const ws = buttons.map(weight);
    let r = Math.random() * ws.reduce((a, b) => a + b, 0);
    let chosen = buttons[buttons.length - 1];
    for (let i = 0; i < buttons.length; i++) {
      r -= ws[i];
      if (r <= 0) {
        chosen = buttons[i];
        break;
      }
    }
    const qs = behind(chosen);
    return qs[Math.floor(Math.random() * qs.length)];
  }
}

// ---- statistics ----

const rate = (): Rate => ({ ok: 0, n: 0 });
const count = (r: Rate, ok: boolean) => {
  r.n++;
  if (ok) r.ok++;
};

export interface ChordRow {
  shape: Shape; // what sounded
  n: number;
  hit: number; // clean hit rate
  lo: number; // 95% range of hit
  hi: number;
  medianRt: number; // of right answers, from the chord's onset, ms
  top: { answer: ChordAnswer; share: number } | null; // what it is most often taken for
  stage: Stage;
  answers: Map<ChordAnswer, number>; // every button pressed, right ones included
  unsure: number; // answered 모르겠음
}

export interface ChordColumn {
  answer: ChordAnswer;
  pressed: number;
  fa: number; // pressed when another chord sounded (and this button was offered)
  offeredNot: number;
}

const SHAPE_ORDER: readonly Shape[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2', 'quartal'];
const COLUMN_ORDER: readonly ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus', 'sus4', 'sus2'];
const INVERSIONS = ['기본 위치', '첫째 자리바꿈', '둘째 자리바꿈'];

/** Trials must be oldest first. */
export function analyzeChords(trials: ChordTrialRec[]) {
  const overall = { random: rate(), biased: rate() };
  const rows = new Map<Shape, { n: number; hit: number; rts: number[]; answers: Map<ChordAnswer, number>; unsure: number }>();
  const cols = new Map<ChordAnswer, { pressed: number; fa: number; offeredNot: number }>();
  const col = (a: ChordAnswer) => {
    if (!cols.has(a)) cols.set(a, { pressed: 0, fa: 0, offeredNot: 0 });
    return cols.get(a)!;
  };
  const okLat: number[] = [];
  const groups = { inversion: new Map<string, Rate>(), play: new Map<string, Rate>(), register: new Map<string, Rate>(), timbre: new Map<string, Rate>() };
  const into = (m: Map<string, Rate>, k: string, ok: boolean) => {
    if (!m.has(k)) m.set(k, rate());
    count(m.get(k)!, ok);
  };
  let aided = 0;
  const sessions = new Set<number>();
  for (const t of trials) {
    const ok = chordOk(t);
    sessions.add(t.sessionId);
    if (t.aided) aided++;
    count(t.selection === 'random' ? overall.random : overall.biased, ok);
    const { shape, inversion } = soundingShape(t.quality, t.inversion);
    if (!rows.has(shape)) rows.set(shape, { n: 0, hit: 0, rts: [], answers: new Map(), unsure: 0 });
    const row = rows.get(shape)!;
    row.n++;
    if (ok) row.hit++;
    if (t.answer === 'unsure') row.unsure++;
    else {
      row.answers.set(t.answer, (row.answers.get(t.answer) ?? 0) + 1);
      col(t.answer).pressed++;
    }
    const lat = chordLatency(t);
    if (t.correct && lat >= 0) {
      row.rts.push(lat);
      okLat.push(lat);
    }
    for (const c of t.choices) {
      const o = col(c); // every button that was offered has a column, pressed or not
      if (c === t.answerKey) continue;
      o.offeredNot++;
      if (t.answer === c) o.fa++;
    }
    // an augmented triad and a turned-over sus have no inversion to speak of
    if (shape !== 'aug' && shape !== 'quartal' && !(t.inversion > 0 && inversion === 0)) into(groups.inversion, INVERSIONS[inversion], ok);
    into(groups.play, t.play === 'arp' ? '펼쳐서' : '동시에', ok);
    into(groups.register, `${t.registerOctave >= 0 ? '+' : ''}${t.registerOctave} 옥타브`, ok);
    into(groups.timbre, t.timbre, ok);
  }
  const med = medianOf(okLat);
  const fastMs = Number.isFinite(med) ? Math.min(5000, Math.max(1500, 1.5 * med)) : 2500;
  const table: ChordRow[] = SHAPE_ORDER.filter((s) => rows.has(s)).map((shape) => {
    const x = rows.get(shape)!;
    const hit = x.hit / x.n;
    const [lo, hi] = wilson(x.hit, x.n);
    const medianRt = medianOf(x.rts);
    // the right button for this shape, as the trials themselves say
    const wrong = [...x.answers.entries()].filter(([a]) => !isRightFor(shape, a)).sort((a, b) => b[1] - a[1]);
    const errors = wrong.reduce((s, [, v]) => s + v, x.unsure);
    const top = wrong.length ? { answer: wrong[0][0], share: wrong[0][1] / errors } : null;
    let stage: Stage;
    if (x.n < 6) stage = 'sparse';
    else if (hit >= 0.85) stage = Number.isFinite(medianRt) && medianRt <= fastMs ? 'solid' : 'slow';
    else if (wrong.length && wrong[0][1] >= 3 && top!.share >= 0.4) stage = 'confused';
    else stage = hit >= 0.6 ? 'learning' : 'weak';
    return { shape, n: x.n, hit, lo, hi, medianRt, top, stage, answers: x.answers, unsure: x.unsure };
  });
  const columns: ChordColumn[] = COLUMN_ORDER.filter((a) => cols.has(a)).map((answer) => ({ answer, ...cols.get(answer)! }));
  const list = (m: Map<string, Rate>, order?: string[]) =>
    [...m.entries()].sort(([x], [y]) => (order ? order.indexOf(x) - order.indexOf(y) : x < y ? -1 : 1)).map(([k, r]) => ({ k, r }));
  return {
    count: trials.length,
    sessions: sessions.size,
    overall,
    rows: table,
    columns,
    fastMs,
    aided,
    conditions: {
      inversion: list(groups.inversion, INVERSIONS),
      play: list(groups.play, ['동시에', '펼쳐서']),
      register: list(groups.register),
      timbre: list(groups.timbre),
    },
  };
}

/** Whether an answer button is a right answer for a sounding shape (sus covers every sus shape). */
export function isRightFor(shape: Shape, answer: ChordAnswer): boolean {
  if (shape === 'quartal') return answer === 'sus';
  if (shape === 'sus4' || shape === 'sus2') return answer === 'sus' || answer === shape;
  return answer === shape;
}

export type ChordAnalysis = ReturnType<typeof analyzeChords>;
