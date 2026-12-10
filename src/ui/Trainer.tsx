import { useEffect, useRef, useState } from 'preact/hooks';
import { go } from './App';
import { DegreePad, type PadMark } from './DegreePad';
import { skyFlash } from './sky';
import { patch, settings } from '../settings';
import { audio, audioDiag, playEvents, setDrone, setKeepAlive, setVolume, stopAll, wallClock } from '../audio/engine';
import { buildQuestion, noPresentation, notePlayback, type Question } from '../session/question';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY, WeaknessModel, withHints } from '../adaptive/model';
import { IoiStaircase } from '../adaptive/staircase';
import { poly2Events } from '../music/poly2';
import { padArpeggioThenFusedEvents, padChordEvents, padCompareUserArpeggioEvents } from '../music/pad';
import { guideToneEvents } from '../music/guidetone';
import {
  addFollowup,
  addTrial,
  allTrials,
  db,
  endSession,
  startSession,
  voidTrial,
  type Exercise,
  type TrialRec,
} from '../data/db';
import { type Mode, SCALES, freqOf, labelFor, pc, resolutionPath } from '../music/theory';
import type { ContextPhrase, NoteEvent } from '../music/context';

// 'context': context/lead is playing before target; 'echoic_lock': post-audio consolidation window
type Phase = 'loading' | 'ready' | 'context' | 'listening' | 'echoic_lock' | 'answer' | 'feedback';

// same epoch clock as the session records; the performance clock stops while the phone sleeps
const wall = () => Date.now();

const EXERCISE_TITLES: Record<Exercise, string> = {
  single: '개별 음 맞추기',
  dictation: '멜로딕 딕테이션',
  poly2: '2성부 외성 대위',
  pad: '화성 패드 분해',
  guidetone: '내성 가이드톤 추적',
};

/** A melody line as the question plays it: spaced notes, and a soft tonic between them if asked. */
function lineEvents(q: Question, semis: number[], from = 0): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = semis.map((semi, i) => ({
    semi,
    t: from + i * q.noteIoi,
    dur: i === semis.length - 1 ? q.noteDur * 1.6 : q.noteDur * 0.92,
    vel: 0.72,
  }));
  if (q.gap === 'tonic') {
    for (let i = 0; i + 1 < semis.length; i++) {
      const tonic = 12 * Math.round((semis[i] + semis[i + 1]) / 24);
      events.push({
        semi: tonic,
        t: from + i * q.noteIoi + q.noteDur * 1.05,
        dur: q.noteDur * 0.5,
        vel: 0.6,
        sustain: true,
      });
    }
  }
  return { events, length: (semis.length - 1) * q.noteIoi + q.noteDur * 1.6 };
}

function questionEvents(q: Question): { events: NoteEvent[]; first: number; last: number } {
  if (q.exercise === 'single') {
    const lead = q.drone ? 0.7 : 0;
    const events: NoteEvent[] = [{ semi: q.target[0], t: lead, dur: q.noteDur, vel: 0.75 }];
    if (q.drone) {
      events.push({ semi: -12, t: 0, dur: lead + q.noteDur + 1.6, vel: 0.35, sustain: true });
      events.push({ semi: -5, t: 0, dur: lead + q.noteDur + 1.6, vel: 0.22, sustain: true });
    }
    return { events, first: lead, last: lead + q.noteDur };
  }
  if (q.exercise === 'poly2' && q.poly2) {
    const { events, length } = poly2Events(q.poly2, q.poly2BeatDur ?? q.noteDur, 'both');
    return { events, first: 0, last: length };
  }
  if (q.exercise === 'pad' && q.pad) {
    const { events, length } = padChordEvents(q.pad.voicingSemis, q.noteDur);
    return { events, first: 0, last: length };
  }
  if (q.exercise === 'guidetone' && q.guidetone) {
    const { events, length } = guideToneEvents(q.guidetone, q.guideChordDur ?? q.noteDur, false);
    return { events, first: 0, last: length };
  }
  const { events, length } = lineEvents(q, q.target);
  return { events, first: 0, last: length };
}

/** Whether keypad input is currently accepted for answering. */
function canAnswerNow(phase: Phase, q: Question | null): boolean {
  if (!q) return false;
  if (phase === 'answer') return true;
  if (phase === 'listening') {
    if ((q.echoicLockMs ?? 0) > 0) return false;
    // Sperling post-cue reveals which index/direction to report only after playback ends
    if (q.exercise === 'dictation' && settings.value.dictation.answer === 'sperling') return false;
    return true;
  }
  return false;
}

/** The degree `p` placed in the octave nearest to `near`. */
const nearest = (p: number, near: number) => near + ((((p - pc(near)) % 12) + 18) % 12) - 6;

