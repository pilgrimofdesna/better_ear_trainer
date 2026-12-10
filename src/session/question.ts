// Builds one question across all 5 exercises (`single`, `dictation`, `poly2`, `pad`, `guidetone`):
// continuous reference pitch, random register/timbre/context, context-decay blocks, mode blocks,
// 3-stage chromatic operator grammar / parity pairs, Sperling post-cue partial report, and
// adaptive IOI staircase integration.

import { type Mode, pc, pick, presetDegrees, uniform, midiToHz, rand } from '../music/theory';
import { makeContext, type ContextKind, type ContextPhrase } from '../music/context';
import { generateMelody, type Melody } from '../music/melody';
import {
  evaluateSequenceMelody,
  generateGrammarMelody,
  pickParityPair,
  resolveParityPartner,
} from '../music/grammar';
import { generatePoly2 } from '../music/poly2';
import { generatePadQuestion } from '../music/pad';
import { generateGuideToneQuestion } from '../music/guidetone';
import { chooseSperlingReport } from '../adaptive/staircase';
import {
  type Difficulty,
  type RetryQueue,
  type Slot,
  type WeaknessModel,
  dictationPatterns,
  modeTag,
  poly2Patterns,
  singlePatterns,
  tagMode,
} from '../adaptive/model';
import type { TimbreId } from '../audio/timbres';
import type {
  Exercise,
  GuideToneTrialPayload,
  PadTrialPayload,
  Poly2TrialPayload,
  ReportMode,
} from '../data/db';
import type { Settings } from '../settings';

export interface Reference {
  mode: Mode;
  tonicPc: number;
  detuneCents: number;
  tonicHz: number;
}

export interface Question extends Reference {
  exercise: Exercise;
  slot: Slot;
  context: ContextPhrase | null;
  contextBlockPos: number; // 0 = context played, 1..N-1 = unanchored trials in same key block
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
  askedOrder: number[]; // target indices in the exact order asked from the user
  reportMode: ReportMode; // 'full' | 'last' | 'single_index' | 'reverse'
  echoicLockMs: number;
  adaptiveIoi: boolean;
  pairOrthogonal: boolean;
  grammarStage: 0 | 1 | 2 | 3;
  clearKeyTarget?: boolean;
  octave: boolean; // the answer must name the octave too
  choiceSet: number[];
  degreePool: number[];
  biasPattern?: string;
  biasLevel?: Difficulty;
  patterns: string[];
  melodyKeyRank?: number;
  bayesianKeyRank?: number;
  logLikelihoodMargin?: number;
  melodyAttempts?: number;
  // ---- multi-stream & harmonic exercise payloads ----
  poly2?: Poly2TrialPayload;
  poly2BeatDur?: number;
  pad?: PadTrialPayload;
  padFunctionChoices?: string[];
  guidetone?: GuideToneTrialPayload;
  guideChordDur?: number;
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
  exercise: Exercise;
  s: Settings;
  slot: Slot;
  model: WeaknessModel;
  index: number; // question index in the session
  prevRef: Reference | null;
  prevTargetPc: number | null;
  /** The previous question of the session (for the contrast pair). */
  prev?: Question | null;
  retries?: RetryQueue;
  /** Optional live adaptive IOI (ms) supplied by Trainer's 3-Up 1-Down staircase. */
  staircaseIoiMs?: number;
}

const circ = (a: number, b: number) => Math.abs((((a - b) % 12) + 18) % 12 - 6); // pitch-class distance

/** Choose an orthogonal register octave (at least ±1 octave away from `prevOct`). */
function orthogonalOctave(octaves: number[], prevOct: number): number {
  const diff = octaves.filter((o) => Math.abs(o - prevOct) >= 1);
  if (diff.length) return pick(diff);
  return prevOct >= 0 ? prevOct - 1 : prevOct + 1;
}

