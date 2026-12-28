// Analysis of the trial log: random vs biased performance, chance-corrected per-degree
// scores (hit rate vs how often the user presses that answer), response times, and
// accuracy spread across tonic height / register / timbre. Notes whose answer was shown
// as a hint are never scored. 모르겠음 (session/heard.ts) is a miss in every hit rate, but not an
// answer: it is left out of what tones are taken for and of the answer times.
import type { Selection, TrialRec } from '../data/db';
import { type Mode, pc } from '../music/theory';
import { UNSURE, heardAs } from '../session/heard';
import { slipped } from '../session/rescue';
import { WeaknessModel, noteLatencies, patternNotes, scored, trialOk, trialPatterns, units } from './model';

export interface Rate {
  ok: number;
  n: number;
}
const rate = (): Rate => ({ ok: 0, n: 0 });
export const pct = (r: Rate) => (r.n ? r.ok / r.n : NaN);

/** 95% Wilson interval of a proportion: how far the true rate may sit from ok/n. */
export function wilson(ok: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = ok / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

const medianOf = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);

// ---- per-degree mastery ----

/**
 * solid: right and quick · slow: right but worked out · confused: mostly mistaken for one
 * other degree · learning / weak: not reliable yet · sparse: too few answers to say.
 */
export type Stage = 'solid' | 'slow' | 'confused' | 'learning' | 'weak' | 'sparse';

export interface MasteryRow {
  mode: Mode;
  pc: number;
  n: number;
  hit: number; // unaided hit rate
  lo: number; // 95% interval of hit
  hi: number;
  fa: number; // pressed when it was another degree
  guessed: boolean; // pressed far more often than the other degrees when wrong: a "when unsure" answer
  medianRt: number; // of right answers, ms
  top: { answer: number; share: number } | null; // what it is most often mistaken for (share of its errors)
  stage: Stage;
}

/** A right answer within this time counts as "heard at once" rather than worked out. */
export function fastThreshold(trials: TrialRec[]): number {
  const ok: number[] = [];
  for (const t of trials) noteLatencies(t).forEach((ms, j) => Number.isFinite(ms) && t.correct[j] && ok.push(ms));
  const m = medianOf(ok);
  return Number.isFinite(m) ? Math.min(5000, Math.max(1500, 1.5 * m)) : 2500;
}

export function mastery(trials: TrialRec[]): MasteryRow[] {
  const fastMs = fastThreshold(trials);
  const rows: MasteryRow[] = [];
  for (const mode of ['major', 'minor'] as const) {
    const ts = trials.filter((t) => t.mode === mode);
    if (!ts.length) continue;
    const g = Array.from({ length: 12 }, () => ({ n: 0, hit: 0, offeredNot: 0, fa: 0, rts: [] as number[], conf: new Map<number, number>(), unsure: 0 }));
    for (const t of ts) {
      const lat = noteLatencies(t);
      t.target.forEach((s, j) => {
        if (!scored(t, j)) return;
        const p = pc(s);
        const ans = t.answer[j];
        g[p].n++;
        if (ans === p) {
          if (!t.aided) g[p].hit++;
          if (Number.isFinite(lat[j])) g[p].rts.push(lat[j]);
        } else {
          const heard = heardAs(t, j); // a wrong key for a tone heard right is not a confusion
          if (heard === UNSURE) g[p].unsure++;
          else if (heard !== p) g[p].conf.set(heard, (g[p].conf.get(heard) ?? 0) + 1);
        }
        for (const c of t.choiceSet) {
          if (c === p) continue;
          g[c].offeredNot++;
          if (ans === c) g[c].fa++;
        }
      });
    }
    // tones that are never asked can be pressed too (on the keyboard, and since v0.17 on the pad),
    // and their rare presses would pull the usual rate down
    const asksLess = ts.some((t) => t.keyboard || t.choiceSet.length > t.degreePool.length);
    const fas = g.filter((x) => x.offeredNot >= 20 && (!asksLess || x.n > 0)).map((x) => x.fa / x.offeredNot);
    const base = medianOf(fas);
    g.forEach((x, p) => {
      if (!x.n && !x.offeredNot) return;
      const hit = x.n ? x.hit / x.n : NaN;
      const [lo, hi] = wilson(x.hit, x.n);
      const fa = x.offeredNot ? x.fa / x.offeredNot : 0;
      const errors = [...x.conf.values()].reduce((a, b) => a + b, x.unsure);
      const best = [...x.conf.entries()].sort((a, b) => b[1] - a[1])[0];
      const top = best && errors ? { answer: best[0], share: best[1] / errors } : null;
      const medianRt = medianOf(x.rts);
      let stage: Stage;
      if (x.n < 6) stage = 'sparse';
      else if (hit >= 0.85) stage = Number.isFinite(medianRt) && medianRt <= fastMs ? 'solid' : 'slow';
      else if (best && best[1] >= 3 && top!.share >= 0.4) stage = 'confused';
      else stage = hit >= 0.6 ? 'learning' : 'weak';
      const guessed = x.fa >= 4 && fa >= 0.06 && Number.isFinite(base) && fa >= 2.5 * Math.max(base, 0.01);
      rows.push({ mode, pc: p, n: x.n, hit, lo, hi, fa, guessed, medianRt, top, stage });
    });
  }
  return rows;
}

