// Weakness model and the hidden random/biased block schedule.
//
// Blocks of 4 questions: two random in a row and two biased in a row, order RRBB or
// BBRR chosen per block. Assuming the user is influenced only by the previous
// question, the second question of each pair follows a same-mode question, so it is a
// clean measurement of that mode ("pairPos 1"). Two blocks can also meet as RR|RR or
// BB|BB, so the stats classify trials by the trial that actually came before them.
import type { Selection, SessionRec, TrialRec } from '../data/db';
import { type Mode, pc } from '../music/theory';
import { UNSURE, heardAs } from '../session/heard';

export interface Slot {
  selection: Selection;
  blockPos: number;
  pairPos: number;
}

export class BlockSchedule {
  private order: Selection[] = [];
  private pos = 0;
  next(): Slot {
    if (this.pos % 4 === 0) {
      this.order = Math.random() < 0.5 ? ['random', 'random', 'biased', 'biased'] : ['biased', 'biased', 'random', 'random'];
    }
    const blockPos = this.pos % 4;
    this.pos++;
    return { selection: this.order[blockPos], blockPos, pairPos: blockPos % 2 };
  }
}

// ---- scoring ----

/**
 * False for a note that is not scored: its answer was shown as a hint (`hinted`), or the
 * question asked only for other notes (`unasked`, e.g. "last note only" dictation).
 */
export const scored = (t: Pick<TrialRec, 'hinted' | 'unasked'>, i: number) => !t.hinted?.includes(i) && !t.unasked?.includes(i);

/** Indices of the notes the user answered, in input order (tInputs follows this order). */
export const askedNotes = (t: Pick<TrialRec, 'target' | 'unasked'>) => t.target.map((_, i) => i).filter((i) => !t.unasked?.includes(i));

/**
 * Scored outcomes of a trial: the trial itself for single notes, each scored note for
 * dictation. An answer given after the hint button (`aided`) is never a clean hit.
 */
export const units = (t: TrialRec): boolean[] => {
  const clean = !t.aided;
  // the degree alone, as in dictation: allCorrect differs when only the octave was wrong (keyboard)
  if (t.exercise === 'single') return scored(t, 0) ? [t.correct[0] && clean] : [];
  return t.correct.filter((_, i) => scored(t, i)).map((c) => c && clean);
};

/** Every scored answer right (a mistyped hint note doesn't count). */
export const trialOk = (t: TrialRec) => units(t).every(Boolean);

/** Old dictation records predate `hinted`; recover it from the session's settings snapshot. */
export function withHints(trials: TrialRec[], sessions: SessionRec[]): TrialRec[] {
  const hintOn = new Set(
    sessions
      .filter((s) => s.exercise === 'dictation' && (s.settings as { dictation?: { firstHint?: boolean } } | null)?.dictation?.firstHint)
      .map((s) => s.id),
  );
  return trials.map((t) => (t.exercise === 'dictation' && !t.hinted && hintOn.has(t.sessionId) ? { ...t, hinted: [0] } : t));
}

// ---- response latency ----

/**
 * Time from each note first sounding to its answer, aligned with `target` (one value for
 * single notes). Measured from the first presentation, so time spent on replays counts as
 * deliberation. NaN where it can't be measured: unscored notes, inputs made before the note
 * sounded, and old records (no tPlays) whose onset a replay overwrote. NaN for 모르겠음 too: that
 * time says when the user gave up, not how long an answer took.
 */
export function noteLatencies(t: TrialRec): number[] {
  const onsetKnown = t.tPlays !== undefined || t.replays + t.contextReplays === 0;
  const ioi = (t.noteIoi ?? t.noteDur) * 1000; // onset to onset (longer than noteDur when notes are spaced)
  const asked = askedNotes(t);
  const raw =
    t.exercise === 'single'
      ? [t.tSubmit - t.tAudioStart]
      : t.target.map((_, i) => {
          const k = asked.indexOf(i);
          return (k < 0 ? NaN : (t.tInputs[k] ?? NaN)) - (t.tAudioStart + i * ioi);
        });
  return raw.map((x, i) => (onsetKnown && scored(t, i) && t.answer[i] !== UNSURE && x >= 0 ? x : NaN));
}

/** Mean of the measurable note latencies, NaN if there are none. */
export const latency = (t: TrialRec) => {
  const xs = noteLatencies(t).filter(Number.isFinite);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
};

// the target sounded more than once before the answer (skipping the context to reach it
// doesn't count); old records without tPlays fall back to the replay counters
const replayed = (t: TrialRec) => (t.tPlays ? t.tPlays.length > 1 : t.replays + t.contextReplays > 0);

