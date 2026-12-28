import { useEffect, useRef, useState } from 'preact/hooks';
import { go } from './App';
import { DegreePad, type PadMark } from './DegreePad';
import { PianoPad, type PianoMark } from './PianoPad';
import { MISS, TAP, buzz } from './buzz';
import { skyFlash } from './sky';
import { addStars, starsOf } from './stars';
import { rememberExercise, settings } from '../settings';
import { audio, audioDiag, playEvents, readyPiano, setDrone, stopAll, wallClock, setVolume } from '../audio/engine';
import { buildQuestion, noPresentation, notePlayback, opensKey, type Question } from '../session/question';
import { EXAM_ADVANCE_MS, EXAM_TELL_MS, examSlot } from '../session/exam';
import { UNSURE, heardAs } from '../session/heard';
import { KEYBOARD_KEYS, KEY_RUN, keyOf, semiOf } from '../session/keyboard';
import { SLIPS, countSlips } from '../session/rescue';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY, WeaknessModel, withHints } from '../adaptive/model';
import { addFollowup, addTrial, allTrials, db, endSession, startSession, voidTrial, type DegreeExercise, type TrialRec } from '../data/db';
import { loadVoices } from '../audio/strings';
import { type Mode, SCALES, labelFor, freqOf, pc, resolutionPath } from '../music/theory';
import type { NoteEvent, ContextPhrase } from '../music/context';

// 'context': the question is playing but its target has not sounded yet (context, drone lead)
type Phase = 'loading' | 'ready' | 'context' | 'listening' | 'answer' | 'feedback';

// same epoch clock as the session records; the performance clock stops while the phone sleeps
const wall = () => Date.now();

/** From telling how a note was heard to the next question, when that follows by itself. */
const TOLD_ADVANCE_MS = 900;

