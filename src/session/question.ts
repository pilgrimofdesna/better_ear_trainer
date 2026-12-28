// Builds one question: continuous reference pitch, random register/timbre/context,
// and the target chosen randomly or toward a weak pattern.
//
// Weak-spot ("biased") questions come in pairs. The first asks a weak degree (or one that
// was just missed, a few questions later in a new key), in conditions matched to how weak
// it is. The second stays in the same key and asks the degree it gets confused with, so the
// two can be told apart side by side.
import { type Mode, freqOf, pc, pick, presetDegrees, uniform, midiToHz, rand } from '../music/theory';
import { makeContext, type ContextKind, type ContextPhrase } from '../music/context';
import { generateMelody, type Melody } from '../music/melody';
import { type Difficulty, type RetryQueue, type Slot, type WeaknessModel, dictationPatterns, modeTag, singlePatterns, tagMode } from '../adaptive/model';
import { KEY_RUN, fitToKeyboard, keyboardReference, octavesOnKeyboard } from './keyboard';
import type { TimbreId } from '../audio/timbres';
import { playable, seated } from '../audio/strings';
import type { DegreeExercise } from '../data/db';
import type { Settings } from '../settings';

export interface Reference {
  mode: Mode;
  tonicPc: number;
  detuneCents: number;
  tonicHz: number;
}

export interface Question extends Reference {
  exercise: DegreeExercise;
  slot: Slot;
  context: ContextPhrase | null;
  contextTimbre: TimbreId;
  timbre: TimbreId;
  drone: boolean;
  droneLevel?: number; // dictation: level of the sustained tonic for this question
  target: number[];
  registerOctave: number;
  noteDur: number;
  noteIoi: number; // onset to onset; longer than noteDur when the notes are spaced
  gap: 'none' | 'rest' | 'tonic' | 'pause';
  unasked: number[]; // target indices that are played but not asked for
  octave: boolean; // the answer must name the octave too
  keyRun?: number; // answered on the piano keyboard: questions asked in this key before this one
  choiceSet: number[];
  degreePool: number[];
  biasPattern?: string;
  biasLevel?: Difficulty;
  patterns: string[];
  melodyKeyRank?: number;
  melodyAttempts?: number;
}

export function newReference(modes: Mode[], detune: boolean): Reference {
  const tonicPc = rand(12);
  const detuneCents = detune ? uniform(-50, 50) : 0;
  // tonic lives between about B2 and C4; the target register is randomized separately
  const tonicHz = midiToHz(48 + tonicPc + detuneCents / 100);
  return { mode: pick(modes.length ? modes : (['major'] as Mode[])), tonicPc, detuneCents, tonicHz };
}

/** Share of questions with a drone in "섞기" mode: half gives the best with/without comparison. */
export const DRONE_MIX_SHARE = 0.5;

/** Questions over which a fading drone goes from its set level to silence. */
export const DRONE_FADE_QUESTIONS = 30;

export function droneLevelAt(level: number, fade: boolean, index: number): number {
  if (!fade) return level;
  return level * Math.max(0, 1 - index / DRONE_FADE_QUESTIONS);
}

/** Onset-to-onset time as a multiple of the note length, for each kind of gap. */
export const GAP_IOI = { none: 1, rest: 1.7, tonic: 2, pause: 1 } as const;
/** "긴 쉼": silence between the notes, long enough for the first note's echo to fade. */
export const PAUSE_SECONDS = 2.5;

// Chords and a held tonic fix the key more firmly than a scale or a bare arpeggio, so an
// untried context of those kinds is assumed a little easier.
const CONTEXT_PRIOR: Record<ContextKind, number> = { cadence: 0, drone: 0, scale: 0.05, arpeggio: 0.05 };

export interface BuildArgs {
  exercise: DegreeExercise;
  s: Settings;
  slot: Slot;
  model: WeaknessModel;
  index: number; // question index in the session
  prevRef: Reference | null;
  prevTargetPc: number | null;
  /** The previous question of the session (for the contrast pair). */
  prev?: Question | null;
  retries?: RetryQueue;
  cutContext?: ContextPhrase | null; // keyboard: the key's context, skipped before it ended, to play with this question
}