// ---- patterns ----
//
// Keys carry the mode (M = major, m = minor): the same pitch class is a different thing to
// hear in each (6 is easy in major and a chromatic tone in minor). They are always computed
// from the trial's own fields, so records stored with the older mode-less keys count too.
//   deg:M:6        degree
//   reg:M:6@1      degree in a register (single)
//   tim:M:6@harp   degree in a timbre (single)
//   ctx:M:6@scale  degree after a kind of context (single)
//   pos:M:6@2      degree at a melody position (dictation)
//   int:M:4>5      two-note move (dictation)

export const modeTag = (mode: Mode) => (mode === 'major' ? 'M' : 'm');
export const tagMode = (tag: string): Mode => (tag === 'm' ? 'minor' : 'major');

export interface Outcome {
  key: string;
  err: number; // 0..1 error weight
}

type SingleFields = Pick<TrialRec, 'mode' | 'target' | 'registerOctave' | 'timbre'> & { contextKind?: string; contextPlayed?: boolean };

export function singlePatterns(t: SingleFields): string[] {
  const m = modeTag(t.mode);
  const p = pc(t.target[0]);
  const ctx = t.contextPlayed === false ? 'none' : (t.contextKind ?? 'none');
  return [`deg:${m}:${p}`, `reg:${m}:${p}@${t.registerOctave}`, `tim:${m}:${p}@${t.timbre}`, `ctx:${m}:${p}@${ctx}`];
}

/** Dictation keys: degree, two-note move, and degree at a position. */
export function dictationPatterns(target: number[], mode: Mode): string[] {
  const m = modeTag(mode);
  const keys = new Set<string>();
  target.forEach((s, i) => {
    keys.add(`deg:${m}:${pc(s)}`);
    keys.add(`pos:${m}:${pc(s)}@${i}`);
    if (i > 0) keys.add(`int:${m}:${pc(target[i - 1])}>${pc(s)}`);
  });
  return [...keys];
}

/** Pattern keys a trial exercises, recomputed from its fields (see the key list above). */
export const trialPatterns = (t: TrialRec) => (t.exercise === 'dictation' ? dictationPatterns(t.target, t.mode) : singlePatterns(t));

/** Indices of the scored notes that belong to a pattern key (an interval's two notes). */
export function patternNotes(t: TrialRec, key: string): number[] {
  if (t.exercise === 'single') return scored(t, 0) && singlePatterns(t).includes(key) ? [0] : [];
  const [kind, m, body] = key.split(':');
  if (m !== modeTag(t.mode) || body === undefined) return [];
  const notes = new Set<number>();
  const pcs = t.target.map(pc);
  if (kind === 'deg') pcs.forEach((p, i) => p === +body && notes.add(i));
  if (kind === 'pos') {
    const [p, i] = body.split('@').map(Number);
    if (pcs[i] === p) notes.add(i);
  }
  if (kind === 'int') {
    const [a, b] = body.split('>').map(Number);
    for (let i = 1; i < pcs.length; i++) if (pcs[i - 1] === a && pcs[i] === b) notes.add(i - 1).add(i);
  }
  return [...notes].filter((i) => scored(t, i)).sort((a, b) => a - b);
}

const SHAKY = 0.3; // a right answer that was slow or needed a replay
const AIDED = 0.6; // a right answer after the hint button, or one reported as not sure

/**
 * Error weight for each pattern of a finished trial. Correct answers that were slow,
 * replayed or hinted count partly, and one reported as heard as another tone counts as a miss
 * (session/heard.ts). Unscored notes are left out; a two-note move with one unscored note is
 * scored on its other note.
 */
export function outcomes(t: TrialRec, slowMs: number): Outcome[] {
  const soft = t.aided ? AIDED : latency(t) > slowMs || replayed(t) ? SHAKY : 0;
  if (t.exercise === 'single') {
    if (!scored(t, 0)) return [];
    const heard = heardAs(t, 0);
    const err = !t.correct[0] ? 1 : heard === pc(t.target[0]) ? soft : heard === UNSURE ? AIDED : 1;
    return singlePatterns(t).map((key) => ({ key, err }));
  }
  const m = modeTag(t.mode);
  const out: Outcome[] = [];
  t.target.forEach((s, i) => {
    const p = pc(s);
    if (scored(t, i)) {
      const err = t.correct[i] ? soft : 1;
      out.push({ key: `deg:${m}:${p}`, err }, { key: `pos:${m}:${p}@${i}`, err });
    }
    if (i > 0) {
      const notes = [i - 1, i].filter((j) => scored(t, j));
      if (notes.length) out.push({ key: `int:${m}:${pc(t.target[i - 1])}>${p}`, err: notes.every((j) => t.correct[j]) ? soft : 1 });
    }
  });
  return out;
}