// ---- 모르겠음, and what was told after the answer ----

export interface HeardRow {
  mode: Mode;
  pc: number;
  n: number; // times asked
  unsure: number; // answered 모르겠음
  felt: Map<number, number>; // told after the answer: heard as another tone, whatever was pressed
  doubt: number; // a tone was pressed, and told after it that it was not sure
}

/**
 * How often the user could not say, and what notes were heard as where the answer alone would not
 * show it (session/heard.ts). Only degrees with something to tell have a row.
 */
export function heardReport(trials: TrialRec[]) {
  const rows = new Map<string, HeardRow>();
  const named = rate(); // the answers that name a tone, and how many of them were right
  let unsure = 0;
  let hidden = 0; // right answers that were heard as another tone
  let slips = 0; // wrong answers to a note that was heard right
  for (const t of trials) {
    t.target.forEach((s, i) => {
      if (!scored(t, i)) return;
      const p = pc(s);
      const k = `${t.mode}:${p}`;
      if (!rows.has(k)) rows.set(k, { mode: t.mode, pc: p, n: 0, unsure: 0, felt: new Map(), doubt: 0 });
      const row = rows.get(k)!;
      row.n++;
      if (t.answer[i] === UNSURE) {
        row.unsure++;
        unsure++;
        return;
      }
      named.n++;
      if (t.correct[i]) named.ok++;
      if (t.felt === undefined) return;
      if (t.felt === UNSURE) row.doubt++;
      else if (t.felt !== p) {
        row.felt.set(t.felt, (row.felt.get(t.felt) ?? 0) + 1);
        if (t.correct[i]) hidden++;
      } else if (!t.correct[i]) slips++;
    });
  }
  return {
    unsure,
    named,
    hidden,
    slips,
    rows: [...rows.values()]
      .filter((r) => r.unsure || r.felt.size || r.doubt)
      .sort((a, b) => (a.mode === b.mode ? a.pc - b.pc : a.mode === 'major' ? -1 : 1)),
  };
}

/** Outcomes (true = correct) of the scored notes that belong to any of the keys, each note once. */
export function patternHits(t: TrialRec, keys: string[]): boolean[] {
  const notes = new Set(keys.flatMap((k) => patternNotes(t, k)));
  return [...notes].map((i) => t.correct[i]);
}

function add(r: Rate, hits: boolean[]) {
  for (const h of hits) {
    r.n++;
    if (h) r.ok++;
  }
}