/** Whether question `index` of a session starts a new key, with a context of its own. `prev` is the question before it. */
export function opensKey(s: Settings, exercise: DegreeExercise, prev: Pick<Question, 'keyRun'> | null, index: number): boolean {
  if (!s[exercise].keys) return index % Math.max(1, s.contextEvery) === 0;
  return prev?.keyRun === undefined || prev.keyRun + 1 >= KEY_RUN;
}

/** Every tone can be answered, also one that is never asked: on the keyboard, and since v0.17 on the buttons (session/heard.ts). */
const ALL_TONES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const circ = (a: number, b: number) => Math.abs((((a - b) % 12) + 18) % 12 - 6); // pitch-class distance

export function buildQuestion(a: BuildArgs): Question {
  const { s, slot, model } = a;
  const ex = a.exercise === 'single' ? s.single : s.dictation;
  const prevQ = a.prev ?? null;
  const modes: Mode[] = ex.modes.length ? ex.modes : ['major'];
  // Keyboard answers (session/keyboard.ts): the key and the instrument stay for a run of
  // questions, counted from question to question so that skipped ones count too. The context
  // comes once, when the key starts; 맥락부터 plays it again.
  const kb = ex.keys ? s.keyboard : null;
  const run = kb && prevQ?.keyRun !== undefined ? prevQ.keyRun + 1 : 0;
  const newKey = !a.prevRef || opensKey(s, a.exercise, prevQ, a.index);
  const kbRef = kb && newKey ? keyboardReference(pick(modes), kb, a.prevRef?.tonicPc) : null;
  // Drone: always, or drawn per question (independent of the random/biased slot, so the
  // with/without comparison stays fair). The drone is do, so do isn't asked over it.
  const wantDrone = ex.drone || (ex.droneMix && Math.random() < DRONE_MIX_SHARE);
  const droneLevel =
    a.exercise === 'dictation' && wantDrone ? droneLevelAt(s.dictation.droneLevel, s.dictation.droneFade, a.index) : 0;
  const droneOn = a.exercise === 'single' ? wantDrone : droneLevel > 0;
  const poolFor = (mode: Mode) => {
    const degrees = presetDegrees(ex.preset, mode, ex.custom);
    const withoutDo = degrees.filter((p) => p !== 0);
    return droneOn && withoutDo.length ? withoutDo : degrees;
  };
  const on = playable(s.timbres);
  // One instrument plays a whole key on the keyboard, whose lowest notes a violin does not have.
  const timbres: TimbreId[] = kb?.piano ? ['piano'] : on.length ? (kb ? [...new Set(on.map((t) => (t === 'violin' ? 'cello' : t)))] : on) : ['glass'];
  let contextTimbre = pick(timbres);
  const biased = slot.selection === 'biased';
  // second of a weak-spot pair, right after its first
  const pairSecond = biased && slot.pairPos === 1 && !!prevQ && !!a.prevRef && prevQ.slot.selection === 'biased' && prevQ.exercise === a.exercise;
  // modes a weak-spot question may choose: any enabled one in a new key, else the key's own
  const modesNow: Mode[] = kbRef ? [kbRef.mode] : newKey ? modes : [a.prevRef!.mode];

  if (a.exercise === 'single') {
    const octaves = s.single.octaves.length ? s.single.octaves : [0];
    // on the keyboard: wherever the degree lies on it, whatever registers the pad uses
    const octavesFor = (p: number) => (kb ? octavesOnKeyboard(p, (kbRef ?? a.prevRef!).tonicPc) : octaves);
    let plan: { mode: Mode; pc: number; oct?: number; timbre?: TimbreId; ctx?: ContextKind; pattern: string; level?: Difficulty; sameKey?: boolean } | null = null;
    if (pairSecond) {
      const first = pc(prevQ!.target[0]);
      const partner = model.confuser(prevQ!.mode, first, poolFor(prevQ!.mode));
      if (partner !== null)
        plan = {
          mode: prevQ!.mode,
          pc: partner,
          oct: prevQ!.registerOctave,
          timbre: prevQ!.timbre,
          pattern: `pair:${modeTag(prevQ!.mode)}:${first}>${partner}`,
          sameKey: true,
        };
    }
    if (biased && !plan) {
      const ok = (mode: Mode, p: number) => modesNow.includes(mode) && poolFor(mode).includes(p) && p !== a.prevTargetPc;
      const retry = a.retries?.due(a.index, ok) ?? null;
      if (retry) {
        // In a kept key the missed note would come back as the very key just shown, so it is asked
        // in another octave there.
        const others = kb && !newKey ? octavesFor(retry.pc).filter((o) => o !== retry.register) : null;
        plan = {
          mode: retry.mode,
          pc: retry.pc,
          oct: others ? pick(others) : retry.register !== undefined && octavesFor(retry.pc).includes(retry.register) ? retry.register : undefined,
          timbre: timbres.includes(retry.timbre as TimbreId) ? (retry.timbre as TimbreId) : undefined,
          pattern: `retry:${modeTag(retry.mode)}:${retry.pc}`,
        };
      } else {
        // Never the degree just asked, so two questions in a row can't be the same note.
        let cands = modesNow.flatMap((mode) => poolFor(mode).filter((p) => p !== a.prevTargetPc).map((p) => `deg:${modeTag(mode)}:${p}`));
        if (!cands.length) cands = modesNow.flatMap((mode) => poolFor(mode).map((p) => `deg:${modeTag(mode)}:${p}`));
        const key = model.pick(cands);
        const [, m, body] = key.split(':');
        const p = +body;
        // Degree first, then conditions matched to how weak it is: a degree that mostly
        // fails is asked where it works best, one that mostly works where it is weakest.
        const level = model.difficulty(key);
        const cond = (keys: string[], prior?: (k: string) => number) => model.pickCondition(keys, level, prior).split('@')[1];
        plan = {
          mode: tagMode(m),
          pc: p,
          oct: +cond(octavesFor(p).map((o) => `reg:${m}:${p}@${o}`)),
          timbre: cond(timbres.map((t) => `tim:${m}:${p}@${t}`)) as TimbreId,
          ctx: s.contextKinds.length
            ? (cond(
                s.contextKinds.map((k) => `ctx:${m}:${p}@${k}`),
                (k) => CONTEXT_PRIOR[k.split('@')[1] as ContextKind] ?? 0,
              ) as ContextKind)
            : undefined,
          pattern: key,
          level,
        };
      }
    }
    const sameKey = !!plan?.sameKey;
    const ref = newKey && !sameKey ? (kbRef ?? newReference([plan?.mode ?? pick(modes)], s.detune)) : a.prevRef!;
    const context = newKey && !(kb && sameKey) ? makeContext(ref.mode, s.contextKinds, plan?.ctx) : (a.cutContext ?? null);
    const pool = poolFor(ref.mode);
    const targetPc = plan?.pc ?? pick(pool);
    let oct = plan?.oct ?? pick(octavesFor(targetPc));
    let timbre = plan?.timbre ?? pick(timbres);
    if (kb) {
      if (sameKey) {
        // the contrast note as near as it lies to the first, so the two are heard side by side
        const from = prevQ!.target[0];
        const far = (o: number) => Math.abs(targetPc + 12 * o - from);
        oct = octavesOnKeyboard(targetPc, ref.tonicPc).reduce((x, y) => (far(y) < far(x) ? y : x));
      }
      if (!newKey || sameKey) timbre = prevQ!.timbre;
      contextTimbre = timbre;
    }
    const noteDur = uniform(0.9, 1.3);
    const target = [targetPc + 12 * oct];
    timbre = seated(timbre, [freqOf(ref.tonicHz, target[0])]);
    return {
      ...ref,
      exercise: 'single',
      slot,
      context,
      contextTimbre,
      timbre,
      drone: droneOn,
      target,
      registerOctave: oct,
      noteDur,
      noteIoi: noteDur,
      gap: 'none',
      unasked: [],
      octave: !!kb?.octave,
      ...(kb ? { keyRun: newKey && !sameKey ? 0 : run } : {}),
      choiceSet: ALL_TONES,
      degreePool: pool,
      biasPattern: plan?.pattern,
      biasLevel: plan?.level,
      patterns: singlePatterns({ mode: ref.mode, target, registerOctave: oct, timbre, contextKind: context?.kind, contextPlayed: !!context }),
    };
  }

  // ---- dictation ----
  const sameKey = pairSecond; // the contrast melody is heard in the key of the first
  const ref = newKey && !sameKey ? (kbRef ?? newReference(modes, s.detune)) : a.prevRef!;
  const mode = ref.mode;
  const m = modeTag(mode);
  const pool = poolFor(mode);
  const context = newKey && !(kb && sameKey) ? makeContext(mode, s.contextKinds) : (a.cutContext ?? null);
  const length = s.dictation.length;
  const opts = { mode, length, pool, maxLeap: s.dictation.maxLeap, chromaticShare: s.dictation.chromaticShare, leapBias: s.dictation.leapBias };
  let timbre = pick(timbres);
  let melody: Melody | null = null;
  let biasPattern: string | undefined;
  let biasLevel: Difficulty | undefined;
  if (biased) {
    const cands = Array.from({ length: 40 }, () => generateMelody(opts, 120));
    const pcs = (x: Melody) => x.semis.map(pc);
    if (pairSecond) {
      // the same line with one note moved to a neighbour, best of all to the degree that
      // note gets mistaken for: only that note tells the two melodies apart
      const before = prevQ!.target.map(pc);
      let best: { m: Melody; score: number; i: number } | null = null;
      for (const c of cands) {
        const now = pcs(c);
        if (now.length !== before.length) continue;
        const diffs = now.map((p, i) => (p === before[i] ? -1 : i)).filter((i) => i >= 0);
        if (!diffs.length || diffs.length > Math.max(1, Math.floor(length / 3))) continue;
        if (!diffs.every((i) => circ(now[i], before[i]) <= 2)) continue;
        const i = diffs[0];
        const lure = model.confusions(mode, before[i]).find((c) => pool.includes(c.answer))?.answer;
        const score = -diffs.length + (diffs.length === 1 && lure === now[i] ? 3 : 0) + Math.random() * 0.5;
        if (!best || score > best.score) best = { m: c, score, i };
      }
      if (best) {
        melody = best.m;
        biasPattern = `pair:${m}:${before[best.i]}>${pc(best.m.semis[best.i])}`;
        timbre = prevQ!.timbre;
      }
    }
    if (!melody) {
      const keysOf = (x: Melody) => dictationPatterns(x.semis, mode);
      const focusKeys = [...new Set(cands.flatMap(keysOf))].filter((k) => !k.startsWith('pos:'));
      const retry = a.retries?.due(a.index, (md, p) => md === mode && focusKeys.includes(`deg:${m}:${p}`)) ?? null;
      // Thompson over what was actually tried; an untried move gets a modest fixed draw, so
      // the weak-spot half goes to known weaknesses (the random half does the exploring)
      const draws = new Map<string, number>();
      const draw = (k: string) => {
        if (!draws.has(k)) draws.set(k, model.evidence(k) > 0.5 ? model.sample(k) : 0.2);
        return draws.get(k)!;
      };
      const focus = retry ? `deg:${m}:${retry.pc}` : focusKeys.reduce((b, k) => (draw(k) > draw(b) ? k : b), focusKeys[0]);
      const level: Difficulty = retry ? 'mid' : model.difficulty(focus);
      const withFocus = cands.filter((c) => keysOf(c).includes(focus));
      const rest = (c: Melody) => {
        const ks = keysOf(c).filter((k) => k !== focus);
        return ks.length ? ks.reduce((x, k) => x + model.errorRate(k), 0) / ks.length : 0;
      };
      // a weak move is first asked among notes that work, later among other weak ones
      const from = withFocus.length ? withFocus : cands;
      melody = level === 'mid' ? pick(from) : from.reduce((b, c) => ((level === 'easy' ? rest(c) < rest(b) : rest(c) > rest(b)) ? c : b), from[0]);
      biasPattern = retry ? `retry:${m}:${retry.pc}` : focus;
      biasLevel = level;
    }
  }
  melody ??= generateMelody(opts);
  const octave = kb ? kb.octave : !!s.dictation.octave && length > 1;
  if (octave && length > 1) melody = { ...melody, semis: freeContour(melody.semis) };
  if (kb) {
    melody = { ...melody, semis: fitToKeyboard(melody.semis, ref.tonicPc, pairSecond ? prevQ!.target[0] : undefined) };
    if (!newKey || sameKey) timbre = prevQ!.timbre;
    contextTimbre = timbre;
  }
  timbre = seated(timbre, melody.semis.map((x) => freqOf(ref.tonicHz, x)));
  const noteDur = uniform(0.45, 0.7);
  const gap = length > 1 ? s.dictation.gap : 'none';
  const lastOnly = length > 1 && (s.dictation.answer === 'last' || (s.dictation.answer === 'mix' && Math.random() < 0.5));
  return {
    ...ref,
    exercise: 'dictation',
    slot,
    context,
    contextTimbre,
    timbre,
    drone: droneOn,
    droneLevel,
    target: melody.semis,
    registerOctave: Math.floor(melody.semis[0] / 12),
    noteDur,
    noteIoi: gap === 'pause' ? noteDur + PAUSE_SECONDS : noteDur * GAP_IOI[gap],
    gap,
    unasked: lastOnly ? melody.semis.map((_, i) => i).slice(0, -1) : [],
    octave,
    ...(kb ? { keyRun: newKey && !sameKey ? 0 : run } : {}),
    choiceSet: ALL_TONES,
    degreePool: pool,
    biasPattern,
    biasLevel,
    patterns: dictationPatterns(melody.semis, mode),
    melodyKeyRank: melody.keyRank,
    melodyAttempts: melody.attempts,
  };
}

