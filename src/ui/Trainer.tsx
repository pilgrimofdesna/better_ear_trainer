import { useEffect, useRef, useState } from 'preact/hooks';
import { go } from './App';
import { DegreePad, type PadMark } from './DegreePad';
import { skyFlash } from './sky';
import { rememberExercise, settings } from '../settings';
import { audio, audioDiag, playEvents, setDrone, stopAll, wallClock, setVolume } from '../audio/engine';
import { buildQuestion, noPresentation, notePlayback, type Question } from '../session/question';
import { EXAM_ADVANCE_MS, examSlot } from '../session/exam';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY, WeaknessModel, withHints } from '../adaptive/model';
import { addFollowup, addTrial, allTrials, db, endSession, startSession, voidTrial, type DegreeExercise, type TrialRec } from '../data/db';
import { type Mode, SCALES, labelFor, freqOf, pc, resolutionPath } from '../music/theory';
import type { NoteEvent, ContextPhrase } from '../music/context';

// 'context': the question is playing but its target has not sounded yet (context, drone lead)
type Phase = 'loading' | 'ready' | 'context' | 'listening' | 'answer' | 'feedback';

// same epoch clock as the session records; the performance clock stops while the phone sleeps
const wall = () => Date.now();

/** A melody line as the question plays it: spaced notes, and a soft tonic between them if asked. */
function lineEvents(q: Question, semis: number[], from = 0): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = semis.map((semi, i) => ({
    semi,
    t: from + i * q.noteIoi,
    dur: i === semis.length - 1 ? q.noteDur * 1.6 : q.noteDur * 0.92,
    vel: 0.72,
  }));
  if (q.gap === 'tonic') {
    // the tonic nearest the two notes it sits between, in the drone voice so it can't pass for a melody note
    for (let i = 0; i + 1 < semis.length; i++) {
      const tonic = 12 * Math.round((semis[i] + semis[i + 1]) / 24);
      events.push({ semi: tonic, t: from + i * q.noteIoi + q.noteDur * 1.05, dur: q.noteDur * 0.5, vel: 0.6, sustain: true });
    }
  }
  return { events, length: (semis.length - 1) * q.noteIoi + q.noteDur * 1.6 };
}

function questionEvents(q: Question): { events: NoteEvent[]; first: number; last: number } {
  if (q.exercise === 'single') {
    const lead = q.drone ? 0.7 : 0;
    const events: NoteEvent[] = [{ semi: q.target[0], t: lead, dur: q.noteDur, vel: 0.75 }];
    if (q.drone) {
      // tonic + fifth; anything lower than about 60 Hz vanishes on a phone speaker
      events.push({ semi: -12, t: 0, dur: lead + q.noteDur + 1.6, vel: 0.35, sustain: true });
      events.push({ semi: -5, t: 0, dur: lead + q.noteDur + 1.6, vel: 0.22, sustain: true });
    }
    return { events, first: lead, last: lead + q.noteDur };
  }
  const { events, length } = lineEvents(q, q.target);
  return { events, first: 0, last: length };
}

/** The degree `p` placed in the octave nearest to `near`. */
const nearest = (p: number, near: number) => near + ((((p - pc(near)) % 12) + 18) % 12) - 6;