/**
 * The night a moment belongs to, as a number that grows by one a day. Nights run from noon to
 * noon, as astronomers count them: practice here often goes on past midnight, and one sitting
 * should not fall into two days.
 */
export function nightOf(ms: number): number {
  const d = new Date(ms - 12 * 3_600_000);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

export interface TrendPoint {
  id: number; // the night, or the chunk
  start: number;
  random: Rate;
  weakRandom: Rate;
  weakBiased: Rate;
}

/** Random-question accuracy per night, oldest first: the trend of the chord exercises. */
export function nightPoints<T extends { tPresented: number; selection: Selection }>(trials: T[], hits: (t: T) => boolean[]): TrendPoint[] {
  const by = new Map<number, TrendPoint>();
  for (const t of trials) {
    if (t.selection !== 'random') continue;
    const id = nightOf(t.tPresented);
    if (!by.has(id)) by.set(id, { id, start: t.tPresented, random: rate(), weakRandom: rate(), weakBiased: rate() });
    add(by.get(id)!.random, hits(t));
  }
  return [...by.values()].sort((a, b) => a.start - b.start);
}

export interface KeyHold {
  since: Rate[]; // random questions by how many came after the context: none, 1-3, 4-7, 8 or more
  after: { hits: Rate; misses: Rate }; // after two right, or two wrong, answers in a row in the same key
}

/**
 * How well a key holds while its context is not repeated (맥락 주기, keyboard runs).
 *
 * Why it exists: in the log of December 2026 single notes without a drone went from 86% right after
 * the context to 12% eight questions later, and to 16% after two misses in a row (61% after two
 * hits). A miss in a held key is then often not a degree misheard but a do that has slipped,
 * and practising on without the key teaches little. The page shows it, and `settings.rescue` acts
 * on it. Trials must be oldest first.
 */
export function keyHold(trials: TrialRec[]): { none: KeyHold; drone: KeyHold } {
  const empty = (): KeyHold => ({ since: [rate(), rate(), rate(), rate()], after: { hits: rate(), misses: rate() } });
  const out = { none: empty(), drone: empty() };
  let since = 0;
  let run: boolean[] = []; // the last two answers given in this key since its context: missed or not
  trials.forEach((t, i) => {
    if (t.contextPlayed || t.contextReplays > 0 || trials[i - 1]?.sessionId !== t.sessionId) {
      since = 0;
      run = [];
    }
    const h = out[t.drone ? 'drone' : 'none'];
    if (t.selection === 'random') add(h.since[since === 0 ? 0 : since <= 3 ? 1 : since <= 7 ? 2 : 3], units(t));
    if (run.length > 1 && run[0] === run[1]) add(run[0] ? h.after.misses : h.after.hits, units(t));
    run = [slipped(units(t)), ...run].slice(0, 2);
    since++;
  });
  return out;
}

// Inverse normal CDF (Acklam) for d′.
function zInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -zInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export interface DegreeRow {
  pc: number;
  n: number; // times it was the target
  hit: number; // P(answer d | target d)
  pressed: number; // times the user answered d
  fa: number; // P(answer d | target not d, d was offered)
  corrected: number; // hit - fa
  dprime: number;
  medianRt: number;
}

// The tonic is C3 (MIDI 48) + pitch class ± 50 cents, so the bands cut halfway between
// semitones and every pitch class lands in one band whatever its detune.
const TONIC_BANDS = ['낮음 (C3–D3)', '중저 (D♯3–F3)', '중고 (F♯3–G♯3)', '높음 (A3–B3)'];
const tonicBand = (hz: number) => {
  const semis = 12 * Math.log2(hz / 130.8128); // from C3
  return Math.min(3, Math.max(0, Math.floor((semis + 0.5) / 3)));
};

/** Trials must be oldest first, so a session's trials are adjacent and in order. */
export function analyze(trials: TrialRec[], opts: { cleanOnly?: boolean } = {}) {
  const all = trials;
  // selection of the question that really came just before; null at a session start or a gap
  const prevSel: (Selection | null)[] = all.map((t, i) => {
    const p = all[i - 1];
    return p && p.sessionId === t.sessionId && p.index === t.index - 1 ? p.selection : null;
  });
  // clean = same mode as the previous question (one-step memory assumption)
  const use = (i: number) => !opts.cleanOnly || prevSel[i] === all[i].selection;

  // ---- weak patterns, chosen prospectively ----
  // A trial counts toward the weak lines when it exercises a pattern that was among the
  // weakest before it was answered. Picking the set from the final model instead makes the
  // recent end low by construction: those patterns are in the set because they just failed.
  const model = new WeaknessModel();
  let ws = new Set<string>();
  const weakAt = all.map((t, i) => {
    // refreshed at each session start and every 10 questions (ranking every trial is slow on a long log)
    if (i % 10 === 0 || all[i - 1].sessionId !== t.sessionId) ws = new Set(model.weakest('', 3, 6).map((w) => w.key));
    model.add(t);
    return trialPatterns(t).filter((k) => ws.has(k));
  });
  const weak = model.weakest('', 3, 6);

  // ---- trend, per night and per chunk of 20 questions ----
  // (it was per session: with many sessions of a few questions each that was mostly noise)
  const trend = (groupOf: (t: TrialRec, i: number) => number) => {
    const groups = new Map<number, TrendPoint>();
    all.forEach((t, i) => {
      const g = groupOf(t, i);
      if (!groups.has(g)) groups.set(g, { id: g, start: t.tPresented, random: rate(), weakRandom: rate(), weakBiased: rate() });
      if (!use(i)) return;
      const p = groups.get(g)!;
      if (t.selection === 'random') add(p.random, units(t));
      add(t.selection === 'random' ? p.weakRandom : p.weakBiased, patternHits(t, weakAt[i]));
    });
    return [...groups.values()].sort((a, b) => a.start - b.start);
  };
  const nights = trend((t) => nightOf(t.tPresented));
  const chunks = trend((_, i) => Math.floor(i / 20));

  // ---- overall ----
  // first / clean / sessionFirst split random questions by what came before them (the
  // transition effect), so they ignore the clean toggle.
  const overall = { random: rate(), biased: rate(), clean: rate(), first: rate(), sessionFirst: rate() };
  all.forEach((t, i) => {
    if (use(i)) add(t.selection === 'random' ? overall.random : overall.biased, units(t));
    if (t.selection !== 'random') return;
    add(prevSel[i] === null ? overall.sessionFirst : prevSel[i] === 'random' ? overall.clean : overall.first, units(t));
  });

  // ---- per-degree with chance correction ----
  const deg = new Map<number, { n: number; hit: number; pressed: number; offeredNot: number; faCount: number; rts: number[] }>();
  const get = (p: number) => {
    if (!deg.has(p)) deg.set(p, { n: 0, hit: 0, pressed: 0, offeredNot: 0, faCount: 0, rts: [] });
    return deg.get(p)!;
  };
  const confusion = new Map<string, number>();
  let chanceSum = 0;
  let chanceN = 0;
  all.forEach((t, i) => {
    if (!use(i)) return;
    const lat = noteLatencies(t);
    t.target.forEach((s, j) => {
      if (!scored(t, j)) return;
      const target = pc(s);
      const ans = t.answer[j];
      chanceSum += 1 / Math.max(1, Math.min(t.choiceSet.length, t.degreePool.length)); // a guess among the tones that can come
      chanceN++;
      const g = get(target);
      g.n++;
      if (ans === target && !t.aided) g.hit++; // an answer after the hint button is not a clean hit
      if (Number.isFinite(lat[j])) g.rts.push(lat[j]);
      if (ans !== UNSURE) get(ans).pressed++;
      for (const c of t.choiceSet) {
        if (c === target) continue;
        const o = get(c);
        o.offeredNot++;
        if (ans === c) o.faCount++;
      }
      confusion.set(`${target}>${ans}`, (confusion.get(`${target}>${ans}`) ?? 0) + 1);
    });
  });
  const median = medianOf;
  const degrees: DegreeRow[] = [...deg.entries()]
    .filter(([, g]) => g.n > 0)
    .map(([p, g]) => {
      const hit = g.hit / g.n;
      const fa = g.offeredNot ? g.faCount / g.offeredNot : 0;
      // log-linear correction keeps d′ finite at 0% / 100%
      const H = (g.hit + 0.5) / (g.n + 1);
      const F = (g.faCount + 0.5) / (g.offeredNot + 1);
      return { pc: p, n: g.n, hit, pressed: g.pressed, fa, corrected: hit - fa, dprime: zInv(H) - zInv(F), medianRt: median(g.rts) };
    })
    .sort((a, b) => a.pc - b.pc);

  // ---- response time vs accuracy, per note ----
  const rtBins = [
    { label: '< 1초', max: 1000, r: rate() },
    { label: '1–2초', max: 2000, r: rate() },
    { label: '2–4초', max: 4000, r: rate() },
    { label: '4초 이상', max: Infinity, r: rate() },
  ];
  const rtCorrect: number[] = [];
  const rtWrong: number[] = [];
  all.forEach((t, i) => {
    if (!use(i)) return;
    noteLatencies(t).forEach((ms, j) => {
      if (!Number.isFinite(ms)) return; // hinted, answered before it sounded, or an unreliable old record
      const ok = t.correct[j];
      add(rtBins.find((b) => ms < b.max)!.r, [ok]);
      (ok ? rtCorrect : rtWrong).push(ms);
    });
  });

  // ---- condition spread (relation learning check) ----
  const group = (keyOf: (t: TrialRec) => string, orderOf: (t: TrialRec) => number = () => 0) => {
    const m = new Map<string, { r: Rate; o: number }>();
    all.forEach((t, i) => {
      if (!use(i)) return;
      const k = keyOf(t);
      if (!m.has(k)) m.set(k, { r: rate(), o: orderOf(t) });
      add(m.get(k)!.r, units(t));
    });
    return [...m.entries()].sort(([a, x], [b, y]) => x.o - y.o || (a < b ? -1 : 1)).map(([k, { r }]) => ({ k, r }));
  };
  const conditions = {
    tonic: group((t) => TONIC_BANDS[tonicBand(t.tonicHz)], (t) => tonicBand(t.tonicHz)),
    register: group((t) => `${t.registerOctave >= 0 ? '+' : ''}${t.registerOctave} 옥타브`, (t) => t.registerOctave),
    timbre: group((t) => t.timbre),
    context: group((t) => (t.contextPlayed ? (t.contextKind ?? '?') + (t.contextLabel?.includes('V–i') && t.contextKind !== 'cadence' ? '+tail' : '') : '맥락 없음')),
    drone: group((t) => (t.drone ? '드론 있음' : '드론 없음')),
    mode: group((t) => (t.mode === 'major' ? '장조' : '단조')),
    octaveMode: group((t) => (t.octaveMode ? '옥타브까지 답함' : '음 이름만')),
    answerMode: group((t) => (t.unasked?.length ? '마지막 음만' : '모든 음')),
    gap: group((t) => (t.noteGap === 'rest' ? '음 사이 쉼' : t.noteGap === 'tonic' ? '음 사이 으뜸음' : t.noteGap === 'pause' ? '음 사이 긴 쉼 (2.5초)' : '붙여서')),
  };

  // ---- speed: heard at once vs worked out ----
  const fastMs = fastThreshold(all);
  const speed = { fast: rate(), slow: rate() };
  all.forEach((t, i) => {
    if (!use(i)) return;
    noteLatencies(t).forEach((ms, j) => Number.isFinite(ms) && add(ms <= fastMs ? speed.fast : speed.slow, [t.correct[j] && !t.aided]));
  });

  // ---- dictation: where a melody goes wrong ----
  // shifted: the first note is wrong but every move between the answers is right, i.e. the
  // line was heard as intervals from a misplaced start rather than against the tonic.
  const errorTypes = { ok: 0, shifted: 0, firstWrong: 0, laterWrong: 0 };
  const moves = { step: rate(), third: rate(), leap: rate() };
  const moveShape = { n: 0, direction: 0, size: 0 }; // of the answered moves: right direction, right size
  const afterNote = { ok: rate(), bad: rate() }; // a note's accuracy after the previous note was right / wrong
  all.forEach((t, i) => {
    if (!use(i) || t.exercise !== 'dictation' || t.target.length < 2) return;
    const full = t.target.every((_, j) => scored(t, j));
    if (full) {
      const moveOk = !t.answer.includes(UNSURE) && t.target.every((s, j) => j === 0 || pc(t.answer[j] - t.answer[j - 1]) === pc(s - t.target[j - 1]));
      if (t.correct.every(Boolean)) errorTypes.ok++;
      else if (!t.correct[0]) errorTypes[moveOk ? 'shifted' : 'firstWrong']++;
      else errorTypes.laterWrong++;
    }
    for (let j = 1; j < t.target.length; j++) {
      if (!scored(t, j)) continue;
      const d = t.target[j] - t.target[j - 1];
      if (d !== 0) add(moves[Math.abs(d) <= 2 ? 'step' : Math.abs(d) <= 4 ? 'third' : 'leap'], [t.correct[j]]);
      if (!scored(t, j - 1)) continue;
      add(t.correct[j - 1] ? afterNote.ok : afterNote.bad, [t.correct[j]]);
      if (d !== 0 && Math.abs(d) <= 6 && t.answer[j] !== UNSURE && t.answer[j - 1] !== UNSURE) {
        const ai = ((((t.answer[j] - t.answer[j - 1]) % 12) + 18) % 12) - 6;
        moveShape.n++;
        if (Math.sign(ai) === Math.sign(d)) moveShape.direction++;
        if (ai === d) moveShape.size++;
      }
    }
  });
  const aided = all.filter((t, i) => use(i) && t.aided).length;

  // ---- octave answering: of the notes whose degree was right, how many had the octave too ----
  const octave = rate();
  all.forEach((t, i) => {
    if (!use(i) || !t.octaveMode || !t.octaveOk) return;
    // on the pad the first answer sets the octave, on the keyboard it is asked like the rest
    t.target.forEach((_, j) => (j > 0 || t.keyboard) && scored(t, j) && t.correct[j] && add(octave, [t.octaveOk![j]]));
  });

  // ---- sequential effects (one-step memory assumption) ----
  // Only random questions that follow a random question: their content doesn't depend on
  // history and no mode switch is involved, so a gap between the bars comes from the user,
  // not from the hidden schedule (wrong answers cluster on biased pairs).
  const afterOk = rate();
  const afterBad = rate();
  all.forEach((t, i) => {
    if (t.selection !== 'random' || prevSel[i] !== 'random') return;
    add(trialOk(all[i - 1]) ? afterOk : afterBad, units(t));
  });

  return {
    count: all.length,
    nights,
    chunks,
    overall,
    degrees,
    confusion,
    chance: chanceN ? chanceSum / chanceN : NaN,
    rtBins,
    rtMedian: { correct: median(rtCorrect), wrong: median(rtWrong) },
    conditions,
    sequential: { afterOk, afterBad },
    weak,
    speed,
    fastMs,
    errorTypes,
    moves,
    moveShape,
    afterNote,
    aided,
    octave,
  };
}

export type Analysis = ReturnType<typeof analyze>;