/** Choose an orthogonal timbre different from `prevTimbre`. */
function orthogonalTimbre(timbres: TimbreId[], prevTimbre: TimbreId): TimbreId {
  const diff = timbres.filter((t) => t !== prevTimbre);
  if (diff.length) return pick(diff);
  const fallbacks: TimbreId[] = ['epiano', 'flute', 'glass', 'harp'];
  return pick(fallbacks.filter((t) => t !== prevTimbre));
}

/** Determine active modes for this trial index respecting `modeBlockSize` (e.g. 6-trial mode blocks). */
function allowedModesAt(modes: Mode[], index: number, modeBlockSize: number, prevRef: Reference | null): Mode[] {
  const list: Mode[] = modes.length ? modes : ['major'];
  if (list.length <= 1 || modeBlockSize <= 1) return list;
  // Within an active mode block (index % modeBlockSize !== 0), lock to previous question's mode;
  // at block boundaries (index > 0 && index % modeBlockSize === 0), rotate cleanly across enabled modes.
  if (prevRef && index % modeBlockSize !== 0) return [prevRef.mode];
  if (prevRef && index > 0 && index % modeBlockSize === 0) {
    const nextIdx = (list.indexOf(prevRef.mode) + 1) % list.length;
    return [list[nextIdx]];
  }
  return [pick(list)];
}