export function Trainer({ exercise }: { exercise: DegreeExercise }) {
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [q, setQ] = useState<Question | null>(null);
  const [input, setInput] = useState<number[]>([]);
  const [marks, setMarks] = useState<PadMark>({});
  const [result, setResult] = useState<boolean[] | null>(null);
  const [compared, setCompared] = useState(false);
  const [blocks, setBlocks] = useState<number[]>([]); // octave block of each entered answer
  const [octOk, setOctOk] = useState<boolean[] | null>(null); // octave mode: degree and octave both right
  const [tally, setTally] = useState({ n: 0, ok: 0, streak: 0 });

  const r = useRef({
    sessionId: null as Promise<number> | null,
    exam: !!settings.value.exam, // 시험 모드 (session/exam.ts): read once, so a session is all practice or all exam
    model: new WeaknessModel([], 150, SELECTION_RECENCY),
    schedule: new BlockSchedule(),
    retries: new RetryQueue(),
    index: 0,
    prevQ: null as Question | null,
    prevTargetPc: null as number | null,
    lastContext: null as ContextPhrase | null,
    contextPlayed: false,
    asking: false, // a question is out and not answered yet
    tPresented: 0,
    pres: noPresentation(),
    tInputs: [] as number[],
    replays: 0,
    contextReplays: 0,
    aided: 0, // hint button uses before the answer
    answer: [] as number[], // the full answer of the question just answered (-1 for notes not asked)
    // listening after the answer, saved later as a followup of the trial
    probes: 0,
    postReplays: 0,
    postContextReplays: 0,
    lastSubmit: null as number | null,
    answered: null as { trialId: Promise<number>; sessionId: number } | null, // followup not written yet
    history: [] as TrialRec[], // what the weakness model is built from (this exercise, not withdrawn)
    last: null as { trialId: Promise<number>; sessionId: number; rec: TrialRec; voided: boolean } | null,
    timers: [] as number[], // phase timers of the current playback
    advance: 0, // pending auto-advance to the next question
    glitch: false, // sound problem reported during the current question
    glitchInfo: null as unknown,
    droneOn: null as { hz: number; level: number } | null,
    // handlers read these, not the render's copies, so a tap landing before a re-render
    // (e.g. right after 다음 or the auto-advance) can't act on the previous question's state
    phase: 'loading' as Phase,
    input: [] as number[],
    blocks: [] as number[],
    answerSemis: [] as (number | null)[], // octave mode: the answer just given, first note's octave = 0..11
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

  /**
   * Log what was listened to after answering. `final` (next question, unmount) closes the
   * trial; a page hide writes what was heard so far and keeps counting in case the user returns.
   */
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
    // each followup row holds only the listening since the previous one
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    a.trialId.then((trialId) => addFollowup({ trialId, ...f })).catch((e) => console.error('followup not saved', e));
  }

  const closeSession = () => void r.current.sessionId?.then((id) => endSession(id)).catch(() => {});

  useEffect(() => {
    setVolume(settings.value.volume);
    rememberExercise(exercise);
    // storage can be blocked (private mode, sandboxed frame); training still works without it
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
    // The back gesture, swiping Chrome away or a tab discard leave without unmounting,
    // and a hidden page may never come back, so wrap up on hide too (endSession just moves endedAt).
    const onHide = () => {
      writeFollowup(false);
      closeSession();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setDrone(null); // never keep droning from a background tab
        onHide();
      } else if (r.current.droneOn) setDrone(r.current.droneOn.hz, r.current.droneOn.level);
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
      writeFollowup(true);
      closeSession();
    };
  }, []);

  function play(question: Question, withContext: boolean) {
    const st = r.current;
    clearTimers();
    stopAll();
    audio();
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
    // replays are logged in tPlays; tAudioStart/End stay on the first presentation
    st.pres = notePlayback(st.pres, now, start, end);
    const heard = st.pres.tPlays.length > 1; // the target already sounded in an earlier playback
    setPhase(heard ? 'listening' : 'context');
    if (!heard) later(Math.max(0, start - now), () => st.phase === 'context' && setPhase('listening'));
    later(Math.max(0, end - now), () => st.phase === 'listening' && setPhase('answer'));
  }

  function next() {
    const st = r.current;
    if (st.asking) return; // the auto-advance timer, 다음 and Enter can all fire for one trial
    cancelAdvance();
    writeFollowup(true);
    const slot = st.schedule.next();
    const question = buildQuestion({
      exercise,
      s: settings.value,
      slot: st.exam ? examSlot(slot) : slot,
      model: st.model,
      index: st.index,
      prevRef: st.prevQ,
      prevTargetPc: st.prevTargetPc,
      prev: st.prevQ,
      retries: st.retries,
    });
    st.asking = true;
    st.contextPlayed = !!question.context;
    if (question.context) st.lastContext = question.context;
    st.prevQ = question;
    if (exercise === 'dictation') {
      st.droneOn = question.droneLevel ? { hz: question.tonicHz, level: question.droneLevel } : null;
      setDrone(st.droneOn?.hz ?? null, st.droneOn?.level ?? 0);
    }
    st.pres = noPresentation();
    st.tInputs = [];
    st.replays = 0;
    st.contextReplays = 0;
    st.aided = 0;
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    st.glitch = false;
    st.glitchInfo = null;
    st.tPresented = wall();
    setQ(question);
    setInputs([]);
    setMarks({});
    setResult(null);
    setOctOk(null);
    setCompared(false);
    play(question, !!question.context);
  }

  /** Target indices the user answers, in input order. */
  const askedOf = (question: Question) => question.target.map((_, i) => i).filter((i) => !question.unasked.includes(i));

  async function submit(question: Question, entered: number[]) {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    const tSubmit = wall();
    const asked = askedOf(question);
    const answer = question.target.map((_, i) => (asked.includes(i) ? entered[asked.indexOf(i)] : -1));
    const correct = question.target.map((t, i) => asked.includes(i) && pc(t) === answer[i]);
    // Octave mode: the first answer may sit in any octave block and anchors the rest; a note
    // is fully right when its degree is right and it is in the right octave from there.
    const base = 12 * Math.floor(question.target[0] / 12);
    const anchor = asked.includes(0) ? (st.blocks[0] ?? 0) : 0;
    const answerSemis = question.target.map((_, i) => (asked.includes(i) ? answer[i] + 12 * ((st.blocks[asked.indexOf(i)] ?? 0) - anchor) : null));
    const octaveOk = question.target.map((t, i) => correct[i] && (!question.octave || answerSemis[i] === t - base));
    const allCorrect = asked.every((i) => octaveOk[i]);
    const cmp = !st.exam && !allCorrect && (settings.value.autoCompare ?? true);
    const sessionId = (await st.sessionId)!;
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
      // the first-note hint shows slot 0's answer, so that note had no real choice
      hinted: exercise === 'dictation' && settings.value.dictation.firstHint && asked.includes(0) ? [0] : [],
      unasked: question.unasked,
      ...(question.octave ? { octaveMode: true, answerSemis, octaveOk } : {}),
      tPresented: st.tPresented,
      tAudioStart: st.pres.tAudioStart,
      tAudioEnd: st.pres.tAudioEnd,
      tPlays: st.pres.tPlays.filter((t) => t <= tSubmit), // a replay cut off by the answer never sounded
      tInputs: [...st.tInputs],
      tSubmit,
      rtMs: tSubmit - st.pres.tAudioEnd,
      sincePrevMs: st.lastSubmit === null ? null : tSubmit - st.lastSubmit,
      replays: st.replays,
      contextReplays: st.contextReplays,
      probes: 0, // listening after the answer goes into a followup record
      ...(st.aided ? { aided: st.aided } : {}),
      ...(cmp ? { autoCompared: true } : {}),
      ...(st.exam ? { exam: true } : {}),
      melodyKeyRank: question.melodyKeyRank,
      melodyAttempts: question.melodyAttempts,
      ...(st.glitch ? { glitch: true, glitchInfo: st.glitchInfo } : {}),
    };
    // save right away: from here the page can be closed at any moment
    const trialId = addTrial(rec);
    trialId.catch((e) => console.error('trial not saved', e));
    st.answered = { trialId, sessionId };
    st.last = { trialId, sessionId, rec, voided: false };
    st.history.push(rec);
    st.model.add(rec);
    st.answer = answer;
    st.answerSemis = question.octave ? answerSemis : [];
    // a missed degree comes back a few questions later in another key (not in an exam: its
    // questions are all random, and a re-ask would say which answer was wrong)
    const missed = asked.find((i) => !correct[i]);
    if (!st.exam && missed !== undefined) {
      const cond = exercise === 'single' ? { register: question.registerOctave, timbre: question.timbre } : {};
      st.retries.miss(question.mode, pc(question.target[missed]), st.index, cond);
    } else if (!st.exam && question.biasPattern?.startsWith('retry:') && !st.aided) {
      st.retries.pass(question.mode, +question.biasPattern.split(':')[2], st.index);
    }
    st.lastSubmit = tSubmit;
    st.index++;
    st.prevTargetPc = pc(question.target[question.target.length - 1]);
    const clean = allCorrect && !st.aided;
    setTally((t) => ({ n: t.n + 1, ok: t.ok + (clean ? 1 : 0), streak: clean ? t.streak + 1 : 0 }));
    setPhase('feedback');
    clearTimers();
    stopAll();
    if (st.exam) {
      // no marks, no sound, no buzz: the screen and the pause are the same whatever the answer.
      // `result` stays null, so none of the render paths that show correctness runs.
      if (settings.value.autoNext) advanceLater(EXAM_ADVANCE_MS);
      return;
    }
    setResult(correct);
    setOctOk(question.octave ? octaveOk : null);
    setCompared(cmp);
    if (!allCorrect) navigator.vibrate?.([25, 50, 25]);

    if (exercise === 'single') {
      const target = question.target[0];
      setMarks(allCorrect ? { [answer[0]]: 'good' } : { [answer[0]]: 'bad', [pc(target)]: 'reveal' });
      // right: the note resolving home. wrong: the note that was chosen, then the real one
      // resolving, so the two are heard side by side in the same key.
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
    } else if (allCorrect) {
      skyFlash();
      // a short tonic "landing" then move on
      playEvents([{ semi: 0, t: 0, dur: 0.8, vel: 0.5 }], question.tonicHz, question.timbre, { delay: 0.1 });
      if (settings.value.autoNext) advanceLater(1300);
    } else if (cmp) {
      // the line as answered, then the line as it was
      const mine = lineEvents(question, answerLine(question, answer));
      const real = lineEvents(question, question.target, mine.length + 0.5);
      playEvents([...mine.events, ...real.events], question.tonicHz, question.timbre, { delay: 0.2, sustainTimbre: 'pad' });
    }
  }

  /** The melody with the user's answers in place, each put in the octave nearest the real note. */
  const answerLine = (question: Question, answer: number[]) => {
    const st = r.current;
    const base = 12 * Math.floor(question.target[0] / 12);
    return question.target.map((t, i) => {
      if (answer[i] < 0) return t;
      const exact = question.octave ? st.answerSemis[i] : null; // octave mode: play it where it was put
      return exact !== null && exact !== undefined ? exact + base : nearest(answer[i], t);
    });
  };

  function pick(p: number, block = 0) {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // an audition would check the answer
      // audition any degree in the current key after answering (and stop the auto-advance)
      cancelAdvance();
      st.probes++;
      const oct = q.exercise === 'single' ? q.registerOctave : q.octave ? Math.floor(q.target[0] / 12) + block : 0;
      playEvents([{ semi: p + 12 * oct, t: 0, dur: 0.8, vel: 0.7 }], q.tonicHz, q.timbre, { delay: 0.01 });
      return;
    }
    if (st.phase !== 'listening' && st.phase !== 'answer') return; // nothing to answer before the target sounds
    st.tInputs.push(wall());
    navigator.vibrate?.(8);
    const nextInput = [...st.input, p];
    setInputs(nextInput, [...st.blocks, block]);
    if (nextInput.length >= askedOf(q).length) void submit(q, nextInput);
  }

  function undo() {
    const st = r.current;
    if (st.phase === 'feedback' || !st.input.length) return;
    st.tInputs.pop();
    setInputs(st.input.slice(0, -1), st.blocks.slice(0, -1));
  }

  function replay(withContext: boolean) {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // no listening after the answer in an exam
      // after answering, replays are for listening again; don't touch the timing record,
      // count them for the followup and stop the auto-advance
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
    if (withContext) st.contextReplays++;
    else st.replays++;
    play(q, withContext);
  }

  /**
   * Hint: the target once more, followed by its way home to the tonic. The direction a note
   * wants to move is the cue that separates the unstable ones (♯4 rises to 5, ♭6 and ♭2 fall).
   * The answer then no longer counts as a clean hit.
   */
  function hint() {
    const st = r.current;
    if (!q || st.exam || (st.phase !== 'listening' && st.phase !== 'answer')) return;
    st.aided++;
    const step = 0.34;
    const line = q.exercise === 'single' ? { events: [] as NoteEvent[], length: 0 } : lineEvents(q, q.target.slice(0, -1));
    const from = q.exercise === 'single' || q.target.length < 2 ? 0 : (q.target.length - 1) * q.noteIoi;
    const path = resolutionPath(q.target[q.target.length - 1], q.mode);
    const events = [...line.events];
    path.forEach((semi, i) => events.push({ semi, t: from + (i === 0 ? 0 : 0.5 + i * step), dur: i === 0 ? 0.75 : i === path.length - 1 ? 1.0 : step, vel: 0.65 }));
    playEvents(events, q.tonicHz, q.timbre, { delay: 0.08, sustainTimbre: 'pad' });
    setNotice('힌트: 음이 으뜸음으로 돌아가는 길까지 들려줘요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  /** Move on without answering: nothing is recorded for this question. */
  function skip() {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    clearTimers();
    stopAll();
    next();
  }

  const [notice, setNotice] = useState('');
  /** Withdraw the last answered trial (a mis-tap, an interruption). It stays in the log, marked. */
  function withdrawLast() {
    const st = r.current;
    const last = st.last;
    if (!last || last.voided) return;
    last.voided = true;
    last.trialId.then((id) => voidTrial(id, last.sessionId)).catch((e) => console.error('withdraw not saved', e));
    st.history = st.history.filter((t) => t !== last.rec);
    st.model = new WeaknessModel(st.history, 150, SELECTION_RECENCY);
    setTally((t) => ({ n: t.n - 1, ok: t.ok - (last.rec.allCorrect && !last.rec.aided ? 1 : 0), streak: 0 }));
    setNotice('방금 기록을 지웠어요. 통계와 출제에서 빠져요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  /** "The sound just broke up": tag the question (or the answered trial) so the log shows which notes do it. */
  function reportGlitch() {
    const st = r.current;
    const now = wall();
    const playing = st.phase === 'context' ? 'context' : st.phase === 'listening' ? 'question' : st.phase === 'feedback' ? 'feedback' : 'none';
    const glitchInfo = { ...audioDiag(), playing, phase: st.phase, at: now };
    if (st.asking) {
      st.glitch = true;
      st.glitchInfo = glitchInfo;
    } else if (st.last) {
      const last = st.last;
      last.trialId
        .then((trialId) => addFollowup({ trialId, sessionId: last.sessionId, probes: 0, postReplays: 0, postContextReplays: 0, tLeave: now, glitch: true, glitchInfo }))
        .catch((e) => console.error('report not saved', e));
    } else return;
    setNotice('소리 깨짐을 기록했어요');
    window.setTimeout(() => setNotice(''), 2500);
  }

  /** Dictation feedback: play the user's answer in the melody's own registers, or the melody. */
  function playLine(which: 'answer' | 'target') {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } = lineEvents(q, which === 'target' ? q.target : answerLine(q, st.answer));
    playEvents(events, q.tonicHz, q.timbre, { delay: 0.05, sustainTimbre: 'pad' });
  }

  async function quit() {
    clearTimers();
    cancelAdvance();
    stopAll();
    go('home');
  }

  // PC keyboard: 1–7 = the mode's scale degrees, Shift+n = the tone just above degree n
  // (major ♭2 ♭3 ♯4 ♭6 ♭7, minor ♭2 ♯3 ♯4 ♯6 ♯7), Space = replay, C = context, H = hint,
  // Backspace = undo, Enter = next / start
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
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, []);

  const title = exercise === 'single' ? '개별 음 맞추기' : '멜로딕 딕테이션';
  const acc = tally.n ? Math.round((100 * tally.ok) / tally.n) : 0;
  const hearing = phase === 'context' || phase === 'listening';
  const name = (semi: number) => labelFor(settings.value.label ?? 'degree', semi, (q?.mode ?? 'major') as Mode, q?.tonicPc ?? 0);
  const asked = q ? askedOf(q) : [];
  // octave mode: a note with the right name in the wrong octave is not a full answer
  const askedResult = result ? asked.map((i) => (octOk ? octOk[i] : result[i])) : null;
  const octMark = (rel: number) => (rel > 0 ? '▴'.repeat(rel) : rel < 0 ? '▾'.repeat(-rel) : '');
  const anchorBlock = asked.includes(0) ? (blocks[0] ?? 0) : 0;
  const exam = r.current.exam;
  const recorded = exam && phase === 'feedback'; // answered in an exam: nothing to show but the answer given

  return (
    <div class="page">
      <div class="hud">
        <button class="link" onClick={quit}>
          ← 끝내기
        </button>
        {exam ? (
          <span>
            <span class="exam-tag">시험</span> <b>{tally.n}</b> 문제
          </span>
        ) : (
          <span>
            <b>{tally.n}</b> 문제 · <b>{acc}%</b> · 연속 <b>{tally.streak}</b>
          </span>
        )}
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

      <div class="stage">
        {phase === 'loading' || phase === 'ready' ? (
          <>
            <h2>{title}</h2>
            <p class="muted small">
              매 문제마다 조성, 기준음 높이(±50센트), 음역, 음색이 바뀝니다.
              <br />
              조성 맥락을 듣고 {exercise === 'single' ? '마지막 음이' : '멜로디의 각 음이'} 몇 도인지 고르세요.
              <br />
              {exam
                ? '시험이에요. 정답도, 맞았는지도 알려 주지 않고 힌트도 없어요. 문제는 모두 랜덤으로 나와요.'
                : '긴가민가하면 찍지 말고 힌트를 쓰세요. 틀리면 고른 음과 정답을 이어서 들려줘요.'}
            </p>
            <button class="primary" disabled={phase === 'loading'} onClick={() => next()}>
              {phase === 'loading' ? '기록 불러오는 중…' : '첫 문제 듣기'}
            </button>
          </>
        ) : exercise === 'single' ? (
          <>
            <div class={`orb ${hearing ? 'listening' : ''} ${result ? (result[0] ? 'good' : 'bad') : ''}`}>
              {recorded ? '·' : result && q ? name(q.target[0]) : hearing ? '♪' : '?'}
            </div>
            <div class="feedback">
              {recorded
                ? `내 답 ${name(input[0])} · 기록했어요`
                : result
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
        ) : (
          <>
            <div class="slots">
              {q!.target.map((t, i) => {
                const k = asked.indexOf(i);
                const free = k < 0; // played but not asked for
                const filled = !free && k < input.length;
                const cls = free ? 'free' : result ? (octOk ? (octOk[i] ? 'good' : result[i] ? 'half' : 'bad') : result[i] ? 'good' : 'bad') : filled ? 'filled' : k === input.length ? 'cur' : '';
                const wrong = result && !free && (octOk ? !octOk[i] : !result[i]);
                return (
                  <div
                    class={`slot ${filled ? 'filled' : ''} ${cls}`}
                    onClick={() => {
                      if (!result) return;
                      cancelAdvance(); // listening again: no auto-advance
                      playEvents([{ semi: t, t: 0, dur: 0.8, vel: 0.7 }], q!.tonicHz, q!.timbre, { delay: 0.01 });
                    }}
                  >
                    <div>
                      {free ? (
                        <span class="muted">{result ? name(t) : '♪'}</span>
                      ) : filled ? (
                        <>
                          {name(input[k])}
                          {q!.octave && <span class="om">{octMark((blocks[k] ?? 0) - anchorBlock)}</span>}
                        </>
                      ) : i === 0 && settings.value.dictation.firstHint ? (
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
              })}
            </div>
            <div class="feedback">
              {recorded
                ? '기록했어요'
                : askedResult
                  ? askedResult.every(Boolean)
                    ? '모두 정답'
                    : `${askedResult.filter(Boolean).length} / ${askedResult.length} 정답 · 작은 금색이 정답${compared ? ' · 내 답 → 정답 순서로 들려요' : ''}`
                  : hearing
                    ? '듣는 중'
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
            {/* an exam has no listening after the answer and no hint */}
            {!recorded && <button onClick={() => replay(false)}>다시 듣기</button>}
            {!recorded && <button onClick={() => replay(true)}>맥락부터</button>}
            {phase !== 'feedback' && !exam && (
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
              {exercise === 'dictation' && (
                <button class="ghost" onClick={undo} disabled={!input.length}>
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
            disabled={phase === 'context' || recorded}
            octaves={q.octave ? [-1, 0, 1] : undefined}
            resetKey={q}
          />
        </>
      )}
    </div>
  );
}