/** A melody line as the question plays it: spaced notes, and a soft tonic between them if asked. Null is a rest. */
function lineEvents(q: Question, semis: (number | null)[], from = 0): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = semis.flatMap((semi, i) =>
    semi === null ? [] : [{ semi, t: from + i * q.noteIoi, dur: i === semis.length - 1 ? q.noteDur * 1.6 : q.noteDur * 0.92, vel: 0.72 }],
  );
  if (q.gap === 'tonic') {
    // the tonic nearest the two notes it sits between, in the drone voice so it can't pass for a melody note
    for (let i = 0; i + 1 < semis.length; i++) {
      const [a, b] = [semis[i] ?? semis[i + 1], semis[i + 1] ?? semis[i]];
      if (a === null || b === null) continue;
      const tonic = 12 * Math.round((a + b) / 24);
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
  const [doLit, setDoLit] = useState(false); // keyboard: do glows while the key context plays
  const [lit, setLit] = useState<number | null>(null); // after the answer: the note sounding now (semitones from do)
  const [lost, setLost] = useState(false); // after the answer: the key seems to be gone (session/rescue.ts)
  const [octOk, setOctOk] = useState<boolean[] | null>(null); // octave mode: degree and octave both right
  const [felt, setFelt] = useState<number | null>(null); // after a single note: what it was heard as, if told (session/heard.ts)
  const [telling, setTelling] = useState(false); // 다르게 들렸어요 was pressed: the next button is that tone
  const [tally, setTally] = useState({ n: 0, ok: 0, streak: 0 });
  const [notice, setNotice] = useState('');

  const r = useRef({
    sessionId: null as Promise<number> | null,
    exam: !!settings.value.exam, // 시험 모드 (session/exam.ts): read once, so a session is all practice or all exam
    keys: !!settings.value[exercise].keys, // answered on the piano keyboard (session/keyboard.ts), for the whole session
    model: new WeaknessModel([], 150, SELECTION_RECENCY),
    schedule: new BlockSchedule(),
    retries: new RetryQueue(),
    index: 0,
    prevQ: null as Question | null,
    prevTargetPc: null as number | null,
    lastContext: null as ContextPhrase | null,
    contextPlayed: false,
    slips: 0, // misses in a row in this key (session/rescue.ts)
    slipsBefore: 0, // the same before the question just answered, and whether the key was heard with it
    heardKey: false,
    rescued: false, // this question came with its key's context again because of them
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
    felt: null as number | null, // what the note was heard as, told after the answer (null: nothing told)
    feltSaved: null as number | null, // the same as far as the followups written so far say
    lastSubmit: null as number | null,
    answered: null as { trialId: Promise<number>; sessionId: number } | null, // followup not written yet
    history: [] as TrialRec[], // what the weakness model is built from (this exercise, not withdrawn)
    last: null as { trialId: Promise<number>; sessionId: number; rec: TrialRec; voided: boolean } | null,
    timers: [] as number[], // phase timers of the current playback
    heard: false, // the target sounded before the playback now running
    lights: [] as number[], // timers of the keys or buttons lighting up with the sound
    advance: 0, // pending auto-advance to the next question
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
  const clearLights = () => {
    r.current.lights.forEach(clearTimeout);
    r.current.lights = [];
    setLit(null);
    setDoLit(false);
  };
  /**
   * Sound after the answer. Each note also lights its key, or since v0.14 its button on the
   * degree pad: which name or key goes with the sound of this moment is what is being learned.
   */
  const playAfter = (question: Question, events: NoteEvent[], opts: { delay: number; keep?: boolean }) => {
    clearLights();
    const res = playEvents(events, question.tonicHz, question.timbre, { ...opts, sustainTimbre: 'pad' });
    const now = wall();
    for (const e of events) {
      if (e.sustain) continue; // the soft tonic between melody notes is not part of the line
      const on = wallClock(res.start + e.t) - now;
      r.current.lights.push(window.setTimeout(() => setLit(e.semi), Math.max(0, on)));
      r.current.lights.push(window.setTimeout(() => setLit((x) => (x === e.semi ? null : x)), Math.max(0, on) + e.dur * 1000 - 30));
    }
    return res;
  };
  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 2500);
  };
  const advanceLater = (ms: number) => {
    cancelAdvance();
    r.current.advance = window.setTimeout(() => next(), ms);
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
    const told = st.felt !== st.feltSaved;
    if (!told && !st.probes && !st.postReplays && !st.postContextReplays) return;
    const f = {
      sessionId: a.sessionId,
      probes: st.probes,
      postReplays: st.postReplays,
      postContextReplays: st.postContextReplays,
      ...(told ? { felt: st.felt } : {}),
      tLeave: wall(),
    };
    // each followup row holds only the listening since the previous one
    st.feltSaved = st.felt;
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    a.trialId.then((trialId) => addFollowup({ trialId, ...f })).catch((e) => console.error('followup not saved', e));
  }

  const closeSession = () => void r.current.sessionId?.then((id) => endSession(id)).catch(() => {});

  useEffect(() => {
    setVolume(settings.value.volume);
    if (settings.value.timbres.includes('piano') || (r.current.keys && settings.value.keyboard.piano)) readyPiano();
    rememberExercise(exercise);
    // storage can be blocked (private mode, sandboxed frame); training still works without it
    r.current.sessionId = startSession(exercise, settings.value).catch(() => -1);
    void r.current.sessionId
      .then(async (id) => {
        if (id > 0) await db.sessions.update(id, { audio: audioDiag() });
      })
      .catch(() => {});
    let left = false;
    // the recorded voices are ready before the first question
    Promise.all([allTrials(), db.sessions.toArray().catch(() => []), loadVoices(settings.value.timbres)])
      .then(([ts, ss]) => {
        // pad and keyboard answers never mix: finding the key is a skill of its own
        r.current.history = withHints(ts, ss).filter((t) => t.exercise === exercise && !!t.keyboard === r.current.keys);
        r.current.model = new WeaknessModel(r.current.history, 150, SELECTION_RECENCY);
      })
      .catch(() => {})
      .finally(() => {
        if (left) return;
        setPhase('ready');
        // the page before the first question explains the exercise; who has done it this way before goes straight in
        if (r.current.history.some((t) => !!t.exam === r.current.exam)) next();
      });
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
      left = true;
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onHide);
      clearTimers();
      clearLights();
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
    clearLights();
    stopAll();
    audio();
    let delay = 0.12;
    const ctxPhrase = withContext ? (question.context ?? st.lastContext) : null;
    if (ctxPhrase) {
      playEvents(ctxPhrase.events, question.tonicHz, question.contextTimbre, { delay, sustainTimbre: 'pad' });
      delay += ctxPhrase.length + 0.3;
    }
    const { events, first, last } = questionEvents(question);
    // a question without a context needs the lead that wakes earbuds (keep skips it); up to v0.13 only the keyboard's had it
    const keep = !!ctxPhrase;
    const res = playEvents(events, question.tonicHz, question.timbre, { delay, keep, sustainTimbre: 'pad' });
    const now = wall();
    const start = wallClock(res.start + first);
    const end = wallClock(res.start + last);
    // replays are logged in tPlays; tAudioStart/End stay on the first presentation
    st.pres = notePlayback(st.pres, now, start, end);
    st.heard = st.pres.tPlays.length > 1; // the target already sounded in an earlier playback
    // keyboard: no answering while do glows, not even a note remembered from an earlier playback
    const heard = st.heard && !(st.keys && ctxPhrase);
    setPhase(heard ? 'listening' : 'context');
    if (!heard) later(Math.max(0, start - now), () => st.phase === 'context' && setPhase('listening'));
    later(Math.max(0, end - now), () => st.phase === 'listening' && setPhase('answer'));
    if (question.keyRun !== undefined) {
      // do goes dark a moment before the question, so the answer isn't counted up from it
      const dark = start - now - 1000 * first - 250;
      setDoLit(!!ctxPhrase && dark > 0);
      if (ctxPhrase) later(Math.max(0, dark), () => setDoLit(false));
    }
  }

  /** `cut`: a key's context that was skipped before it ended. `regain`: 맥락 듣고 다음 문제 was pressed. */
  function next(cut: ContextPhrase | null = null, regain = false) {
    const st = r.current;
    if (st.asking) return; // the auto-advance timer, 다음 and Enter can all fire for one trial
    cancelAdvance();
    writeFollowup(true);
    const slot = st.schedule.next();
    const again = !cut && !st.exam && st.slips >= SLIPS && (regain || settings.value.rescue) ? st.lastContext : null;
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
      cutContext: cut ?? again,
    });
    st.asking = true;
    st.contextPlayed = !!question.context;
    st.rescued = !!again && question.context === again; // a question that opens a new key has a context of its own
    if (st.rescued && !regain) flash('두 번 이어 틀려서 맥락을 다시 들려줘요');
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
    st.felt = null;
    st.feltSaved = null;
    st.tPresented = wall();
    setQ(question);
    setInputs([]);
    setMarks({});
    setResult(null);
    setOctOk(null);
    setCompared(false);
    setLost(false);
    setFelt(null);
    setTelling(false);
    play(question, !!question.context);
  }

  /** Target indices the user answers, in input order. */
  const askedOf = (question: Question) => question.target.map((_, i) => i).filter((i) => !question.unasked.includes(i));

  /** The key seems to be gone (session/rescue.ts) and goes on: asked once st.index is the next question's. */
  const keyLost = (question: Question) => {
    const st = r.current;
    return st.slips >= SLIPS && !!st.lastContext && !opensKey(settings.value, exercise, question, st.index);
  };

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
    // On the keyboard a key is a pitch, so nothing is anchored: every note has one right key.
    const keys = question.keyRun !== undefined;
    // A first note answered 모르겠음 stands in the middle block, where the first note usually is.
    const anchor = !keys && asked.includes(0) ? (st.blocks[0] ?? 0) : 0;
    const answerSemis = question.target.map((_, i) => (asked.includes(i) && answer[i] !== UNSURE ? answer[i] + 12 * ((st.blocks[asked.indexOf(i)] ?? 0) - anchor) : null));
    const octaveOk = question.target.map((t, i) => correct[i] && (!question.octave || answerSemis[i] === t - base));
    const allCorrect = asked.every((i) => octaveOk[i]);
    const named = asked.some((i) => answer[i] !== UNSURE); // something to set beside the right answer
    const cmp = !st.exam && !allCorrect && named && (settings.value.autoCompare ?? true);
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
      ...(keys ? { keyboard: true, keyRun: question.keyRun, answerSemis } : {}),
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
      ...(st.rescued ? { rescue: true } : {}),
      ...(st.exam ? { exam: true } : {}),
      melodyKeyRank: question.melodyKeyRank,
      melodyAttempts: question.melodyAttempts,
    };
    // save right away: from here the page can be closed at any moment
    const trialId = addTrial(rec);
    trialId.catch((e) => console.error('trial not saved', e));
    st.answered = { trialId, sessionId };
    st.last = { trialId, sessionId, rec, voided: false };
    st.history.push(rec);
    addStars(starsOf(rec));
    st.model.add(rec);
    st.answer = answer;
    st.answerSemis = question.octave || keys ? answerSemis : [];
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
    st.slipsBefore = st.slips;
    st.heardKey = st.contextPlayed || st.contextReplays > 0;
    st.slips = countSlips(st.slipsBefore, st.heardKey, asked.map((i) => correct[i]));
    const clean = allCorrect && !st.aided;
    setTally((t) => ({ n: t.n + 1, ok: t.ok + (clean ? 1 : 0), streak: clean ? t.streak + 1 : 0 }));
    setPhase('feedback');
    clearTimers();
    clearLights();
    stopAll();
    if (st.exam) {
      // no marks, no sound, no buzz: the screen and the pause are the same whatever the answer.
      // `result` stays null, so none of the render paths that show correctness runs.
      if (settings.value.autoNext) advanceLater(exercise === 'single' ? EXAM_TELL_MS : EXAM_ADVANCE_MS);
      return;
    }
    setResult(correct);
    setOctOk(question.octave ? octaveOk : null);
    setCompared(cmp);
    setLost(keyLost(question));
    if (asked.some((i) => answer[i] !== UNSURE && !octaveOk[i])) buzz(MISS);

    if (exercise === 'single') {
      const target = question.target[0];
      const pressed = keys ? answerLine(question, answer)[0] : null; // the key, in semitones from do
      setMarks(allCorrect ? { [answer[0]]: 'good' } : { ...(named ? { [answer[0]]: 'bad' as const } : {}), [pc(target)]: 'reveal' });
      // right, or 모르겠음: the note resolving home. wrong: the note that was chosen beside the real one,
      // then the real one resolving, so the two are heard next to each other in the same key.
      const path = resolutionPath(target, question.mode);
      const step = 0.34;
      const events: NoteEvent[] = [];
      let t = 0;
      const both = cmp || (pressed !== null && pressed !== target); // a pressed key is always heard, also one in another octave
      if (pressed !== null && both) {
        // the key just pressed sounds first, as on a piano
        events.push({ semi: pressed, t, dur: 0.7, vel: 0.6 });
        t += 1.0;
      } else if (both) {
        // On the pad the real note comes first (since v0.14). In the log, more than half of the
        // misses were left behind before it sounded: the next question was called for after 0.6 s,
        // and the chosen note alone took one second. Now even a quick 다음 has heard the answer.
        events.push({ semi: target, t, dur: 0.42, vel: 0.6 }, { semi: nearest(answer[0], target), t: 0.5, dur: 0.45, vel: 0.6 });
        t += 1.05;
      }
      path.forEach((semi, i) => {
        const hold = both && i === 0;
        events.push({ semi, t, dur: i === path.length - 1 ? 1.0 : hold ? 0.7 : step, vel: 0.6 });
        t += hold ? 0.85 : step;
      });
      const res = playAfter(question, events, { delay: keys ? 0.02 : 0.15 });
      if (allCorrect) {
        skyFlash();
        if (settings.value.autoNext) advanceLater((res.end - audio().currentTime) * 1000 + 250);
      }
    } else if (allCorrect) {
      skyFlash();
      // a short tonic "landing" then move on (on the keyboard, the do next to where the line ended)
      const home = keys ? nearest(0, question.target[question.target.length - 1]) : 0;
      playAfter(question, [{ semi: home, t: 0, dur: 0.8, vel: 0.5 }], { delay: 0.1 });
      if (settings.value.autoNext) advanceLater(1300);
    } else if (cmp) {
      // the line as answered, then the line as it was
      const mine = lineEvents(question, answerLine(question, answer));
      const real = lineEvents(question, question.target, mine.length + 0.5);
      playAfter(question, [...mine.events, ...real.events], { delay: 0.2 });
    } else if (!named && (settings.value.autoCompare ?? true)) {
      // nothing but 모르겠음: there is no line of theirs to hear, only the real one
      playAfter(question, lineEvents(question, question.target).events, { delay: 0.2 });
    }
  }

  /** The melody with the user's answers in place, each put in the octave nearest the real note. A rest (null) for 모르겠음. */
  const answerLine = (question: Question, answer: number[]): (number | null)[] => {
    const st = r.current;
    const base = 12 * Math.floor(question.target[0] / 12);
    return question.target.map((t, i) => {
      if (answer[i] === UNSURE) return null;
      if (answer[i] < 0) return t; // not asked
      const exact = st.answerSemis[i]; // octave mode and keyboard: play it where it was put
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
      const oct = q.keyRun !== undefined || q.octave ? Math.floor(q.target[0] / 12) + block : q.exercise === 'single' ? q.registerOctave : 0;
      playAfter(q, [{ semi: p + 12 * oct, t: 0, dur: 0.8, vel: 0.7 }], { delay: 0.01 });
      return;
    }
    enter(p, block);
  }

  /** The answer to the next note asked: a pitch class, or UNSURE. */
  function enter(p: number, block = 0) {
    const st = r.current;
    if (!q || (st.phase !== 'listening' && st.phase !== 'answer')) return; // nothing to answer before the target sounds
    st.tInputs.push(wall());
    buzz(TAP);
    const nextInput = [...st.input, p];
    setInputs(nextInput, [...st.blocks, block]);
    // the keys of a line are silent until it is answered (session/keyboard.ts says why)
    if (nextInput.length >= askedOf(q).length) void submit(q, nextInput);
  }

  /** 다르게 들렸어요: the next button names the tone. */
  function tell() {
    cancelAdvance();
    setTelling(true);
  }

  /** What the single note just answered was heard as: a tone, or UNSURE; null takes it back (session/heard.ts). */
  function report(tone: number | null) {
    const st = r.current;
    const last = st.last;
    if (!q || st.phase !== 'feedback' || !last || last.voided) return;
    cancelAdvance();
    buzz(TAP);
    st.felt = tone; // saved with the followup
    setFelt(tone);
    setTelling(false);
    // the stored trial stays as it was answered; this copy is what the next questions are chosen from
    const rec: TrialRec = { ...last.rec };
    if (tone === null) delete rec.felt;
    else rec.felt = tone;
    st.history = st.history.map((t) => (t === last.rec ? rec : t));
    last.rec = rec;
    st.model = new WeaknessModel(st.history, 150, SELECTION_RECENCY);
    const p = pc(q.target[0]);
    const heard = heardAs(rec, 0) === p;
    st.slips = countSlips(st.slipsBefore, st.heardKey, [heard]);
    if (!st.exam) {
      if (rec.correct[0] && !heard) st.retries.miss(q.mode, p, st.index - 1, { register: q.registerOctave, timbre: q.timbre });
      setLost(keyLost(q));
    }
    flash(tone === null ? '들린 음 기록을 지웠어요' : `기록했어요${!st.exam && rec.correct[0] && !heard ? '. 곧 다시 물어볼게요' : ''}`);
    if (settings.value.autoNext && (st.exam || rec.allCorrect)) advanceLater(st.exam ? EXAM_ADVANCE_MS : TOLD_ADVANCE_MS);
  }

  /** A key of the piano keyboard (0 = C3) as a degree and an octave, counted from the do at or under the first target note. */
  function pickKey(key: number) {
    if (!q) return;
    const semi = semiOf(key, q.tonicPc);
    pick(pc(semi), Math.floor(semi / 12) - Math.floor(q.target[0] / 12));
  }

  function undo() {
    const st = r.current;
    if (st.phase === 'feedback' || !st.input.length) return;
    st.tInputs.pop();
    setInputs(st.input.slice(0, -1), st.blocks.slice(0, -1));
  }

  /** Keyboard: the context that opens a key is playing and the question hasn't sounded yet. */
  const cutShort = () => r.current.keys && r.current.phase === 'context' && !r.current.heard && !!q?.context;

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
      const res = playAfter(q, events, { delay, keep: !!c });
      if (c && st.keys) {
        setDoLit(true);
        st.lights.push(window.setTimeout(() => setDoLit(false), Math.max(0, wallClock(res.start) - wall() - 250)));
      }
      return;
    }
    // keyboard: a key's context plays once, so asking for the note again doesn't cut it off
    if (cutShort()) withContext = true;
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
    flash('힌트: 음이 으뜸음으로 돌아가는 길까지 들려줘요');
  }

  /** Move on without answering: nothing is recorded for this question. */
  function skip() {
    const st = r.current;
    if (!st.asking) return;
    const context = cutShort() ? q!.context : null; // goes with the next question instead
    st.asking = false;
    clearTimers();
    stopAll();
    next(context);
  }

  /** Withdraw the last answered trial (a mis-tap, an interruption). It stays in the log, marked. */
  function withdrawLast() {
    const st = r.current;
    const last = st.last;
    if (!last || last.voided) return;
    last.voided = true;
    setTelling(false);
    addStars(-starsOf(last.rec));
    last.trialId.then((id) => voidTrial(id, last.sessionId)).catch((e) => console.error('withdraw not saved', e));
    st.history = st.history.filter((t) => t !== last.rec);
    st.model = new WeaknessModel(st.history, 150, SELECTION_RECENCY);
    setTally((t) => ({ n: t.n - 1, ok: t.ok - (last.rec.allCorrect && !last.rec.aided ? 1 : 0), streak: 0 }));
    flash('방금 기록을 지웠어요. 통계와 출제에서 빠져요');
  }

  /** Dictation feedback: play the user's answer in the melody's own registers, or the melody. */
  function playLine(which: 'answer' | 'target') {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    cancelAdvance();
    st.probes++;
    const { events } = lineEvents(q, which === 'target' ? q.target : answerLine(q, st.answer));
    playAfter(q, events, { delay: 0.05 });
  }

  async function quit() {
    clearTimers();
    cancelAdvance();
    stopAll();
    go('home');
  }

  // PC keyboard: 1–7 = the mode's scale degrees, Shift+n = the tone just above degree n
  // (major ♭2 ♭3 ♯4 ♭6 ♭7, minor ♭2 ♯3 ♯4 ♯6 ♯7), 0 = 모르겠음, Space = replay, C = context,
  // H = hint, Backspace = undo, Enter = next / start
  const typed = useRef<(e: KeyboardEvent) => void>(() => {});
  typed.current = (e: KeyboardEvent) => {
    const scale = SCALES[q?.mode ?? 'major'];
    const digit = /^Digit([1-7])$/.exec(e.code);
    if (digit) {
      if (r.current.keys && !telling) return; // the digits name degrees, which the piano keyboard keeps to itself
      const n = +digit[1];
      const raised = scale[n - 1] + 1;
      const p = e.shiftKey ? (raised < 12 && !scale.includes(raised) ? raised : undefined) : scale[n - 1];
      if (p !== undefined) telling ? report(p) : pick(p);
    } else if (e.code === 'Digit0') enter(UNSURE);
    else if (e.code === 'Space') replay(false);
    else if (e.code === 'KeyC') replay(true);
    else if (e.code === 'KeyH') hint();
    else if (e.code === 'Backspace') undo();
    else if (e.code === 'Enter') {
      if (r.current.phase === 'ready' || r.current.phase === 'feedback') next();
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => typed.current(e);
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, []);

  const exam = r.current.exam;
  const title = exercise === 'single' ? '개별 음 맞추기' : '멜로딕 딕테이션';
  const acc = tally.n ? Math.round((100 * tally.ok) / tally.n) : 0;
  const hearing = phase === 'context' || phase === 'listening';
  const name = (semi: number) => labelFor(settings.value.label ?? 'degree', semi, (q?.mode ?? 'major') as Mode, q?.tonicPc ?? 0);
  const asked = q ? askedOf(q) : [];
  const keys = r.current.keys;
  // what shows on the piano keyboard: do during the context; after the answer, the keys that
  // were right or wrong and the one sounding now, with their names
  const pianoMarks = new Map<number, PianoMark>();
  let sounding: number | null = null;
  if (keys && q) {
    const put = (semi: number, cls: PianoMark['cls'], label = true) => pianoMarks.set(keyOf(semi, q.tonicPc), { cls, name: label ? name(semi) : undefined });
    if (doLit) for (let o = -12; o <= 36; o += 12) put(o, 'do', false);
    if (phase === 'feedback' && exercise === 'single' && input.length) {
      const mine = input[0] === UNSURE ? null : input[0] + 12 * (Math.floor(q.target[0] / 12) + (blocks[0] ?? 0));
      const ok = octOk ? octOk[0] : result?.[0];
      if (result && !ok) put(q.target[0], 'reveal');
      if (mine !== null && result) put(mine, ok ? 'good' : result[0] ? 'half' : 'bad');
      if (mine !== null && exam) put(mine, 'mine', false);
    }
    // the keys of a line are silent, so the last one pressed shows (after an exam all of them): a slip can be seen and undone
    if (exercise === 'dictation')
      input.forEach((p, k) => p !== UNSURE && (phase === 'feedback' ? exam : k === input.length - 1) && put(p + 12 * (Math.floor(q.target[0] / 12) + (blocks[k] ?? 0)), 'mine', false));
    if (result && lit !== null) {
      sounding = keyOf(lit, q.tonicPc);
      if (!pianoMarks.has(sounding)) put(lit, 'lit');
    }
    if (sounding !== null && (sounding < 0 || sounding >= KEYBOARD_KEYS)) sounding = null;
  }
  // octave mode: a note with the right name in the wrong octave is not a full answer
  const askedResult = result ? asked.map((i) => (octOk ? octOk[i] : result[i])) : null;
  const octMark = (rel: number) => (rel > 0 ? '▴'.repeat(rel) : rel < 0 ? '▾'.repeat(-rel) : '');
  const anchorBlock = !keys && asked.includes(0) ? (blocks[0] ?? 0) : 0;
  const recorded = exam && phase === 'feedback'; // answered in an exam: nothing to show but the answer given
  const unsure = exercise === 'single' && input[0] === UNSURE;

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
        <div class="spread small note-row">
          <span class="muted">{notice}</span>
          {r.current.last && !r.current.last.voided && (
            <button class="link" onClick={withdrawLast}>
              방금 기록 지우기
            </button>
          )}
        </div>
      ) : null}

      <div class="stage">
        {phase === 'loading' ? (
          <p class="muted">기록 불러오는 중…</p>
        ) : phase === 'ready' ? (
          <>
            <h2>{title}</h2>
            <p class="muted small">
              {keys ? (
                <>
                  조 하나를 {KEY_RUN}문제씩, 같은 음색으로 이어서 풀어요.
                  <br />
                  조성 맥락이 나올 때 do 건반이 빛나요. {exercise === 'single' ? '마지막 음을' : '멜로디를 순서대로'} 건반에서 누르세요.
                  {exercise === 'dictation' ? ' 답을 넣는 동안 건반은 소리가 나지 않아요.' : !exam && ' 처음 누른 건반이 답이에요.'}
                </>
              ) : (
                <>
                  조성, 기준음 높이(±50센트), 음역, 음색이 계속 바뀌어요.
                  <br />
                  조성 맥락을 듣고 {exercise === 'single' ? '마지막 음이' : '멜로디의 각 음이'} 몇 도인지 고르세요.
                </>
              )}
              <br />
              {exam
                ? '시험이에요. 정답도, 맞았는지도 알려 주지 않고 힌트도 없어요. 문제는 모두 랜덤으로 나와요. 확신이 없으면 찍지 말고 모르겠음을 누르세요.'
                : `문제로 나오지 않는 음도 누를 수 있으니 들린 대로 답하세요. 확신이 없으면 찍지 말고 힌트나 모르겠음을 쓰세요. 틀리면 ${exercise === 'dictation' ? '내 답과 정답을' : keys ? '고른 음과 정답을' : '정답과 고른 음을'} 이어서 들려줘요.`}
            </p>
            <button class="primary" onClick={() => next()}>
              첫 문제 듣기
            </button>
          </>
        ) : exercise === 'single' ? (
          <>
            {telling && keys ? (
              // the piano keeps its place below; here the tones have their names, which its keys never show before an answer
              <>
                <div key="ask" class="feedback">
                  어떤 음으로 들렸나요?
                </div>
                <div key="tones" class="heard-as">
                  <DegreePad mode={q!.mode} tonicPc={q!.tonicPc} onPick={report} />
                </div>
              </>
            ) : (
              <>
                <div key="orb" class={`orb ${hearing ? 'listening' : ''} ${result ? ((octOk ? octOk[0] : result[0]) ? 'good' : unsure ? 'unsure' : 'bad') : ''}`}>
                  {recorded ? '·' : result && q ? name(q.target[0]) : hearing ? '♪' : '?'}
                </div>
                <div key="say" class="feedback">
                  {telling
                    ? '어떤 음으로 들렸나요?'
                    : recorded
                      ? unsure
                        ? '모르겠음으로 기록했어요'
                        : keys
                          ? '기록했어요'
                          : `내 답 ${name(input[0])} · 기록했어요`
                      : result
                        ? result[0]
                          ? octOk && !octOk[0]
                            ? `${name(q!.target[0])} 맞아요. 옥타브만 달라요`
                            : '정답'
                          : unsure
                            ? `정답은 ${name(q!.target[0])}. 정답 → 해결 순서로 들려요`
                            : compared
                              ? `정답은 ${name(q!.target[0])}. ${keys ? '고른 음 → 정답' : '정답 → 고른 음'} → 해결 순서로 들려요`
                              : `정답은 ${name(q!.target[0])}였어요. ${keys ? '건반' : '버튼'}을 눌러 비교해 보세요`
                        : hearing
                          ? '듣는 중'
                          : keys
                            ? '어느 건반일까요?'
                            : '몇 도일까요?'}
                </div>
              </>
            )}
            {/* how it was heard, whatever was pressed (session/heard.ts). The row is always there, so the orb does not move */}
            <div class="row told">
              {telling ? (
                <button class="chip" onClick={() => setTelling(false)}>
                  닫기
                </button>
              ) : phase === 'feedback' && !unsure && !r.current.last?.voided ? (
                <>
                  <button class={`chip ${felt !== null && felt !== UNSURE ? 'on' : ''}`} onClick={() => (felt !== null && felt !== UNSURE ? report(null) : tell())}>
                    {felt !== null && felt !== UNSURE ? `들린 음: ${name(felt)}` : '다르게 들렸어요'}
                  </button>
                  <button class={`chip ${felt === UNSURE ? 'on' : ''}`} onClick={() => report(felt === UNSURE ? null : UNSURE)}>
                    확신이 없었어요
                  </button>
                </>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div class="slots">
              {q!.target.map((t, i) => {
                const k = asked.indexOf(i);
                const free = k < 0; // played but not asked for
                const filled = !free && k < input.length;
                const blank = filled && input[k] === UNSURE;
                const cls = free ? 'free' : result && blank ? 'unsure' : result ? (octOk ? (octOk[i] ? 'good' : result[i] ? 'half' : 'bad') : result[i] ? 'good' : 'bad') : filled ? 'filled' : k === input.length ? 'cur' : '';
                const wrong = result && !free && (octOk ? !octOk[i] : !result[i]);
                return (
                  <div
                    class={`slot ${filled ? 'filled' : ''} ${cls}`}
                    onClick={() => {
                      if (!result) return;
                      cancelAdvance(); // listening again: no auto-advance
                      playAfter(q!, [{ semi: t, t: 0, dur: 0.8, vel: 0.7 }], { delay: 0.01 });
                    }}
                  >
                    <div>
                      {free ? (
                        <span class="muted">{result ? name(t) : '♪'}</span>
                      ) : blank ? (
                        '?'
                      ) : filled && keys && !result ? (
                        '●' // no degree names before the answer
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
                      ? q!.octave && !keys
                        ? '마지막 음만 답하세요 (첫 음이 가운데 옥타브)'
                        : '마지막 음만 답하세요'
                      : keys
                        ? '순서대로 누르세요 (건반을 좌우로 넘겨요)'
                        : q!.octave
                        ? '순서대로, 옥타브까지 입력하세요 (버튼을 좌우로 넘겨요)'
                        : '순서대로 입력하세요'}
            </div>
            {askedResult && !askedResult.every(Boolean) && (
              <div class="row">
                {input.some((p) => p !== UNSURE) && <button onClick={() => playLine('answer')}>내 답 듣기</button>}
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
          {/* one row in every phase, so that 다음 is always in the same place under the thumb */}
          {phase === 'feedback' ? (
            lost && settings.value.rescue ? (
              <div class="caption">두 번 이어 틀려서, 다음 문제 앞에 맥락을 다시 들려줘요</div>
            ) : lost ? (
              <div class="controls minor">
                <button class="ghost" onClick={() => next(null, true)}>
                  조를 놓친 것 같으면: 맥락 듣고 다음 문제
                </button>
              </div>
            ) : (
              <div class="caption">{telling && !keys ? '들린 음을 아래에서 고르세요' : exam ? '' : `${keys ? '건반' : '버튼'}을 누르면 이 조에서 그 음이 들려요`}</div>
            )
          ) : (
            <div class="controls minor">
              {exercise === 'dictation' && (
                <button class="ghost" onClick={undo} disabled={!input.length}>
                  지우기
                </button>
              )}
              <button class="ghost" onClick={skip}>
                건너뛰기
              </button>
              <button class="reply" onClick={() => enter(UNSURE)} disabled={phase === 'context'}>
                모르겠음
              </button>
            </div>
          )}
          {keys ? (
            <PianoPad onKey={pickKey} marks={pianoMarks} disabled={phase === 'context' || recorded} show={sounding} question={q} />
          ) : (
          <DegreePad
            mode={q.mode}
            tonicPc={q.tonicPc}
            onPick={telling ? report : pick}
            marks={marks}
            disabled={phase === 'context' || (recorded && !telling)}
            octaves={q.octave ? [-1, 0, 1] : undefined}
            resetKey={q}
            lit={lit === null ? null : { pc: pc(lit), oct: Math.floor(lit / 12) - Math.floor(q.target[0] / 12) }}
          />
          )}
        </>
      )}
    </div>
  );
}