export function Trainer({ exercise }: { exercise: Exercise }) {
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [q, setQ] = useState<Question | null>(null);
  const [input, setInput] = useState<number[]>([]);
  const [marks, setMarks] = useState<PadMark>({});
  const [result, setResult] = useState<boolean[] | null>(null);
  const [compared, setCompared] = useState(false);
  const [blocks, setBlocks] = useState<number[]>([]);
  const [octOk, setOctOk] = useState<boolean[] | null>(null);
  const [tally, setTally] = useState({ n: 0, ok: 0, streak: 0 });
  const [ioiMs, setIoiMs] = useState(settings.value.dictation.grammar.adaptiveIoiMs);

  // Module 4 (`pad`) 2-phase state
  const [padStage, setPadStageState] = useState<'phase1' | 'phase2'>('phase1');
  const [padBass, setPadBassState] = useState<number | null>(null);
  const [padFn, setPadFnState] = useState<string | null>(null);
  const [padResult, setPadResult] = useState<{ bassOk: boolean; fnOk: boolean } | null>(null);

  const r = useRef({
    sessionId: null as Promise<number> | null,
    model: new WeaknessModel([], 150, SELECTION_RECENCY),
    schedule: new BlockSchedule(),
    retries: new RetryQueue(),
    staircase: new IoiStaircase(settings.value.dictation.grammar.adaptiveIoiMs),
    index: 0,
    prevQ: null as Question | null,
    prevQBeforeAsk: null as Question | null,
    prevTargetPc: null as number | null,
    lastContext: null as ContextPhrase | null,
    contextPlayed: false,
    asking: false,
    tPresented: 0,
    pres: noPresentation(),
    tInputs: [] as number[],
    tFirstAction: undefined as number | undefined,
    replays: 0,
    contextReplays: 0,
    aided: 0,
    answer: [] as number[],
    probes: 0,
    postReplays: 0,
    postContextReplays: 0,
    lastSubmit: null as number | null,
    answered: null as { trialId: Promise<number>; sessionId: number } | null,
    history: [] as TrialRec[],
    last: null as {
      trialId: Promise<number>;
      sessionId: number;
      rec: TrialRec;
      voided: boolean;
      prevIndex: number;
      prevQ: Question | null;
      prevTargetPc: number | null;
      prevStaircase: { stepIdx: number; streak: number };
      prevRetries: ReturnType<RetryQueue['snapshot']>;
    } | null,
    timers: [] as number[],
    advance: 0,
    glitch: false,
    glitchInfo: null as unknown,
    droneOn: null as { hz: number; level: number } | null,
    phase: 'loading' as Phase,
    input: [] as number[],
    blocks: [] as number[],
    answerSemis: [] as (number | null)[],
    padStage: 'phase1' as 'phase1' | 'phase2',
    padBass: null as number | null,
    padFn: null as string | null,
    tPhase1Submit: undefined as number | undefined,
  });

  const setPhase = (p: Phase) => {
    r.current.phase = p;
    setPhaseState(p);
  };
  const setInputs = (xs: number[], bs: number[] = []) => {
    r.current.input = xs;
    r.current.blocks = bs;
    setInput(xs);
    setBlocks(bs);
  };
  const setPadStage = (s: 'phase1' | 'phase2') => {
    r.current.padStage = s;
    setPadStageState(s);
  };
  const setPadBass = (b: number | null) => {
    r.current.padBass = b;
    setPadBassState(b);
  };
  const setPadFn = (f: string | null) => {
    r.current.padFn = f;
    setPadFnState(f);
  };

  const later = (ms: number, fn: () => void) => r.current.timers.push(window.setTimeout(fn, ms));
  const clearTimers = () => {
    r.current.timers.forEach(clearTimeout);
    r.current.timers = [];
  };
  const cancelAdvance = () => {
    clearTimeout(r.current.advance);
    r.current.advance = 0;
  };
  const advanceLater = (ms: number) => {
    cancelAdvance();
    r.current.advance = window.setTimeout(next, ms);
  };

  function writeFollowup(final: boolean) {
    const st = r.current;
    const a = st.answered;
    if (!a) return;
    if (final) st.answered = null;
    if (!st.probes && !st.postReplays && !st.postContextReplays) return;
    const f = {
      sessionId: a.sessionId,
      probes: st.probes,
      postReplays: st.postReplays,
      postContextReplays: st.postContextReplays,
      tLeave: wall(),
    };
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    a.trialId.then((trialId) => addFollowup({ trialId, ...f })).catch((e) => console.error('followup not saved', e));
  }

  const closeSession = () => void r.current.sessionId?.then((id) => endSession(id)).catch(() => {});

  useEffect(() => {
    setVolume(settings.value.volume);
    if (settings.value.keepAlive) setKeepAlive(true);
    r.current.sessionId = startSession(exercise, settings.value).catch(() => -1);
    void r.current.sessionId
      .then(async (id) => {
        if (id > 0) await db.sessions.update(id, { audio: audioDiag() });
      })
      .catch(() => {});
    Promise.all([allTrials(), db.sessions.toArray().catch(() => [])])
      .then(([ts, ss]) => {
        r.current.history = withHints(ts, ss).filter((t) => t.exercise === exercise);
        r.current.model = new WeaknessModel(r.current.history, 150, SELECTION_RECENCY);
      })
      .catch(() => {})
      .finally(() => setPhase('ready'));

    const onHide = () => {
      writeFollowup(false);
      closeSession();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setDrone(null);
        setKeepAlive(false);
        onHide();
      } else {
        if (r.current.droneOn) setDrone(r.current.droneOn.hz, r.current.droneOn.level);
        if (settings.value.keepAlive) setKeepAlive(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onHide);
      clearTimers();
      cancelAdvance();
      stopAll();
      setDrone(null);
      setKeepAlive(false);
      writeFollowup(true);
      closeSession();
    };
  }, []);

  function play(question: Question, withContext: boolean) {
    const st = r.current;
    clearTimers();
    stopAll();
    audio();
    if (settings.value.keepAlive) setKeepAlive(true);
    let delay = 0.12;
    const ctxPhrase = withContext ? (question.context ?? st.lastContext) : null;
    if (ctxPhrase) {
      playEvents(ctxPhrase.events, question.tonicHz, question.contextTimbre, { delay, sustainTimbre: 'pad' });
      delay += ctxPhrase.length + 0.3;
    }
    const { events, first, last } = questionEvents(question);
    const res = playEvents(events, question.tonicHz, question.timbre, { delay, keep: true, sustainTimbre: 'pad' });
    const now = wall();
    const start = wallClock(res.start + first);
    const end = wallClock(res.start + last);
    st.pres = notePlayback(st.pres, now, start, end);
    const heard = st.pres.tPlays.length > 1;
    setPhase(heard ? 'listening' : 'context');
    if (!heard) later(Math.max(0, start - now), () => st.phase === 'context' && setPhase('listening'));
    const lockMs = question.echoicLockMs ?? 0;
    if (lockMs > 0) {
      later(Math.max(0, end - now), () => {
        if (st.phase === 'listening' || st.phase === 'context') setPhase('echoic_lock');
      });
      later(Math.max(0, end - now + lockMs), () => {
        if (st.phase === 'echoic_lock' || st.phase === 'listening') setPhase('answer');
      });
    } else {
      later(Math.max(0, end - now), () => (st.phase === 'listening' || st.phase === 'context') && setPhase('answer'));
    }
  }

  function next() {
    const st = r.current;
    if (st.asking) return;
    cancelAdvance();
    writeFollowup(true);
    const question = buildQuestion({
      exercise,
      s: settings.value,
      slot: st.schedule.next(),
      model: st.model,
      index: st.index,
      prevRef: st.prevQ,
      prevTargetPc: st.prevTargetPc,
      prev: st.prevQ,
      retries: st.retries,
      staircaseIoiMs: st.staircase.currentIoiMs,
    });
    st.asking = true;
    st.contextPlayed = !!question.context;
    if (question.context) st.lastContext = question.context;
    st.prevQBeforeAsk = st.prevQ;
    st.prevQ = question;
    if (exercise === 'dictation') {
      st.droneOn = question.droneLevel ? { hz: question.tonicHz, level: question.droneLevel } : null;
      setDrone(st.droneOn?.hz ?? null, st.droneOn?.level ?? 0);
    } else {
      st.droneOn = null;
      setDrone(null);
    }
    st.pres = noPresentation();
    st.tInputs = [];
    st.tFirstAction = undefined;
    st.replays = 0;
    st.contextReplays = 0;
    st.aided = 0;
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    st.glitch = false;
    st.glitchInfo = null;
    st.tPresented = wall();
    st.tPhase1Submit = undefined;
    setQ(question);
    setInputs([]);
    setMarks({});
    setResult(null);
    setOctOk(null);
    setCompared(false);
    setPadStage('phase1');
    setPadBass(null);
    setPadFn(null);
    setPadResult(null);
    play(question, !!question.context);
  }

  /** Target indices the user answers, in exact requested input order. */
  const askedOf = (question: Question) =>
    question.askedOrder ?? question.target.map((_, i) => i).filter((i) => !question.unasked.includes(i));

  async function finalizeTrial(
    question: Question,
    answer: number[],
    correct: boolean[],
    octaveOk: boolean[],
    answerSemis: (number | null)[],
    extra: Partial<TrialRec> = {},
  ) {
    const st = r.current;
    const tSubmit = wall();
    const asked = askedOf(question);
    const degreeAllCorrect = asked.every((i) => correct[i]);
    const octaveAllCorrect = asked.every((i) => octaveOk[i]);
    const allCorrect =
      extra.allCorrect !== undefined ? extra.allCorrect : question.octave ? octaveAllCorrect : degreeAllCorrect;
    const cmp = !allCorrect && (settings.value.autoCompare ?? true);
    const sessionId = (await st.sessionId)!;
    const firstAction = st.tFirstAction ?? st.tInputs[0];
    const rtOnsetMs =
      firstAction !== undefined && st.pres.tAudioStart
        ? firstAction - st.pres.tAudioStart
        : tSubmit - st.pres.tAudioStart;

    const rec: TrialRec = {
      sessionId,
      exercise,
      index: st.index,
      mode: question.mode,
      choiceSet: question.choiceSet,
      degreePool: question.degreePool,
      contextPlayed: st.contextPlayed,
      contextKind: st.contextPlayed ? question.context?.kind : undefined,
      contextLabel: st.contextPlayed ? question.context?.label : undefined,
      contextTopNote: st.contextPlayed ? question.context?.topNote : undefined,
      contextBlockPos: question.contextBlockPos,
      drone: question.drone,
      ...(question.droneLevel ? { droneLevel: question.droneLevel } : {}),
      tonicPc: question.tonicPc,
      detuneCents: question.detuneCents,
      tonicHz: question.tonicHz,
      timbre: question.timbre,
      contextTimbre: question.contextTimbre,
      noteDur: question.noteDur,
      noteIoi: question.noteIoi,
      noteGap: question.gap,
      target: question.target,
      targetHz: question.target.map((t) => freqOf(question.tonicHz, t)),
      registerOctave: question.registerOctave,
      selection: question.slot.selection,
      blockPos: question.slot.blockPos,
      pairPos: question.slot.pairPos,
      biasPattern: question.biasPattern,
      ...(question.biasLevel ? { biasLevel: question.biasLevel } : {}),
      patterns: question.patterns,
      answer,
      correct,
      allCorrect,
      degreeAllCorrect,
      ...(question.octave ? { octaveMode: true, answerSemis, octaveOk, octaveAllCorrect } : {}),
      hinted: exercise === 'dictation' && settings.value.dictation.firstHint && asked.includes(0) ? [0] : [],
      unasked: question.unasked,
      askedOrder: asked,
      reportMode: question.reportMode,
      echoicLockMs: question.echoicLockMs,
      adaptiveIoi: question.adaptiveIoi,
      pairOrthogonal: question.pairOrthogonal,
      grammarStage: question.grammarStage,
      ...(question.clearKeyTarget !== undefined ? { clearKeyTarget: question.clearKeyTarget } : {}),
      tPresented: st.tPresented,
      tAudioStart: st.pres.tAudioStart,
      tAudioEnd: st.pres.tAudioEnd,
      tPlays: st.pres.tPlays.filter((t) => t <= tSubmit),
      tInputs: [...st.tInputs],
      tSubmit,
      rtMs: tSubmit - st.pres.tAudioEnd,
      rtOnsetMs,
      sincePrevMs: st.lastSubmit === null ? null : tSubmit - st.lastSubmit,
      replays: st.replays,
      contextReplays: st.contextReplays,
      probes: 0,
      ...(st.aided ? { aided: st.aided } : {}),
      ...(cmp ? { autoCompared: true } : {}),
      melodyKeyRank: question.melodyKeyRank,
      bayesianKeyRank: question.bayesianKeyRank,
      logLikelihoodMargin: question.logLikelihoodMargin,
      melodyAttempts: question.melodyAttempts,
      ...(st.glitch ? { glitch: true, glitchInfo: st.glitchInfo } : {}),
      ...extra,
    };

    const prevIndex = st.index;
    const prevTargetPc = st.prevTargetPc;
    const prevStaircase = st.staircase.snapshot();
    const prevRetries = st.retries.snapshot();

    const trialId = addTrial(rec);
    trialId.catch((e) => console.error('trial not saved', e));
    st.answered = { trialId, sessionId };
    st.last = {
      trialId,
      sessionId,
      rec,
      voided: false,
      prevIndex,
      prevQ: st.prevQBeforeAsk,
      prevTargetPc,
      prevStaircase,
      prevRetries,
    };
    st.history.push(rec);
    st.model.add(rec);
    st.answer = answer;
    st.answerSemis = question.octave ? answerSemis : [];

    // Update 3-Up 1-Down IOI staircase when enabled on dictation
    if (exercise === 'dictation' && question.adaptiveIoi) {
      const unlockAt = st.pres.tAudioEnd + (question.echoicLockMs ?? 0);
      const step = st.staircase.record({
        degreeAllCorrect,
        octaveMode: question.octave,
        octaveAllCorrect,
        aided: st.aided,
        replays: st.replays,
        contextReplays: st.contextReplays,
        length: asked.length,
        elapsedAfterUnlockMs: Math.max(0, tSubmit - unlockAt),
      });
      setIoiMs(step.nextIoiMs);
      if (step.changed) {
        patch((x) => (x.dictation.grammar.adaptiveIoiMs = step.nextIoiMs));
      }
    }

    // Re-schedule missed degrees (pure degree miss or pad chord-function miss; never octave-only miss)
    const missed = asked.find((i) => !correct[i]);
    const padFnMissed = exercise === 'pad' && question.pad && !allCorrect && missed === undefined;
    if (missed !== undefined || padFnMissed) {
      const cond = exercise === 'single' ? { register: question.registerOctave, timbre: question.timbre } : {};
      st.retries.miss(question.mode, pc(question.target[missed ?? 0]), st.index, cond);
    } else if (question.biasPattern?.startsWith('retry:') && !st.aided) {
      st.retries.pass(question.mode, +question.biasPattern.split(':')[2], st.index);
    }

    st.lastSubmit = tSubmit;
    st.index++;
    st.prevTargetPc = pc(question.target[question.target.length - 1]);
    const clean = allCorrect && !st.aided;
    setResult(correct);
    setOctOk(question.octave ? octaveOk : null);
    setCompared(cmp);
    setTally((t) => ({ n: t.n + 1, ok: t.ok + (clean ? 1 : 0), streak: clean ? t.streak + 1 : 0 }));
    setPhase('feedback');
    if (!allCorrect) navigator.vibrate?.([25, 50, 25]);
    clearTimers();
    stopAll();

    // ---- Exercise-specific audio feedback ----
    if (exercise === 'single') {
      const target = question.target[0];
      setMarks(allCorrect ? { [answer[0]]: 'good' } : { [answer[0]]: 'bad', [pc(target)]: 'reveal' });
      const path = resolutionPath(target, question.mode);
      const step = 0.34;
      const events: NoteEvent[] = [];
      let t = 0;
      if (cmp) {
        events.push({ semi: nearest(answer[0], target), t, dur: 0.7, vel: 0.6 });
        t += 1.0;
      }
      path.forEach((semi, i) => {
        const hold = cmp && i === 0;
        events.push({ semi, t, dur: i === path.length - 1 ? 1.0 : hold ? 0.7 : step, vel: 0.6 });
        t += hold ? 0.85 : step;
      });
      const res = playEvents(events, question.tonicHz, question.timbre, { delay: 0.15 });
      if (allCorrect) {
        skyFlash();
        if (settings.value.autoNext) advanceLater((res.end - audio().currentTime) * 1000 + 250);
      }
    } else if (exercise === 'pad' && question.pad) {
      if (allCorrect) {
        skyFlash();
        const { events } = padArpeggioThenFusedEvents(question.pad.voicingSemis);
        const res = playEvents(events, question.tonicHz, 'epiano', { delay: 0.12 });
        if (settings.value.autoNext) advanceLater((res.end - audio().currentTime) * 1000 + 350);
      } else if (cmp) {
        const tier2ArpMiss = (question.pad.tier ?? 1) >= 2 && !asked.every((i) => correct[i]);
        const { events } = tier2ArpMiss
          ? padCompareUserArpeggioEvents(
              question.pad.voicingSemis.map((v, i) => (answer[i] >= 0 ? nearest(answer[i], v) : v)),
              question.pad.voicingSemis,
            )
          : padArpeggioThenFusedEvents(question.pad.voicingSemis);
        playEvents(events, question.tonicHz, 'epiano', { delay: 0.2 });
      }
    } else if (exercise === 'guidetone' && question.guidetone) {
      if (allCorrect) {
        skyFlash();
        playEvents([{ semi: 0, t: 0, dur: 0.8, vel: 0.5 }], question.tonicHz, 'epiano', { delay: 0.1 });
        if (settings.value.autoNext) advanceLater(1400);
      } else if (cmp) {
        const { events } = guideToneEvents(question.guidetone, question.guideChordDur ?? 1.0, true);
        playEvents(events, question.tonicHz, 'pad', { delay: 0.2 });
      }
    } else if (exercise === 'poly2' && question.poly2) {
      if (allCorrect) {
        skyFlash();
        playEvents(
          [
            { semi: 0, t: 0, dur: 0.8, vel: 0.55, timbre: 'epiano' },
            { semi: 12, t: 0, dur: 0.8, vel: 0.45, timbre: question.poly2.upperTimbre as any },
          ],
          question.tonicHz,
          'epiano',
          { delay: 0.1 },
        );
        if (settings.value.autoNext) advanceLater(1400);
      } else if (cmp) {
        // Play lower voice solo, then upper voice solo so streams segregate clearly
        const low = poly2Events(question.poly2, 0.55, 'lower');
        const up = poly2Events(question.poly2, 0.55, 'upper');
        const shiftedUp = up.events.map((e) => ({ ...e, t: e.t + low.length + 0.35 }));
        playEvents([...low.events, ...shiftedUp], question.tonicHz, 'epiano', { delay: 0.2 });
      }
    } else if (allCorrect) {
      skyFlash();
      playEvents([{ semi: 0, t: 0, dur: 0.8, vel: 0.5 }], question.tonicHz, question.timbre, { delay: 0.1 });
      if (settings.value.autoNext) advanceLater(1300);
    } else if (cmp) {
      const mine = lineEvents(question, answerLine(question, answer));
      const real = lineEvents(question, question.target, mine.length + 0.5);
      playEvents([...mine.events, ...real.events], question.tonicHz, question.timbre, {
        delay: 0.2,
        sustainTimbre: 'pad',
      });
    }
  }

  async function submit(question: Question, entered: number[]) {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    const asked = askedOf(question);
    const answer = question.target.map((_, i) => (asked.includes(i) ? entered[asked.indexOf(i)] : -1));
    const correct = question.target.map((t, i) => asked.includes(i) && pc(t) === answer[i]);
    const base = 12 * Math.floor(question.target[0] / 12);
    const anchorIdx = asked.indexOf(0);
    const anchor = anchorIdx >= 0 ? (st.blocks[anchorIdx] ?? 0) : (st.blocks[0] ?? 0);
    const answerSemis = question.target.map((_, i) =>
      asked.includes(i) ? answer[i] + 12 * ((st.blocks[asked.indexOf(i)] ?? 0) - anchor) : null,
    );
    const octaveOk = question.target.map((t, i) => correct[i] && (!question.octave || answerSemis[i] === t - base));

    const extra: Partial<TrialRec> = {};
    if (question.exercise === 'poly2' && question.poly2) {
      const lowLen = question.poly2.lowerVoice.length;
      extra.poly2 = {
        ...question.poly2,
        lowerCorrect: correct.slice(0, lowLen),
        upperCorrect: correct.slice(lowLen),
      };
    }
    if (question.exercise === 'guidetone' && question.guidetone) {
      extra.guidetone = question.guidetone;
    }
    await finalizeTrial(question, answer, correct, octaveOk, answerSemis, extra);
  }

  async function submitPad(question: Question, bassDeg: number, fnTag: string, arpDegs: number[]) {
    const st = r.current;
    if (!st.asking || !question.pad) return;
    st.asking = false;
    const tier = question.pad.tier ?? 1;
    const bassCorrect = bassDeg === question.pad.responsePhases.bassDegree;
    const functionCorrect = fnTag === question.pad.chordFunctionTag;
    const answer =
      tier === 1
        ? [bassDeg, -1, -1, -1]
        : [arpDegs[0] ?? -1, arpDegs[1] ?? -1, arpDegs[2] ?? -1, arpDegs[3] ?? -1];
    const correct =
      tier === 1
        ? [bassCorrect, false, false, false]
        : question.target.map((t, i) => pc(t) === answer[i]);
    const arpeggioCorrect = tier === 1 ? [bassCorrect] : correct;
    const allCorrect = bassCorrect && functionCorrect && (tier === 1 || correct.every(Boolean));
    setPadResult({ bassOk: bassCorrect, fnOk: functionCorrect });

    const padPayload = {
      ...question.pad,
      answered: {
        bassDegree: bassDeg,
        functionTag: fnTag,
        arpeggioDegrees: tier === 1 ? [bassDeg] : arpDegs,
        bassCorrect,
        functionCorrect,
        arpeggioCorrect,
        tPhase1Submit: st.tPhase1Submit,
      },
    };
    await finalizeTrial(question, answer, correct, correct, [null, null, null, null], {
      allCorrect,
      pad: padPayload,
    });
  }

  const answerLine = (question: Question, answer: number[]) => {
    const st = r.current;
    const base = 12 * Math.floor(question.target[0] / 12);
    return question.target.map((t, i) => {
      if (answer[i] < 0) return t;
      const exact = question.octave ? st.answerSemis[i] : null;
      return exact !== null && exact !== undefined ? exact + base : nearest(answer[i], t);
    });
  };

  function checkPadPhaseAdvance(question: Question, nextBass: number | null, nextFn: string | null) {
    if (nextBass === null || nextFn === null || !question.pad) return;
    if ((question.pad.tier ?? 1) === 1) {
      void submitPad(question, nextBass, nextFn, [nextBass]);
    }
  }

  function confirmPadPhase1() {
    const st = r.current;
    if (!q?.pad || st.phase === 'feedback' || st.padStage !== 'phase1') return;
    if (st.padBass === null || st.padFn === null) return;
    st.tPhase1Submit = wall();
    setPadStage('phase2');
    setInputs([]);
  }

  function pickPadFunction(tag: string) {
    const st = r.current;
    if (!q || q.exercise !== 'pad' || st.phase === 'feedback' || st.padStage !== 'phase1') return;
    if (!canAnswerNow(st.phase, q)) return;
    st.tFirstAction ??= wall();
    navigator.vibrate?.(8);
    setPadFn(tag);
    checkPadPhaseAdvance(q, st.padBass, tag);
  }

  function pick(p: number, block = 0) {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      cancelAdvance();
      st.probes++;
      const oct = q.exercise === 'single' ? q.registerOctave : q.octave ? Math.floor(q.target[0] / 12) + block : 0;
      const probeTimbre = q.exercise === 'pad' || q.exercise === 'guidetone' ? 'epiano' : q.timbre;
      playEvents([{ semi: p + 12 * oct, t: 0, dur: 0.8, vel: 0.7 }], q.tonicHz, probeTimbre, { delay: 0.01 });
      return;
    }
    if (!canAnswerNow(st.phase, q)) return;

    const now = wall();
    st.tFirstAction ??= now;
    navigator.vibrate?.(8);

    if (q.exercise === 'pad') {
      if (st.padStage === 'phase1') {
        if ((q.pad?.tier ?? 1) === 1) st.tInputs = [now];
        setPadBass(p);
        checkPadPhaseAdvance(q, p, st.padFn);
        return;
      }
      // Phase 2: 4-note bottom-to-top extractive arpeggio (1-to-1 aligned with asked = [0, 1, 2, 3])
      st.tInputs.push(now);
      const nextInput = [...st.input, p];
      setInputs(nextInput, [...st.blocks, block]);
      if (nextInput.length >= 4) {
        void submitPad(q, st.padBass ?? nextInput[0], st.padFn ?? '', nextInput);
      }
      return;
    }

    st.tInputs.push(now);
    const nextInput = [...st.input, p];
    setInputs(nextInput, [...st.blocks, block]);
    if (nextInput.length >= askedOf(q).length) void submit(q, nextInput);
  }

  function undo() {
    const st = r.current;
    if (st.phase === 'feedback') return;
    if (q?.exercise === 'pad') {
      if (st.padStage === 'phase2') {
        if (st.input.length > 0) {
          st.tInputs.pop();
          setInputs(st.input.slice(0, -1), st.blocks.slice(0, -1));
        }
      } else {
        st.tInputs = [];
        setPadBass(null);
        setPadFn(null);
      }
      return;
    }
    if (!st.input.length) return;
    st.tInputs.pop();
    setInputs(st.input.slice(0, -1), st.blocks.slice(0, -1));
  }

  function replayLockedBeforeAnswer(question: Question): boolean {
    if (r.current.phase === 'feedback') return false;
    // Module 4 Phase 2 forbids re-listening during extractive arpeggiation
    if (question.exercise === 'pad' && r.current.padStage === 'phase2') return true;
    // Module 3 strict single-play discipline
    if (question.exercise === 'poly2' && settings.value.poly2.singlePlayStrict) return true;
    return false;
  }

  function replay(withContext: boolean) {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      cancelAdvance();
      if (withContext) st.postContextReplays++;
      else st.postReplays++;
      const { events } = questionEvents(q);
      let delay = 0.1;
      const c = withContext ? (q.context ?? st.lastContext) : null;
      if (c) {
        playEvents(c.events, q.tonicHz, q.contextTimbre, { delay, sustainTimbre: 'pad' });
        delay += c.length + 0.3;
      }
      playEvents(events, q.tonicHz, q.timbre, { delay, keep: !!c, sustainTimbre: 'pad' });
      return;
    }
    if (replayLockedBeforeAnswer(q)) return;
    if (withContext) st.contextReplays++;
    else st.replays++;
    play(q, withContext);
  }

  function hint() {
    const st = r.current;
    if (!q || st.phase === 'context' || st.phase === 'feedback') return;
    st.aided++;
    const step = 0.34;
    if (q.exercise === 'pad' && q.pad) {
      // Hint for pad: gently arpeggiate bass + top voice
      const v = q.pad.voicingSemis;
      playEvents(
        [
          { semi: v[0], t: 0, dur: 0.7, vel: 0.72, timbre: 'epiano' },
          { semi: v[3], t: 0.5, dur: 0.8, vel: 0.62, timbre: 'epiano' },
        ],
        q.tonicHz,
        'epiano',
        { delay: 0.08 },
      );
      setNotice('힌트: 최저음(베이스)과 최고음을 짚어 드렸어요');
      window.setTimeout(() => setNotice(''), 2500);
      return;
    }
    if (q.exercise === 'poly2' && q.poly2) {
      const low = poly2Events(q.poly2, q.poly2BeatDur ?? 0.75, 'lower');
      playEvents(low.events, q.tonicHz, 'epiano', { delay: 0.08 });
      setNotice('힌트: 아래 성부(베이스/대선율)만 단독으로 들려줘요');
      window.setTimeout(() => setNotice(''), 2500);
      return;
    }
    if (q.exercise === 'guidetone' && q.guidetone) {
      const { events } = guideToneEvents(q.guidetone, q.guideChordDur ?? 1.15, true);
      playEvents(events, q.tonicHz, 'pad', { delay: 0.08 });
      setNotice('힌트: 패드 속 내성 가이드톤을 플루트로 강조해 들려줘요');
      window.setTimeout(() => setNotice(''), 2500);
      return;
    }
    const line = q.exercise === 'single' ? { events: [] as NoteEvent[], length: 0 } : lineEvents(q, q.target.slice(0, -1));
    const from = q.exercise === 'single' || q.target.length < 2 ? 0 : (q.target.length - 1) * q.noteIoi;
    const path = resolutionPath(q.target[q.target.length - 1], q.mode);
    const events = [...line.events];
    path.forEach((semi, i) =>
      events.push({
        semi,
        t: from + (i === 0 ? 0 : 0.5 + i * step),
        dur: i === 0 ? 0.75 : i === path.length - 1 ? 1.0 : step,
        vel: 0.65,
      }),
    );
    playEvents(events, q.tonicHz, q.timbre, { delay: 0.08, sustainTimbre: 'pad' });
    setNotice('힌트: 음이 으뜸음으로 돌아가는 길까지 들려줘요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  function skip() {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    clearTimers();
    stopAll();
    next();
  }

  const [notice, setNotice] = useState('');
  function withdrawLast() {
    const st = r.current;
    const last = st.last;
    if (!last || last.voided) return;
    last.voided = true;
    last.trialId.then((id) => voidTrial(id, last.sessionId)).catch((e) => console.error('withdraw not saved', e));
    st.history = st.history.filter((t) => t !== last.rec);
    st.model = new WeaknessModel(st.history, 150, SELECTION_RECENCY);
    st.index = last.prevIndex;
    st.prevQ = last.prevQ;
    st.prevTargetPc = last.prevTargetPc;
    st.staircase.restore(last.prevStaircase);
    st.retries.restore(last.prevRetries);
    setIoiMs(st.staircase.currentIoiMs);
    if (exercise === 'dictation' && last.rec.adaptiveIoi) {
      patch((x) => (x.dictation.grammar.adaptiveIoiMs = st.staircase.currentIoiMs));
    }
    setTally((t) => ({ n: t.n - 1, ok: t.ok - (last.rec.allCorrect && !last.rec.aided ? 1 : 0), streak: 0 }));
    setNotice('방금 기록을 지웠어요. 통계와 출제에서 빠져요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  function reportGlitch() {
    const st = r.current;
    const now = wall();
    const playing =
      st.phase === 'context'
        ? 'context'
        : st.phase === 'listening'
          ? 'question'
          : st.phase === 'feedback'
            ? 'feedback'
            : 'none';
    const glitchInfo = { ...audioDiag(), playing, phase: st.phase, at: now };
    if (st.asking) {
      st.glitch = true;
      st.glitchInfo = glitchInfo;
    } else if (st.last) {
      const last = st.last;
      last.trialId
        .then((trialId) =>
          addFollowup({
            trialId,
            sessionId: last.sessionId,
            probes: 0,
            postReplays: 0,
            postContextReplays: 0,
            tLeave: now,
            glitch: true,
            glitchInfo,
          }),
        )
        .catch((e) => console.error('report not saved', e));
    } else return;
    setNotice('소리 깨짐을 기록했어요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  function playLine(which: 'answer' | 'target') {
    const st = r.current;
    if (!q || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } = lineEvents(q, which === 'target' ? q.target : answerLine(q, st.answer));
    playEvents(events, q.tonicHz, q.exercise === 'guidetone' ? 'epiano' : q.timbre, {
      delay: 0.05,
      sustainTimbre: 'pad',
    });
  }

  function auditionPoly2(which: 'lower' | 'upper' | 'both') {
    const st = r.current;
    if (!q?.poly2 || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } = poly2Events(q.poly2, q.poly2BeatDur ?? 0.75, which);
    playEvents(events, q.tonicHz, 'epiano', { delay: 0.05 });
  }

  function auditionPad(which: 'arpeggio_fused' | 'pad_only' | 'compare_user') {
    const st = r.current;
    if (!q?.pad || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } =
      which === 'compare_user'
        ? padCompareUserArpeggioEvents(
            q.pad.voicingSemis.map((v, i) => (st.answer[i] >= 0 ? nearest(st.answer[i], v) : v)),
            q.pad.voicingSemis,
          )
        : which === 'arpeggio_fused'
          ? padArpeggioThenFusedEvents(q.pad.voicingSemis)
          : padChordEvents(q.pad.voicingSemis, 1.8);
    playEvents(events, q.tonicHz, 'epiano', { delay: 0.05 });
  }

  function auditionGuideTone(spotlight: boolean) {
    const st = r.current;
    if (!q?.guidetone || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } = guideToneEvents(q.guidetone, q.guideChordDur ?? 1.15, spotlight);
    playEvents(events, q.tonicHz, 'pad', { delay: 0.05 });
  }

  async function quit() {
    clearTimers();
    cancelAdvance();
    stopAll();
    setDrone(null);
    setKeepAlive(false);
    go('home');
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const scale = SCALES[q?.mode ?? 'major'];
    const digit = /^Digit([1-7])$/.exec(e.code);
    if (digit) {
      const n = +digit[1];
      const raised = scale[n - 1] + 1;
      const p = e.shiftKey ? (raised < 12 && !scale.includes(raised) ? raised : undefined) : scale[n - 1];
      if (p !== undefined && q?.choiceSet.includes(p)) pick(p);
    } else if (e.code === 'Space') replay(false);
    else if (e.code === 'KeyC') replay(true);
    else if (e.code === 'KeyH') hint();
    else if (e.code === 'Backspace') undo();
    else if (e.code === 'Enter') {
      if (r.current.phase === 'ready' || r.current.phase === 'feedback') next();
      else if (q?.exercise === 'pad' && r.current.padStage === 'phase1' && r.current.padBass !== null && r.current.padFn !== null) {
        confirmPadPhase1();
      }
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, []);

  const title = EXERCISE_TITLES[exercise];
  const acc = tally.n ? Math.round((100 * tally.ok) / tally.n) : 0;
  const hearing = phase === 'context' || phase === 'listening';
  const locked = phase === 'echoic_lock';
  const padDisabled = phase === 'feedback' ? false : !canAnswerNow(phase, q);
  const name = (semi: number) =>
    labelFor(settings.value.label ?? 'degree', semi, (q?.mode ?? 'major') as Mode, q?.tonicPc ?? 0);
  const asked = q ? askedOf(q) : [];
  const askedResult = result ? asked.map((i) => (octOk ? octOk[i] : result[i])) : null;
  const octMark = (rel: number) => (rel > 0 ? '▴'.repeat(rel) : rel < 0 ? '▾'.repeat(-rel) : '');
  const anchorIdx = asked.indexOf(0);
  const anchorBlock = anchorIdx >= 0 ? (blocks[anchorIdx] ?? 0) : (blocks[0] ?? 0);

  // Whether Sperling cue is still concealed (before audio + echoic lock finish)
  const concealSperling =
    exercise === 'dictation' &&
    settings.value.dictation.answer === 'sperling' &&
    (hearing || locked) &&
    !result;

  const blockSize =
    exercise === 'dictation' && settings.value.dictation.grammar.contextDecayBlock
      ? settings.value.dictation.grammar.contextBlockSize
      : settings.value.contextEvery;

  const renderSlot = (t: number, i: number) => {
    const k = asked.indexOf(i);
    const free = concealSperling ? false : k < 0;
    const filled = !concealSperling && !free && k < input.length;
    const isCur = !concealSperling && !result && !free && k === input.length;
    const cls = free
      ? 'free'
      : result
        ? octOk
          ? octOk[i]
            ? 'good'
            : result[i]
              ? 'half'
              : 'bad'
          : result[i]
            ? 'good'
            : 'bad'
        : filled
          ? 'filled'
          : isCur
            ? 'cur'
            : '';
    const wrong = result && !free && (octOk ? !octOk[i] : !result[i]);
    return (
      <div
        class={`slot ${filled ? 'filled' : ''} ${cls}`}
        onClick={() => {
          if (!result) return;
          cancelAdvance();
          const probeTimbre = q!.exercise === 'pad' || q!.exercise === 'guidetone' ? 'epiano' : q!.timbre;
          playEvents([{ semi: t, t: 0, dur: 0.8, vel: 0.7 }], q!.tonicHz, probeTimbre, { delay: 0.01 });
        }}
      >
        <div>
          {concealSperling ? (
            <span class="muted">♪</span>
          ) : free ? (
            <span class="muted">{result ? name(t) : '♪'}</span>
          ) : filled ? (
            <>
              {name(input[k])}
              {q!.octave && <span class="om">{octMark((blocks[k] ?? 0) - anchorBlock)}</span>}
            </>
          ) : i === 0 && exercise === 'dictation' && settings.value.dictation.firstHint ? (
            <span class="muted">{name(t)}</span>
          ) : (
            ''
          )}
          {wrong && (
            <span class="fix">
              {name(t)}
              {q!.octave && octMark(Math.floor((t - 12 * Math.floor(q!.target[0] / 12)) / 12))}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={quit}>
          ← 끝내기
        </button>
        <span>
          <b>{tally.n}</b> 문제 · <b>{acc}%</b> · 연속 <b>{tally.streak}</b>
        </span>
      </div>
      {q ? (
        <div class="spread small">
          {notice ? (
            <span class="muted">{notice}</span>
          ) : (
            <button class="link" onClick={reportGlitch}>
              소리가 깨졌어요
            </button>
          )}
          {r.current.last && !r.current.last.voided && (
            <button class="link" onClick={withdrawLast}>
              방금 기록 지우기
            </button>
          )}
        </div>
      ) : null}

      {q && phase !== 'ready' && phase !== 'loading' && (
        <div class="badges">
          <span class="badge">{q.mode === 'major' ? '장조' : '단조'}</span>
          {blockSize > 1 && (
            <span class={`badge ${q.contextBlockPos > 0 ? 'accent' : ''}`}>
              키 블록 {q.contextBlockPos + 1}/{blockSize} · {q.contextBlockPos === 0 ? '맥락 확립' : '무맥락 유지'}
            </span>
          )}
          {q.grammarStage > 0 && <span class="badge accent">문법 S{q.grammarStage}</span>}
          {q.guidetone && (
            <span class="badge accent">
              {q.guidetone.guideVoiceIndex === 2 ? '추적: 알토 (위 내성)' : '추적: 테너 (아래 내성)'}
            </span>
          )}
          {q.adaptiveIoi && <span class="badge">간격 {ioiMs}ms</span>}
          {locked && <span class="badge lock">잔향 고정 중…</span>}
        </div>
      )}

      <div class="stage">
        {phase === 'loading' || phase === 'ready' ? (
          <>
            <h2>{title}</h2>
            <p class="muted small">
              {exercise === 'single' && '조성 맥락을 듣고 마지막 한 음이 몇 도인지 고르세요.'}
              {exercise === 'dictation' && '조성 맥락을 듣고 선율의 각 음을 으뜸음 기준 도수로 입력하세요.'}
              {exercise === 'poly2' &&
                '고음은 자동으로 들리므로 의식의 80%를 아래 성부(베이스/대선율)에 두세요. 아래 성부를 먼저 입력한 뒤 위 성부를 입력합니다.'}
              {exercise === 'pad' &&
                (settings.value.pad.tier === 1
                  ? '현악 패드 화음을 듣고 최저음(베이스) 음도와 화성 기능 청크를 함께 골라 보세요.'
                  : '1단계에서 최저음(베이스)과 화성 기능을 찍은 뒤, 재청취 없이 잔향을 아래→위 4음 펼침화음으로 뜯어 입력하세요.')}
              {exercise === 'guidetone' &&
                '연속되는 현악 패드 화음 속에서 반음·온음으로 미끄러지는 내성 가이드톤 선율 한 줄만 발라내어 입력하세요.'}
            </p>
            <button class="primary" disabled={phase === 'loading'} onClick={() => next()}>
              {phase === 'loading' ? '기록 불러오는 중…' : '첫 문제 듣기'}
            </button>
          </>
        ) : exercise === 'single' ? (
          <>
            <div class={`orb ${hearing ? 'listening' : ''} ${result ? (result[0] ? 'good' : 'bad') : ''}`}>
              {result && q ? name(q.target[0]) : hearing ? '♪' : '?'}
            </div>
            <div class="feedback">
              {result
                ? result[0]
                  ? '정답'
                  : compared
                    ? `정답은 ${name(q!.target[0])}. 고른 음 → 정답 → 해결 순서로 들려요`
                    : `정답은 ${name(q!.target[0])}였어요. 버튼을 눌러 비교해 보세요`
                : hearing
                  ? '듣는 중'
                  : '몇 도일까요?'}
            </div>
          </>
        ) : exercise === 'poly2' && q?.poly2 ? (
          <>
            {(() => {
              const lowLen = q.poly2!.lowerVoice.length;
              const enteringLow = !result && input.length < lowLen;
              const enteringHigh = !result && input.length >= lowLen;
              return (
                <div class="voice-rows">
                  <div class={`voice-row ${enteringLow ? 'active' : ''}`}>
                    <div class="voice-label">
                      <b>① 아래 성부</b>
                      <span>베이스 · 먼저 입력</span>
                    </div>
                    <div class="slots">
                      {q.poly2!.lowerVoice.map((semi, idx) => renderSlot(semi, idx))}
                    </div>
                  </div>
                  <div class={`voice-row ${enteringHigh ? 'active' : ''}`}>
                    <div class="voice-label">
                      <b>② 위 성부</b>
                      <span>소프라노 · 다음</span>
                    </div>
                    <div class="slots">
                      {q.poly2!.upperVoice.map((semi, idx) => renderSlot(semi, lowLen + idx))}
                    </div>
                  </div>
                </div>
              );
            })()}
            <div class="feedback">
              {askedResult
                ? askedResult.every(Boolean)
                  ? '2성부 모두 정답!'
                  : `${askedResult.filter(Boolean).length} / ${askedResult.length} 정답 · 성부별로 다시 들어보세요`
                : hearing
                  ? '아래 성부(베이스)에 주의를 고정하세요…'
                  : locked
                    ? '잔향 고정 중…'
                    : input.length < q.poly2.lowerVoice.length
                      ? '① 아래 성부(베이스)부터 순서대로 입력하세요'
                      : '② 이제 잔향에 남은 위 성부(소프라노)를 입력하세요'}
            </div>
            {result && (
              <div class="row">
                <button onClick={() => auditionPoly2('lower')}>아래 성부만</button>
                <button onClick={() => auditionPoly2('upper')}>위 성부만</button>
                <button onClick={() => auditionPoly2('both')}>2성부 함께</button>
              </div>
            )}
          </>
        ) : exercise === 'pad' && q?.pad ? (
          <>
            <div class="fn-grid">
              {(q.padFunctionChoices ?? []).map((tag) => {
                const isTarget = tag === q.pad!.chordFunctionTag;
                const isPicked = padFn === tag;
                const cls = padResult
                  ? isPicked && isTarget
                    ? 'good'
                    : isPicked && !isTarget
                      ? 'bad'
                      : isTarget
                        ? 'reveal'
                        : ''
                  : isPicked
                    ? 'selected'
                    : '';
                return (
                  <button
                    class={`fn-chip ${cls}`}
                    disabled={padDisabled || (!result && padStage !== 'phase1')}
                    onClick={() => pickPadFunction(tag)}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>

            {padStage === 'phase1' && !result ? (
              <>
                <div class="voice-row active" style={{ maxWidth: '340px' }}>
                  <div class="voice-label">
                    <b>최저음(베이스)</b>
                    <span>아래 건반에서 선택</span>
                  </div>
                  <div class={`slot ${padBass !== null ? 'filled' : 'cur'}`}>
                    {padBass !== null ? name(padBass) : '?'}
                  </div>
                </div>
                {(q.pad.tier ?? 1) >= 2 && padBass !== null && padFn !== null && (
                  <button class="primary" onClick={confirmPadPhase1}>
                    1단계 확정 → 4음 분해 시작 (재청취 잠김)
                  </button>
                )}
              </>
            ) : (
              <div class="chord-track">
                {(['베이스', '내성 1', '내성 2', '최고음'] as const).map((lbl, i) => {
                  const semi = q.pad!.voicingSemis[i];
                  const tier1 = (q.pad!.tier ?? 1) === 1;
                  if (tier1 && result) {
                    const isBass = i === 0;
                    const cls = isBass ? (padResult?.bassOk ? 'good' : 'bad') : 'free';
                    return (
                      <div class="chord-col">
                        <span class="chord-tag">{lbl}</span>
                        <div
                          class={`slot ${cls}`}
                          onClick={() => {
                            cancelAdvance();
                            playEvents([{ semi, t: 0, dur: 0.8, vel: 0.72 }], q.tonicHz, 'epiano', { delay: 0.01 });
                          }}
                        >
                          <div>
                            {isBass ? name(padBass ?? semi) : <span class="muted">{name(semi)}</span>}
                            {isBass && !padResult?.bassOk && <span class="fix">{name(semi)}</span>}
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div class="chord-col">
                      <span class="chord-tag">{lbl}</span>
                      {renderSlot(semi, i)}
                    </div>
                  );
                })}
              </div>
            )}

            <div class="feedback">
              {result && padResult
                ? padResult.bassOk && padResult.fnOk && askedResult?.every(Boolean)
                  ? `정답! (${q.pad.chordFunctionTag})`
                  : `정답: ${q.pad.chordFunctionTag} · 베이스 ${name(q.pad.voicingSemis[0])} · 펼침화음 → 패드로 연결해 들어보세요`
                : hearing
                  ? '패드 속 최저음(베이스)과 전체 화성 색채를 느끼세요…'
                  : locked
                    ? '잔향 고정 중…'
                    : padStage === 'phase1'
                      ? '1단계: 위에서 화성 기능을 고르고, 건반에서 최저음(베이스)을 찍으세요'
                      : '2단계 (무재청취): 머릿속에서 아래→위로 4음을 펼쳐 부르며 순서대로 찍으세요'}
            </div>
            {result && (
              <div class="row">
                {(q.pad.tier ?? 1) >= 2 && askedResult && !askedResult.every(Boolean) && (
                  <button onClick={() => auditionPad('compare_user')}>내 펼침 → 정답 비교</button>
                )}
                <button onClick={() => auditionPad('arpeggio_fused')}>펼침 → 패드 듣기</button>
                <button onClick={() => auditionPad('pad_only')}>패드만 듣기</button>
              </div>
            )}
          </>
        ) : exercise === 'guidetone' && q?.guidetone ? (
          <>
            <div class="chord-track">
              {q.guidetone.guideSemis.map((semi, i) => (
                <div class="chord-col">
                  <span class="chord-tag">{result ? q.guidetone!.chordLabels[i] : `${i + 1}번 화음`}</span>
                  {renderSlot(semi, i)}
                </div>
              ))}
            </div>
            <div class="feedback">
              {askedResult
                ? askedResult.every(Boolean)
                  ? `모두 정답! (${q.guidetone.progressionTag})`
                  : `${askedResult.filter(Boolean).length} / ${askedResult.length} 정답 · 진행: ${q.guidetone.progressionTag}`
                : hearing
                  ? `${q.guidetone.guideVoiceIndex === 2 ? '알토(위 내성 · 3번째 성부)' : '테너(아래 내성 · 2번째 성부)'}가 미끄러지는 선율을 추적하세요…`
                  : locked
                    ? '잔향 고정 중…'
                    : `${q.guidetone.guideVoiceIndex === 2 ? '알토(위 내성)' : '테너(아래 내성)'} 가이드톤 선율을 순서대로 입력하세요`}
            </div>
            {result && (
              <div class="row">
                <button onClick={() => auditionGuideTone(true)}>내성 강조 듣기</button>
                <button onClick={() => auditionGuideTone(false)}>원래 패드 듣기</button>
                {!askedResult?.every(Boolean) && <button onClick={() => playLine('answer')}>내 답 듣기</button>}
              </div>
            )}
          </>
        ) : (
          <>
            <div class="slots">{q!.target.map((t, i) => renderSlot(t, i))}</div>
            <div class="feedback">
              {askedResult
                ? askedResult.every(Boolean)
                  ? '모두 정답'
                  : `${askedResult.filter(Boolean).length} / ${askedResult.length} 정답 · 작은 금색이 정답${compared ? ' · 내 답 → 정답 순서로 들려요' : ''}`
                : hearing
                  ? '듣는 중'
                  : locked
                    ? '잔향 고정 중… (전체 선율을 한 번에 떠올리세요)'
                    : q!.reportMode === 'single_index'
                      ? `⚡ 부분 보고: ${asked[0] + 1}번째 음만 답하세요`
                      : q!.reportMode === 'reverse'
                        ? '⚡ 역순 보고: 끝음부터 거꾸로 입력하세요 (←)'
                        : asked.length < q!.target.length
                          ? q!.octave
                            ? '마지막 음만 답하세요 (첫 음이 가운데 옥타브)'
                            : '마지막 음만 답하세요'
                          : q!.octave
                            ? '순서대로, 옥타브까지 입력하세요 (건반을 좌우로 넘겨요)'
                            : '순서대로 입력하세요'}
            </div>
            {askedResult && !askedResult.every(Boolean) && (
              <div class="row">
                <button onClick={() => playLine('answer')}>내 답 듣기</button>
                <button onClick={() => playLine('target')}>정답 듣기</button>
              </div>
            )}
          </>
        )}
      </div>

      {q && phase !== 'ready' && (
        <>
          <div class="controls">
            <button onClick={() => replay(false)} disabled={replayLockedBeforeAnswer(q)}>
              {phase !== 'feedback' && exercise === 'poly2' && settings.value.poly2.singlePlayStrict
                ? '1회 청취'
                : phase !== 'feedback' && exercise === 'pad' && padStage === 'phase2'
                  ? '재청취 잠김'
                  : '다시 듣기'}
            </button>
            <button onClick={() => replay(true)} disabled={replayLockedBeforeAnswer(q)}>
              맥락부터
            </button>
            {phase !== 'feedback' && (
              <button onClick={hint} disabled={phase === 'context'}>
                힌트
              </button>
            )}
            {phase === 'feedback' && (
              <button class="primary" onClick={() => next()}>
                다음
              </button>
            )}
          </div>
          {phase !== 'feedback' && (
            <div class="controls minor">
              {exercise !== 'single' && (
                <button
                  class="ghost"
                  onClick={undo}
                  disabled={exercise === 'pad' ? padBass === null && padFn === null && !input.length : !input.length}
                >
                  지우기
                </button>
              )}
              <button class="ghost" onClick={skip}>
                건너뛰기
              </button>
            </div>
          )}
          <DegreePad
            choices={q.choiceSet}
            mode={q.mode}
            tonicPc={q.tonicPc}
            onPick={pick}
            marks={marks}
            disabled={padDisabled}
            octaves={q.octave ? [-1, 0, 1] : undefined}
            resetKey={q}
          />
        </>
      )}
    </div>
  );
}