/**
 * The same degrees with every move sent up or down by a coin flip, so the degree names say
 * nothing about direction (sol to re may rise a fifth or fall a fourth). A repeated degree
 * stays put. All notes stay within an octave of the first, and the line is then moved by
 * whole octaves into a comfortable register.
 */
export function freeContour(semis: number[]): number[] {
  const out = [semis[0]];
  for (let i = 1; i < semis.length; i++) {
    const prev = out[i - 1];
    const up = (((pc(semis[i]) - pc(prev)) % 12) + 12) % 12;
    if (up === 0) {
      out.push(prev);
      continue;
    }
    const [a, b] = Math.random() < 0.5 ? [prev + up, prev + up - 12] : [prev + up - 12, prev + up];
    out.push(Math.abs(a - out[0]) <= 12 ? a : b);
  }
  const shift = -12 * Math.floor((Math.min(...out) + 5) / 12);
  return out.map((x) => x + shift);
}

export const firstPc = (q: Question) => pc(q.target[0]);

/** Target timing across the playbacks of one question (epoch ms). */
export interface Presentation {
  tPlays: number[]; // target onset of every playback whose target was reached
  tAudioStart: number; // first presentation: latencies are measured from here
  tAudioEnd: number;
}

export const noPresentation = (): Presentation => ({ tPlays: [], tAudioStart: 0, tAudioEnd: 0 });

/**
 * Log a new playback whose target sounds from `start` to `end`, scheduled at `now`.
 * A previous playback cut off before its target began never presented it, so its onset
 * is dropped. Only the first presentation sets tAudioStart/tAudioEnd; replays are only logged.
 */
export function notePlayback(p: Presentation, now: number, start: number, end: number): Presentation {
  const tPlays = p.tPlays.filter((t) => t <= now);
  const first = tPlays.length === 0;
  tPlays.push(start);
  return first ? { tPlays, tAudioStart: start, tAudioEnd: end } : { ...p, tPlays };
}