export function buildQuestion(a: BuildArgs): Question {
  const { s, slot, model } = a;
  const prevQ = a.prev ?? null;
  const timbres: TimbreId[] = s.timbres.length ? s.timbres : ['glass'];
  const contextTimbre = pick(timbres);
  const biased = slot.selection === 'biased';
  const pairSecond =
    biased &&
    slot.pairPos === 1 &&
    !!prevQ &&
    !!a.prevRef &&
    prevQ.slot.selection === 'biased' &&
    prevQ.exercise === a.exercise;

  // ---- Module 3: poly2 ----
  if (a.exercise === 'poly2') {
    const blockEvery = s.dictation.grammar.contextDecayBlock ? Math.max(1, s.dictation.grammar.contextBlockSize) : Math.max(1, s.contextEvery);
    const contextBlockPos = a.prevRef ? a.index % blockEvery : 0;
    const newKey = !a.prevRef || contextBlockPos === 0;
    const modes = allowedModesAt(s.poly2.modes, a.index, Math.max(s.modeBlockSize, blockEvery > 1 ? blockEvery : 1), a.prevRef);
    const ref = newKey && !pairSecond ? newReference(modes, s.detune) : a.prevRef!;
    const context = newKey ? makeContext(ref.mode, s.dictation.grammar.contextDecayBlock ? ['cadence'] : s.contextKinds) : null;

    let focusPc: number | null = null;
    let biasPattern: string | undefined;
    if (biased) {
      const m = modeTag(ref.mode);
      const retry = a.retries?.due(a.index, (md) => md === ref.mode) ?? null;
      if (retry) {
        focusPc = retry.pc;
        biasPattern = `retry:${m}:${retry.pc}`;
      } else if (s.useEmaSampler && model.ema.totalOffDiagonalMass(ref.mode) > 0.1) {
        const pair = model.ema.samplePair(ref.mode, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        if (pair) {
          focusPc = pairSecond ? pair[1] : pair[0];
          biasPattern = `ema:${m}:${pair[0]}>${pair[1]}`;
        }
      } else {
        const key = model.pick([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((p) => `deg:${m}:${p}`));
        focusPc = +key.split(':')[2];
        biasPattern = key;
      }
    }

    const gen = generatePoly2({ mode: ref.mode, stage: s.poly2.stage, length: s.poly2.length, focusPc });
    const choiceSet = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const askedOrder = gen.target.map((_, i) => i);
    return {
      ...ref,
      exercise: 'poly2',
      slot,
      context,
      contextBlockPos: newKey ? 0 : contextBlockPos,
      contextTimbre,
      timbre: gen.payload.lowerTimbre as TimbreId,
      drone: false,
      target: gen.target,
      registerOctave: 0,
      noteDur: gen.beatDur,
      noteIoi: gen.beatDur,
      gap: 'none',
      unasked: [],
      askedOrder,
      reportMode: 'full',
      echoicLockMs: s.poly2.echoicLockMs ?? 0,
      adaptiveIoi: false,
      pairOrthogonal: false,
      grammarStage: 0,
      octave: false,
      choiceSet,
      degreePool: choiceSet,
      biasPattern,
      patterns: poly2Patterns(gen.payload.lowerVoice, gen.payload.upperVoice, ref.mode),
      poly2: gen.payload,
      poly2BeatDur: gen.beatDur,
    };
  }

  // ---- Module 4: pad ----
  if (a.exercise === 'pad') {
    const blockEvery = s.dictation.grammar.contextDecayBlock ? Math.max(1, s.dictation.grammar.contextBlockSize) : Math.max(1, s.contextEvery);
    const contextBlockPos = a.prevRef ? a.index % blockEvery : 0;
    const newKey = !a.prevRef || contextBlockPos === 0;
    const modes = allowedModesAt(s.pad.modes, a.index, Math.max(s.modeBlockSize, blockEvery > 1 ? blockEvery : 1), a.prevRef);
    const ref = newKey && !pairSecond ? newReference(modes, s.detune) : a.prevRef!;
    const context = newKey ? makeContext(ref.mode, ['cadence']) : null;

    let focusTag: string | null = null;
    let focusBassPc: number | null = null;
    let biasPattern: string | undefined;
    if (biased) {
      const m = modeTag(ref.mode);
      const retry = a.retries?.due(a.index, (md) => md === ref.mode) ?? null;
      if (retry) {
        focusBassPc = retry.pc;
        biasPattern = `retry:${m}:${retry.pc}`;
      } else {
        const fnChoices = generatePadQuestion({ mode: ref.mode, tier: s.pad.tier, includeSecondary: s.pad.includeSecondary }).functionChoices;
        const fnKey = model.pick(fnChoices.map((tag) => `fn:${m}:${tag}`));
        focusTag = fnKey.split(':').slice(2).join(':');
        biasPattern = fnKey;
      }
    }

    const { payload, functionChoices } = generatePadQuestion({
      mode: ref.mode,
      tier: s.pad.tier,
      includeSecondary: s.pad.includeSecondary,
      focusTag,
      focusBassPc,
    });
    const choiceSet = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    // Tier 1 asks only bass (target[0]) + function tag; Tier 2 asks all 4 chord tones bottom-to-top
    const unasked = s.pad.tier === 1 ? [1, 2, 3] : [];
    const askedOrder = s.pad.tier === 1 ? [0] : [0, 1, 2, 3];
    const m = modeTag(ref.mode);
    return {
      ...ref,
      exercise: 'pad',
      slot,
      context,
      contextBlockPos: newKey ? 0 : contextBlockPos,
      contextTimbre,
      timbre: 'pad',
      drone: false,
      target: [...payload.voicingSemis],
      registerOctave: Math.floor(payload.voicingSemis[0] / 12),
      noteDur: 1.8,
      noteIoi: 1.8,
      gap: 'none',
      unasked,
      askedOrder,
      reportMode: 'full',
      echoicLockMs: s.pad.echoicLockMs ?? 0,
      adaptiveIoi: false,
      pairOrthogonal: false,
      grammarStage: 0,
      octave: false,
      choiceSet,
      degreePool: choiceSet,
      biasPattern,
      patterns: [`fn:${m}:${payload.chordFunctionTag}`, `bass:${m}:${payload.responsePhases.bassDegree}`],
      pad: payload,
      padFunctionChoices: functionChoices,
    };
  }

  // ---- Module 5: guidetone ----
  if (a.exercise === 'guidetone') {
    const blockEvery = s.dictation.grammar.contextDecayBlock ? Math.max(1, s.dictation.grammar.contextBlockSize) : Math.max(1, s.contextEvery);
    const contextBlockPos = a.prevRef ? a.index % blockEvery : 0;
    const newKey = !a.prevRef || contextBlockPos === 0;
    const modes = allowedModesAt(s.guidetone.modes, a.index, Math.max(s.modeBlockSize, blockEvery > 1 ? blockEvery : 1), a.prevRef);
    const ref = newKey && !pairSecond ? newReference(modes, s.detune) : a.prevRef!;
    const context = newKey ? makeContext(ref.mode, ['cadence']) : null;

    let focusPc: number | null = null;
    let biasPattern: string | undefined;
    if (biased) {
      const m = modeTag(ref.mode);
      const key = model.pick([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((p) => `deg:${m}:${p}`));
      focusPc = +key.split(':')[2];
      biasPattern = key;
    }

    const { payload, chordDur } = generateGuideToneQuestion({
      mode: ref.mode,
      length: s.guidetone.length,
      focusPc,
    });
    const choiceSet = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const askedOrder = payload.guideSemis.map((_, i) => i);
    return {
      ...ref,
      exercise: 'guidetone',
      slot,
      context,
      contextBlockPos: newKey ? 0 : contextBlockPos,
      contextTimbre,
      timbre: 'pad',
      drone: false,
      target: [...payload.guideSemis],
      registerOctave: Math.floor(payload.guideSemis[0] / 12),
      noteDur: chordDur,
      noteIoi: chordDur,
      gap: 'none',
      unasked: [],
      askedOrder,
      reportMode: 'full',
      echoicLockMs: s.guidetone.echoicLockMs ?? 0,
      adaptiveIoi: false,
      pairOrthogonal: false,
      grammarStage: 0,
      octave: false,
      choiceSet,
      degreePool: choiceSet,
      biasPattern,
      patterns: dictationPatterns(payload.guideSemis, ref.mode),
      guidetone: payload,
      guideChordDur: chordDur,
    };
  }

  // ---- single & dictation ----
  const ex = a.exercise === 'single' ? s.single : s.dictation;
  const decayBlockOn = a.exercise === 'dictation' && !!s.dictation.grammar?.contextDecayBlock;
  const effectiveContextEvery = decayBlockOn
    ? Math.max(2, s.dictation.grammar.contextBlockSize || 6)
    : Math.max(1, s.contextEvery);
  const contextBlockPos = a.prevRef ? a.index % effectiveContextEvery : 0;
  const newKey = !a.prevRef || contextBlockPos === 0;
  const rawModes: Mode[] = ex.modes.length ? ex.modes : ['major'];
  const effectiveModeBlock = Math.max(s.modeBlockSize ?? 1, decayBlockOn ? effectiveContextEvery : 1);
  const modes = allowedModesAt(rawModes, a.index, effectiveModeBlock, a.prevRef);

  // Context-Decay Block Trial 1..N-1 suppresses both context and drone to train internal tonic retention.
  const suppressDroneInDecayBlock = decayBlockOn && !newKey;
  const wantDrone = !suppressDroneInDecayBlock && (ex.drone || (ex.droneMix && Math.random() < DRONE_MIX_SHARE));
  const droneLevel =
    a.exercise === 'dictation' && wantDrone ? droneLevelAt(s.dictation.droneLevel, s.dictation.droneFade, a.index) : 0;
  const droneOn = a.exercise === 'single' ? wantDrone : droneLevel > 0;

  // v0.11 patch (5.1.3): in `single`, omit degree 0 over a tonic drone; in `dictation`, keep degree 0
  // when `allowDoWithDrone` is true (default) so 7->1, b2->1, 2->1 cadential resolutions aren't censored.
  const omitDoForDrone =
    droneOn && (a.exercise === 'single' || !(s.dictation.allowDoWithDrone ?? true));
  const poolFor = (mode: Mode) => {
    const degrees = presetDegrees(ex.preset, mode, ex.custom);
    const withoutDo = degrees.filter((p) => p !== 0);
    return omitDoForDrone && withoutDo.length ? withoutDo : degrees;
  };

  const modesNow: Mode[] = newKey ? modes : [a.prevRef!.mode];

  if (a.exercise === 'single') {
    const octaves = s.single.octaves.length ? s.single.octaves : [0];
    const orth = !!s.single.pairOrthogonal;
    let plan: {
      mode: Mode;
      pc: number;
      oct?: number;
      timbre?: TimbreId;
      ctx?: ContextKind;
      pattern: string;
      level?: Difficulty;
      sameKey?: boolean;
    } | null = null;

    if (pairSecond) {
      const first = pc(prevQ!.target[0]);
      const poolPrev = poolFor(prevQ!.mode);
      const partner = s.useEmaSampler
        ? (model.ema.samplePartner(prevQ!.mode, first, poolPrev) ?? model.confuser(prevQ!.mode, first, poolPrev))
        : model.confuser(prevQ!.mode, first, poolPrev);
      if (partner !== null) {
        plan = {
          mode: prevQ!.mode,
          pc: partner,
          oct: orth ? orthogonalOctave(octaves, prevQ!.registerOctave) : prevQ!.registerOctave,
          timbre: orth ? orthogonalTimbre(timbres, prevQ!.timbre) : prevQ!.timbre,
          pattern: `pair:${modeTag(prevQ!.mode)}:${first}>${partner}`,
          sameKey: true,
        };
      }
    }

    if (biased && !plan) {
      const ok = (mode: Mode, p: number) => modesNow.includes(mode) && poolFor(mode).includes(p) && p !== a.prevTargetPc;
      const retry = a.retries?.due(a.index, ok) ?? null;
      if (retry) {
        plan = {
          mode: retry.mode,
          pc: retry.pc,
          oct: retry.register !== undefined && octaves.includes(retry.register) ? retry.register : undefined,
          timbre: timbres.includes(retry.timbre as TimbreId) ? (retry.timbre as TimbreId) : undefined,
          pattern: `retry:${modeTag(retry.mode)}:${retry.pc}`,
        };
      } else if (s.useEmaSampler) {
        const chosenMode = pick(modesNow);
        const poolM = poolFor(chosenMode);
        const pair = model.ema.samplePair(chosenMode, poolM, a.prevTargetPc);
        if (pair && model.ema.totalOffDiagonalMass(chosenMode, poolM) > 0.05) {
          const m = modeTag(chosenMode);
          const p = pair[0];
          const key = `deg:${m}:${p}`;
          const level = model.difficulty(key);
          const cond = (keys: string[], prior?: (k: string) => number) =>
            model.pickCondition(keys, level, prior).split('@')[1];
          plan = {
            mode: chosenMode,
            pc: p,
            oct: +cond(octaves.map((o) => `reg:${m}:${p}@${o}`)),
            timbre: cond(timbres.map((t) => `tim:${m}:${p}@${t}`)) as TimbreId,
            ctx: s.contextKinds.length
              ? (cond(
                  s.contextKinds.map((k) => `ctx:${m}:${p}@${k}`),
                  (k) => CONTEXT_PRIOR[k.split('@')[1] as ContextKind] ?? 0,
                ) as ContextKind)
              : undefined,
            pattern: `ema:${m}:${pair[0]}>${pair[1]}`,
            level,
          };
        }
      }
      if (!plan) {
        // Never the degree just asked, so two questions in a row can't be the same note.
        let cands = modesNow.flatMap((mode) =>
          poolFor(mode)
            .filter((p) => p !== a.prevTargetPc)
            .map((p) => `deg:${modeTag(mode)}:${p}`),
        );
        if (!cands.length) cands = modesNow.flatMap((mode) => poolFor(mode).map((p) => `deg:${modeTag(mode)}:${p}`));
        const key = model.pick(cands);
        const [, m, body] = key.split(':');
        const p = +body;
        const level = model.difficulty(key);
        const cond = (keys: string[], prior?: (k: string) => number) => model.pickCondition(keys, level, prior).split('@')[1];
        plan = {
          mode: tagMode(m),
          pc: p,
          oct: +cond(octaves.map((o) => `reg:${m}:${p}@${o}`)),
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
    const ref = newKey && !sameKey ? newReference([plan?.mode ?? pick(modes)], s.detune) : a.prevRef!;
    const context = newKey ? makeContext(ref.mode, s.contextKinds, plan?.ctx) : null;
    const pool = poolFor(ref.mode);
    const targetPc = plan?.pc ?? pick(pool);
    const oct = plan?.oct ?? pick(octaves);
    const timbre = plan?.timbre ?? pick(timbres);
    const noteDur = uniform(0.9, 1.3);
    const target = [targetPc + 12 * oct];
    return {
      ...ref,
      exercise: 'single',
      slot,
      context,
      contextBlockPos: newKey ? 0 : contextBlockPos,
      contextTimbre,
      timbre,
      drone: droneOn,
      target,
      registerOctave: oct,
      noteDur,
      noteIoi: noteDur,
      gap: 'none',
      unasked: [],
      askedOrder: [0],
      reportMode: 'full',
      echoicLockMs: 0,
      adaptiveIoi: false,
      pairOrthogonal: orth,
      grammarStage: 0,
      octave: false,
      choiceSet: pool,
      degreePool: pool,
      biasPattern: plan?.pattern,
      biasLevel: plan?.level,
      patterns: singlePatterns({
        mode: ref.mode,
        target,
        registerOctave: oct,
        timbre,
        contextKind: context?.kind,
        contextPlayed: !!context,
      }),
    };
  }

  // ---- dictation ----
  const sameKey = pairSecond; // the contrast melody is heard in the key of the first
  const ref = newKey && !sameKey ? newReference(modes, s.detune) : a.prevRef!;
  const mode = ref.mode;
  const m = modeTag(mode);
  const pool = poolFor(mode);
  const context = newKey ? makeContext(mode, decayBlockOn ? ['cadence'] : s.contextKinds) : null;
  const length = s.dictation.length;
  const maxLeap = s.dictation.maxLeap;
  const grammarCfg = s.dictation.grammar;
  const hasChromaticInPool = pool.some((p) => !SCALES_SET[mode].has(p));
  const useGrammar = !!grammarCfg?.enabled && hasChromaticInPool;
  const grammarStage: 0 | 1 | 2 | 3 = useGrammar ? grammarCfg.stage : 0;
  const clearKeyShare = s.dictation.clearKeyShare ?? 0;
  const requireClearKey = !useGrammar && clearKeyShare > 0 && Math.random() < clearKeyShare;

  const opts = {
    mode,
    length,
    pool,
    maxLeap,
    chromaticShare: s.dictation.chromaticShare,
    leapBias: s.dictation.leapBias,
    requireClearKey,
  };

  const orth = !!s.dictation.pairOrthogonal;
  let timbre = pick(timbres);
  let melody: Melody | null = null;
  let biasPattern: string | undefined;
  let biasLevel: Difficulty | undefined;

  const makeCand = (focusPc?: number | null) =>
    useGrammar
      ? generateGrammarMelody({
          mode,
          stage: grammarCfg.stage,
          length,
          pool,
          maxLeap,
          maxKeyRank: grammarCfg.maxKeyRank,
          minLogLikelihoodMargin: grammarCfg.minLogLikelihoodMargin,
          focusPc,
        })
      : generateMelody(opts, 120);

  if (biased) {
    const dueRetry = a.retries?.due(a.index, (md, p) => md === mode && pool.includes(p)) ?? null;
    const weakDegKey = model.pick(pool.map((p) => `deg:${m}:${p}`));
    const targetFocusPc = dueRetry ? dueRetry.pc : +weakDegKey.split(':')[2];

    // Module 2 Dual-Stream Parity minimal contrast pairs when grammar or EMA sampler is active
    const useParity = (useGrammar || !!s.useEmaSampler) && hasChromaticInPool && length >= 3;
    if (useParity) {
      const confusedPair =
        model.ema.totalOffDiagonalMass(mode, pool) > 0.05
          ? model.ema.samplePair(mode, pool)
          : (() => {
              const partner = model.confuser(mode, targetFocusPc, pool);
              return partner !== null ? ([targetFocusPc, partner] as [number, number]) : null;
            })();
      if (pairSecond && prevQ?.biasPattern?.startsWith('parity:')) {
        const resolved = resolveParityPartner(mode, prevQ.biasPattern, prevQ.target, pool);
        if (resolved) {
          melody = evaluateSequenceMelody(resolved.second, mode);
          biasPattern = resolved.tag;
          timbre = orth ? orthogonalTimbre(timbres, prevQ.timbre) : prevQ.timbre;
        }
      } else if (!pairSecond && !dueRetry && Math.random() < 0.5) {
        const pair = pickParityPair(mode, length, pool, confusedPair);
        if (pair) {
          melody = evaluateSequenceMelody(pair.first, mode);
          biasPattern = pair.tag;
        }
      }
    }

    if (!melody) {
      const cands = Array.from({ length: 32 }, (_, idx) => makeCand(idx < 16 ? targetFocusPc : null));
      const pcs = (x: Melody) => x.semis.map(pc);
      if (pairSecond) {
        const before = prevQ!.target.map(pc);
        let best: { m: Melody; score: number; i: number } | null = null;
        for (const c of cands) {
          const now = pcs(c);
          if (now.length !== before.length) continue;
          const diffs = now.map((p, i) => (p === before[i] ? -1 : i)).filter((i) => i >= 0);
          if (!diffs.length || diffs.length > Math.max(1, Math.floor(now.length / 3))) continue;
          if (!diffs.every((i) => circ(now[i], before[i]) <= 2)) continue;
          const i = diffs[0];
          const lure = s.useEmaSampler
            ? (model.ema.samplePartner(mode, before[i], pool) ?? model.confusions(mode, before[i])[0]?.answer)
            : model.confusions(mode, before[i])[0]?.answer;
          const score = -diffs.length + (diffs.length === 1 && lure === now[i] ? 3 : 0) + Math.random() * 0.5;
          if (!best || score > best.score) best = { m: c, score, i };
        }
        if (best) {
          melody = best.m;
          biasPattern = `pair:${m}:${before[best.i]}>${pc(best.m.semis[best.i])}`;
          timbre = orth ? orthogonalTimbre(timbres, prevQ!.timbre) : prevQ!.timbre;
        }
      }
      if (!melody) {
        const keysOf = (x: Melody) => dictationPatterns(x.semis, mode);
        const focusKeys = [...new Set(cands.flatMap(keysOf))].filter((k) => !k.startsWith('pos:') && !k.startsWith('sInt:'));
        const retry = a.retries?.due(a.index, (md, p) => md === mode && focusKeys.includes(`deg:${m}:${p}`)) ?? null;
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
        const from = withFocus.length ? withFocus : cands;
        melody =
          level === 'mid'
            ? pick(from)
            : from.reduce((b, c) => ((level === 'easy' ? rest(c) < rest(b) : rest(c) > rest(b)) ? c : b), from[0]);
        biasPattern = retry ? `retry:${m}:${retry.pc}` : focus;
        biasLevel = level;
      }
    }
  }

  melody ??= makeCand();
  const actualLen = melody.semis.length;
  const octave = !!s.dictation.octave && actualLen > 1;
  if (octave) {
    const limit = (s.dictation.octaveLimitLeap ?? true) ? maxLeap : 12;
    melody = { ...melody, semis: freeContour(melody.semis, limit) };
  }

  const useStaircase = !!grammarCfg?.adaptiveIoi;
  const staircaseSec = ((a.staircaseIoiMs ?? grammarCfg?.adaptiveIoiMs ?? 800) / 1000);
  const gap = actualLen > 1 ? s.dictation.gap : 'none';
  const noteDur = useStaircase ? staircaseSec * 0.88 : uniform(0.45, 0.7);
  const noteIoi = useStaircase
    ? gap === 'pause'
      ? staircaseSec + PAUSE_SECONDS
      : staircaseSec * GAP_IOI[gap]
    : gap === 'pause'
      ? noteDur + PAUSE_SECONDS
      : noteDur * GAP_IOI[gap];

  // Determine report mode: full, last-only, mix, or Sperling post-cue (single index / reverse)
  let unasked: number[] = [];
  let askedOrder: number[] = melody.semis.map((_, i) => i);
  let reportMode: ReportMode = 'full';
  if (actualLen > 1) {
    if (s.dictation.answer === 'sperling') {
      const plan = chooseSperlingReport(actualLen, grammarCfg?.partialReportProb ?? 0.2);
      reportMode = plan.reportMode;
      askedOrder = plan.askedOrder;
      unasked = plan.unasked;
    } else if (s.dictation.answer === 'last' || (s.dictation.answer === 'mix' && Math.random() < 0.5)) {
      reportMode = 'last';
      unasked = melody.semis.map((_, i) => i).slice(0, -1);
      askedOrder = [actualLen - 1];
    }
  }

  return {
    ...ref,
    exercise: 'dictation',
    slot,
    context,
    contextBlockPos: newKey ? 0 : contextBlockPos,
    contextTimbre,
    timbre,
    drone: droneOn,
    droneLevel,
    target: melody.semis,
    registerOctave: Math.floor(melody.semis[0] / 12),
    noteDur,
    noteIoi,
    gap,
    unasked,
    askedOrder,
    reportMode,
    echoicLockMs: grammarCfg?.echoicLockMs ?? 0,
    adaptiveIoi: useStaircase,
    pairOrthogonal: orth,
    grammarStage,
    clearKeyTarget: requireClearKey,
    octave,
    choiceSet: pool,
    degreePool: pool,
    biasPattern,
    biasLevel,
    patterns: dictationPatterns(melody.semis, mode),
    melodyKeyRank: melody.keyRank,
    bayesianKeyRank: melody.bayesianRank,
    logLikelihoodMargin: melody.logLikelihoodMargin,
    melodyAttempts: melody.attempts,
  };
}

const SCALES_SET: Record<Mode, Set<number>> = {
  major: new Set([0, 2, 4, 5, 7, 9, 11]),
  minor: new Set([0, 2, 3, 5, 7, 8, 10]),
};

/**
 * The same degrees with every move sent up or down by a coin flip when both directions obey
 * `maxLeap` (default 12 = legacy unrestricted octave flip; when `octaveLimitLeap` passes
 * `maxLeap` e.g. 7, 10–11 semitone leaps are prevented while 4ths/5ths/tritones still flip freely).
 * All notes stay near the opening register and are shifted into a comfortable range `>= -5`.
 */
export function freeContour(semis: number[], maxLeap = 12): number[] {
  const out = [semis[0]];
  for (let i = 1; i < semis.length; i++) {
    const prev = out[i - 1];
    const up = (((pc(semis[i]) - pc(prev)) % 12) + 12) % 12;
    if (up === 0) {
      out.push(prev);
      continue;
    }
    const hi = prev + up;
    const lo = prev + up - 12;
    const cands = (Math.random() < 0.5 ? [hi, lo] : [lo, hi]).filter(
      (c) => Math.abs(c - prev) <= maxLeap && Math.abs(c - out[0]) <= 12,
    );
    if (cands.length) {
      out.push(cands[0]);
    } else {
      const byLeap = (Math.random() < 0.5 ? [hi, lo] : [lo, hi]).filter((c) => Math.abs(c - prev) <= maxLeap);
      if (byLeap.length) out.push(byLeap[0]);
      else out.push(Math.abs(hi - prev) <= Math.abs(lo - prev) ? hi : lo);
    }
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