// ---- Beta sampling ----

function gammaSample(k: number): number {
  // Marsaglia–Tsang; boost for k < 1
  if (k < 1) return gammaSample(k + 1) * Math.pow(Math.random(), 1 / k);
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do {
      const u1 = Math.random() || 1e-12;
      const u2 = Math.random();
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v ** 3;
    const u = Math.random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export const betaSample = (a: number, b: number) => {
  const x = gammaSample(a);
  return x / (x + gammaSample(b));
};

interface Stat {
  err: number;
  ok: number;
  last: number;
}

/** Recency used when choosing questions (the stats page keeps the long memory, 1). */
export const SELECTION_RECENCY = 0.85;

/** How hard to make a weak-spot question: its error estimate decides the conditions. */
export type Difficulty = 'easy' | 'mid' | 'hard';

export class WeaknessModel {
  private stats = new Map<string, Stat>();
  private n = 0; // trials seen
  private rts: number[] = [];
  // conf.get('M:6').get(8): how often (recency-weighted) major ♯4 was answered as ♭6
  private conf = new Map<string, Map<number, number>>();

  constructor(
    history: TrialRec[] = [],
    private halfLife = 150,
    private recency = 1,
  ) {
    for (const t of history) this.add(t);
  }

  /** Answers slower than twice the median correct (unreplayed) latency count as shaky. */
  slowThreshold(): number {
    if (this.rts.length < 10) return Infinity;
    const s = [...this.rts].sort((a, b) => a - b);
    return 2 * s[Math.floor(s.length / 2)];
  }

  /**
   * Count one answered question and fold in its pattern outcomes. The degree exercises come
   * in through add(); another exercise (chords) scores its own trials and calls this.
   */
  addOutcomes(outs: Outcome[]) {
    this.n++;
    for (const o of outs) {
      const s = this.decayed(o.key);
      // With recency < 1 each new answer on a pattern fades its older ones (0.85: about the
      // last 7 count), so it stops looking weak after a handful of right answers, not dozens.
      s.err = s.err * this.recency + o.err;
      s.ok = s.ok * this.recency + 1 - o.err;
      this.stats.set(o.key, s);
    }
  }

  add(t: TrialRec) {
    const slow = this.slowThreshold();
    const lat = latency(t);
    if (trialOk(t) && !replayed(t) && Number.isFinite(lat)) {
      this.rts.push(lat);
      if (this.rts.length > 300) this.rts.shift();
    }
    this.addOutcomes(outcomes(t, slow));
    // what each degree gets mistaken for, as far as the user could say
    const m = modeTag(t.mode);
    t.target.forEach((s, i) => {
      if (!scored(t, i)) return;
      const key = `${m}:${pc(s)}`;
      let row = this.conf.get(key);
      if (!row) this.conf.set(key, (row = new Map()));
      for (const [a, w] of row) row.set(a, w * this.recency);
      const heard = heardAs(t, i);
      if (heard >= 0 && heard !== pc(s)) row.set(heard, (row.get(heard) ?? 0) + 1);
    });
  }

  private decayed(key: string): Stat {
    const s = this.stats.get(key);
    if (!s) return { err: 0, ok: 0, last: this.n };
    const f = Math.pow(0.5, (this.n - s.last) / this.halfLife);
    return { err: s.err * f, ok: s.ok * f, last: this.n };
  }

  /** Posterior mean error rate (prior Beta(1, 2)). */
  errorRate(key: string): number {
    const s = this.decayed(key);
    return (1 + s.err) / (3 + s.err + s.ok);
  }

  evidence(key: string): number {
    const s = this.decayed(key);
    return s.err + s.ok;
  }

  sample(key: string): number {
    const s = this.decayed(key);
    return betaSample(1 + s.err, 2 + s.ok);
  }

  /** Thompson sampling: the candidate whose sampled error rate is highest. */
  pick(candidates: string[]): string {
    // unseen candidates stay in (drawn from the prior), so untried degrees get their turn
    let best = candidates[0];
    let bestV = -1;
    for (const k of candidates) {
      const v = this.sample(k);
      if (v > bestV) {
        bestV = v;
        best = k;
      }
    }
    return best;
  }

  /**
   * Practice at 17% success teaches little, and so does 100%. A pattern that mostly fails is
   * asked in its easiest conditions first, one that mostly works in its hardest.
   */
  difficulty(key: string): Difficulty {
    const e = this.errorRate(key);
    return e >= 0.45 ? 'easy' : e <= 0.2 ? 'hard' : 'mid';
  }

  /**
   * One of `candidates` (condition keys such as registers of one degree) for the wanted
   * difficulty: the one that works best, any, or the weakest (Thompson). `prior` nudges
   * unseen candidates (e.g. chord contexts fix the key more firmly than scales).
   */
  pickCondition(candidates: string[], level: Difficulty, prior: (key: string) => number = () => 0): string {
    if (level === 'hard') return this.pick(candidates);
    if (level === 'mid') return candidates[Math.floor(Math.random() * candidates.length)];
    let best: string[] = [];
    let bestV = Infinity;
    for (const k of candidates) {
      const v = this.errorRate(k) + prior(k);
      if (v < bestV - 1e-9) {
        bestV = v;
        best = [k];
      } else if (Math.abs(v - bestV) <= 1e-9) best.push(k);
    }
    return best[Math.floor(Math.random() * best.length)];
  }

  /**
   * The degree most often confused with `p` (either way round), drawn in proportion to how
   * often, among `pool`. Null when there is no real evidence of a confusion.
   */
  confuser(mode: Mode, p: number, pool: number[]): number | null {
    const m = modeTag(mode);
    const w = pool
      .filter((x) => x !== p)
      .map((x) => ({ x, w: (this.conf.get(`${m}:${p}`)?.get(x) ?? 0) + (this.conf.get(`${m}:${x}`)?.get(p) ?? 0) }));
    const total = w.reduce((a, b) => a + b.w, 0);
    if (total < 1) return null;
    let r = Math.random() * total;
    for (const c of w) {
      r -= c.w;
      if (r <= 0) return c.x;
    }
    return w[w.length - 1].x;
  }

  /** What `p` gets answered as, most frequent first (weights are recency-faded counts). */
  confusions(mode: Mode, p: number): { answer: number; weight: number }[] {
    return [...(this.conf.get(`${modeTag(mode)}:${p}`) ?? [])]
      .map(([answer, weight]) => ({ answer, weight }))
      .filter((c) => c.weight > 0.05)
      .sort((a, b) => b.weight - a.weight);
  }

  /**
   * Keys with some evidence, ranked by a cautious error estimate (posterior mean minus two
   * sd) so that sparse keys with a few unlucky misses don't crowd out well-measured
   * weaknesses. `rate` is the posterior mean.
   */
  weakest(prefix = '', min = 3, limit = 8): { key: string; rate: number; n: number }[] {
    const out: { key: string; rate: number; n: number; score: number }[] = [];
    for (const key of this.stats.keys()) {
      if (!key.startsWith(prefix)) continue;
      const s = this.decayed(key);
      const n = s.err + s.ok;
      if (n < min) continue;
      const a = 1 + s.err;
      const b = 2 + s.ok;
      const rate = a / (a + b);
      const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
      out.push({ key, rate, n, score: rate - 2 * sd });
    }
    return out
      .sort((x, y) => y.score - x.score)
      .slice(0, limit)
      .map(({ key, rate, n }) => ({ key, rate, n }));
  }
}

// ---- re-asking what was just missed ----

export interface Retry {
  mode: Mode;
  pc: number;
  due: number; // question index in the session from which it may be asked again
  stage: number; // 0 = just missed, 1 = got it once on the re-ask
  register?: number;
  timbre?: string;
}

/**
 * Missed degrees come back a few questions later in another key (the miss is fresh, the
 * pitch memory is gone), and once more after a longer gap when that goes well. Lives for
 * one session; the weakness model carries the long term.
 */
export class RetryQueue {
  private items: Retry[] = [];
  static readonly SOON = 3;
  static readonly LATER = 8;

  /** A wrong answer: (re)schedule the degree soon. */
  miss(mode: Mode, p: number, index: number, cond: { register?: number; timbre?: string } = {}) {
    this.drop(mode, p);
    this.items.push({ mode, pc: p, due: index + RetryQueue.SOON, stage: 0, ...cond });
  }

  /** A re-ask went well: once more after a longer gap, then it is done. */
  pass(mode: Mode, p: number, index: number) {
    const it = this.items.find((x) => x.mode === mode && x.pc === p);
    if (!it) return;
    if (it.stage >= 1) this.drop(mode, p);
    else {
      it.stage = 1;
      it.due = index + RetryQueue.LATER;
      delete it.register;
      delete it.timbre;
    }
  }

  private drop(mode: Mode, p: number) {
    this.items = this.items.filter((x) => !(x.mode === mode && x.pc === p));
  }

  /** The longest-waiting due item whose mode and degree are allowed right now. */
  due(index: number, allowed: (mode: Mode, p: number) => boolean): Retry | null {
    const ready = this.items.filter((x) => x.due <= index && allowed(x.mode, x.pc)).sort((a, b) => a.due - b.due);
    return ready[0] ?? null;
  }

  get size() {
    return this.items.length;
  }
}
