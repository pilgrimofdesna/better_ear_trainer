import { useEffect, useRef, useState } from 'preact/hooks';
import { go } from './App';
import { MISS, TAP, buzz } from './buzz';
import { skyFlash } from './sky';
import { addStars, starsOf } from './stars';
import { rememberExercise, settings } from '../settings';
import { audio, audioDiag, playEvents, readyPiano, setVolume, stopAll, wallClock } from '../audio/engine';
import { forChords, loadVoices } from '../audio/strings';
import { BlockSchedule, SELECTION_RECENCY } from '../adaptive/model';
import { ChordModel } from '../adaptive/chord';
import { buildChordQuestion, type ChordQuestion } from '../session/chordQuestion';
import { noPresentation, notePlayback } from '../session/question';
import { EXAM_ADVANCE_MS, examSlot } from '../session/exam';
import { addFollowup, addTrial, allChordTrials, db, endSession, startSession, voidTrial, type ChordTrialRec } from '../data/db';
import { freqOf } from '../music/theory';
import {
  type ChordAnswer,
  type ChordReply,
  type Quality,
  CHORD_NAMES,
  PULL_NAMES,
  QUALITIES,
  answerButtons,
  chordEvents,
  describeChord,
  formula,
  inversionsOf,
  qualitiesOf,
  resolutionOf,
  separateEvents,
  soundOf,
  voicing,
} from '../music/chords';

// 'cue': a new chord is on its way but has not sounded yet
type Phase = 'loading' | 'ready' | 'cue' | 'listening' | 'answer' | 'feedback';

// same epoch clock as the session records; the performance clock stops while the phone sleeps
const wall = () => Date.now();

// A new chord starts this long after 다음, 건너뛰기 or the auto-advance, so it never lands on
// the tail of the feedback sound or on a finger still coming off the screen.
const LEAD = 0.4;
// A pad tap counts as an answer only from this long after the chord is complete: anything
// earlier was aimed at the previous question (or at nothing) and would be logged as a guess.
const ANSWER_GUARD_MS = 300;
const HINT_GUARD_MS = 600;
// after a right answer: the confirming roll, this pause, then the next chord's lead
const ADVANCE_PAUSE_MS = 700;

/** The chord `quality` on the question's root and register, in its inversion where that chord has one. */
function notesOn(question: ChordQuestion, quality: Quality): { notes: number[]; inversion: number } {
  const inversion = inversionsOf(quality, question.splitSus).includes(question.inversion) ? question.inversion : 0;
  return { notes: voicing(quality, inversion).map((n) => n + 12 * question.registerOctave), inversion };
}

const describe = (quality: Quality, inversion: number) => {
  const d = describeChord(quality, inversion);
  return `${d.name}${d.position ? ` · ${d.position}` : ''} = ${d.detail}`;
};

export function ChordTrainer() {
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [q, setQ] = useState<ChordQuestion | null>(null);
  const [picked, setPicked] = useState<ChordReply | null>(null);
  const [result, setResult] = useState<boolean | null>(null);
  const [compared, setCompared] = useState<Quality | null>(null); // the chord played as "what you chose"
  const [hinted, setHinted] = useState(false);
  const [heard, setHeard] = useState(''); // what was played last after the answer
  const [tally, setTally] = useState({ n: 0, ok: 0, streak: 0 });
  const [notice, setNotice] = useState('');

  const r = useRef({
    sessionId: null as Promise<number> | null,
    exam: !!settings.value.exam, // 시험 모드 (session/exam.ts): read once, so a session is all practice or all exam
    model: new ChordModel([], SELECTION_RECENCY),
    schedule: new BlockSchedule(),
    index: 0,
    prevQ: null as ChordQuestion | null,
    asking: false, // a question is out and not answered yet
    tPresented: 0,
    pres: noPresentation(),
    answerFrom: 0, // epoch ms from which a pad tap is an answer
    hintFrom: 0,
    replays: 0,
    aided: 0, // hint button uses before the answer
    // listening after the answer, saved later as a followup of the trial
    probes: 0,
    postReplays: 0,
    postSpreads: 0,
    postResolves: 0,
    susTurn: null as Quality | null, // which sus the merged button plays next
    lastSubmit: null as number | null,
    answered: null as { trialId: Promise<number>; sessionId: number } | null, // followup not written yet
    history: [] as ChordTrialRec[], // what the weakness model is built from (not withdrawn)
    last: null as { trialId: Promise<number>; sessionId: number; rec: ChordTrialRec; voided: boolean } | null,
    timers: [] as number[], // phase timers of the current playback
    advance: 0, // pending auto-advance to the next question
    // handlers read this, not the render's copy, so a tap landing before a re-render
    // (right after 다음 or the auto-advance) can't act on the previous question's state
    phase: 'loading' as Phase,
  });

  const setPhase = (p: Phase) => {
    r.current.phase = p;
    setPhaseState(p);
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
  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 2500);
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
    if (!st.probes && !st.postReplays && !st.postSpreads && !st.postResolves) return;
    const f = {
      sessionId: a.sessionId,
      probes: st.probes,
      postReplays: st.postReplays,
      postContextReplays: 0,
      ...(st.postSpreads ? { postSpreads: st.postSpreads } : {}),
      ...(st.postResolves ? { postResolves: st.postResolves } : {}),
      tLeave: wall(),
    };
    // each followup row holds only the listening since the previous one
    st.probes = 0;
    st.postReplays = 0;
    st.postSpreads = 0;
    st.postResolves = 0;
    a.trialId.then((trialId) => addFollowup({ trialId, ...f })).catch((e) => console.error('followup not saved', e));
  }

  const closeSession = () => void r.current.sessionId?.then((id) => endSession(id)).catch(() => {});

  useEffect(() => {
    setVolume(settings.value.volume);
    if (settings.value.timbres.includes('piano')) readyPiano();
    rememberExercise('chord');
    // storage can be blocked (private mode, sandboxed frame); training still works without it
    r.current.sessionId = startSession('chord', settings.value).catch(() => -1);
    void r.current.sessionId
      .then(async (id) => {
        if (id > 0) await db.sessions.update(id, { audio: audioDiag() });
      })
      .catch(() => {});
    let left = false;
    // the recorded voices are ready before the first question
    Promise.all([allChordTrials(), loadVoices(forChords(settings.value.timbres))])
      .then(([ts]) => {
        r.current.history = ts;
        r.current.model = new ChordModel(ts, SELECTION_RECENCY);
      })
      .catch(() => {})
      .finally(() => {
        if (left) return;
        setPhase('ready');
        // the page before the first question explains the exercise; who has done it this way before goes straight in
        if (r.current.history.some((t) => !!t.exam === r.current.exam)) next();
      });
    // The back gesture, swiping the app away or a tab discard leave without unmounting, and a
    // hidden page may never come back, so wrap up on hide too (endSession just moves endedAt).
    const onHide = () => {
      writeFollowup(false);
      closeSession();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    addEventListener('pagehide', onHide);
    return () => {
      left = true;
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onHide);
      clearTimers();
      cancelAdvance();
      stopAll();
      writeFollowup(true);
      closeSession();
    };
  }, []);

  /** Sound the question's chord `lead` seconds from now and time the phases to it. */
  function play(question: ChordQuestion, lead: number) {
    const st = r.current;
    clearTimers();
    stopAll();
    audio();
    const { events, full, length } = chordEvents(question.notes, { play: question.play, dur: question.dur, step: question.rollStep });
    const res = playEvents(events, question.refHz, question.timbre, { delay: lead });
    const now = wall();
    const start = wallClock(res.start);
    const end = wallClock(res.start + length);
    // replays are logged in tPlays; tAudioStart/End stay on the first presentation
    st.pres = notePlayback(st.pres, now, start, end);
    const again = st.pres.tPlays.length > 1; // the chord already sounded in an earlier playback
    if (!again) {
      st.answerFrom = wallClock(res.start + full) + ANSWER_GUARD_MS;
      st.hintFrom = start + HINT_GUARD_MS;
    }
    setPhase(again ? 'listening' : 'cue');
    if (!again) later(Math.max(0, start - now), () => st.phase === 'cue' && setPhase('listening'));
    later(Math.max(0, end - now), () => st.phase === 'listening' && setPhase('answer'));
  }

  function next() {
    const st = r.current;
    if (st.asking) return; // the auto-advance timer, 다음 and Enter can all fire for one trial
    cancelAdvance();
    writeFollowup(true);
    const slot = st.schedule.next();
    const question = buildChordQuestion({ s: settings.value, slot: st.exam ? examSlot(slot) : slot, model: st.model, prev: st.prevQ });
    st.asking = true;
    st.prevQ = question;
    st.pres = noPresentation();
    st.replays = 0;
    st.aided = 0;
    st.probes = 0;
    st.postReplays = 0;
    st.postSpreads = 0;
    st.postResolves = 0;
    st.susTurn = null;
    st.tPresented = wall();
    setQ(question);
    setPicked(null);
    setResult(null);
    setCompared(null);
    setHinted(false);
    setHeard('');
    play(question, LEAD);
  }

  /** The chord spread out: rolled and held, or one note at a time if the question was already rolled. */
  function spread(question: ChordQuestion, delay: number) {
    const { events } =
      question.play === 'arp' ? separateEvents(question.notes) : chordEvents(question.notes, { play: 'arp', dur: 1.2 });
    playEvents(events, question.refHz, question.timbre, { delay });
  }

  /** The chord letting go: struck, then every voice moves to where it pulls (music/chords.ts, resolutionOf). */
  function resolveEvents(question: ChordQuestion, from: number) {
    const to = resolutionOf(question.quality, question.inversion);
    if (!to) return [];
    const at = to.map((n) => n + 12 * question.registerOctave);
    return [
      ...chordEvents(question.notes, { play: 'block', dur: 0.8, from }).events,
      ...chordEvents([...new Set(at)], { play: 'block', dur: 1.3, from: from + 0.85 }).events,
    ];
  }

  async function submit(question: ChordQuestion, answer: ChordReply) {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    const tSubmit = wall();
    const correct = answer === question.answerKey;
    const unsure = answer === 'unsure'; // 모르겠음 (session/heard.ts): no chord of theirs to set beside the right one
    const cmp = !st.exam && !correct && !unsure && (settings.value.autoCompare ?? true);
    const sessionId = (await st.sessionId)!;
    const rec: ChordTrialRec = {
      sessionId,
      exercise: 'chord',
      task: 'quality',
      index: st.index,
      qualityPool: question.qualityPool,
      choices: question.choices,
      splitSus: question.splitSus,
      rootPc: question.rootPc,
      detuneCents: question.detuneCents,
      refHz: question.refHz,
      registerOctave: question.registerOctave,
      timbre: question.timbre,
      play: question.play,
      ...(question.play === 'arp' ? { rollStep: question.rollStep } : {}),
      dur: question.dur,
      quality: question.quality,
      inversion: question.inversion,
      notes: question.notes,
      notesHz: question.notes.map((n) => freqOf(question.refHz, n)),
      selection: question.slot.selection,
      blockPos: question.slot.blockPos,
      pairPos: question.slot.pairPos,
      biasPattern: question.biasPattern,
      ...(question.biasLevel ? { biasLevel: question.biasLevel } : {}),
      patterns: question.patterns,
      answerKey: question.answerKey,
      answer,
      correct,
      tPresented: st.tPresented,
      tAudioStart: st.pres.tAudioStart,
      tAudioEnd: st.pres.tAudioEnd,
      tPlays: st.pres.tPlays.filter((t) => t <= tSubmit), // a replay cut off by the answer never sounded
      tSubmit,
      rtMs: tSubmit - st.pres.tAudioEnd,
      sincePrevMs: st.lastSubmit === null ? null : tSubmit - st.lastSubmit,
      replays: st.replays,
      ...(st.aided ? { aided: st.aided } : {}),
      ...(cmp ? { autoCompared: true } : {}),
      ...(st.exam ? { exam: true } : {}),
    };
    // save right away: from here the page can be closed at any moment
    const trialId = addTrial(rec);
    trialId.catch((e) => console.error('trial not saved', e));
    st.answered = { trialId, sessionId };
    st.last = { trialId, sessionId, rec, voided: false };
    st.history.push(rec);
    addStars(starsOf(rec));
    st.model.add(rec);
    st.lastSubmit = tSubmit;
    st.index++;
    const clean = correct && !st.aided;
    // what the pick sounds like on this root: a merged sus plays the sus nearer to the real chord
    const chosen = unsure ? question.quality : soundOf(answer, question.quality, question.qualityPool);
    setPicked(answer);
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
    setCompared(cmp ? chosen : null);
    setHinted(st.aided > 0);
    if (!correct && !unsure) buzz(MISS);

    if (correct) {
      // the chord once more, rolled quickly upward, then on to the next
      skyFlash();
      const roll = chordEvents(question.notes, { play: 'arp', dur: 0.7, step: 0.16 });
      const res = playEvents(roll.events, question.refHz, question.timbre, { delay: 0.15 });
      if (settings.value.autoNext) advanceLater((res.end - audio().currentTime) * 1000 + ADVANCE_PAUSE_MS);
      return;
    }
    // wrong: the real chord, the one that was chosen (if any), then the real one rolled, all on the same
    // root so only the quality differs. The real one comes first since v0.14: half of the misses
    // were left behind within 1.5 s, before or just as it sounded. A chord that pulls somewhere
    // is heard letting go at the end.
    const events = [];
    let t = 0;
    if (cmp) {
      events.push(...chordEvents(question.notes, { play: 'block', dur: 0.75, from: t }).events);
      t += 0.9;
      events.push(...chordEvents(notesOn(question, chosen).notes, { play: 'block', dur: 0.75, from: t }).events);
      t += 1.0;
    }
    const roll = chordEvents(question.notes, { play: 'arp', dur: 0.8, step: 0.2, from: t });
    events.push(...roll.events, ...resolveEvents(question, roll.length + 0.15));
    playEvents(events, question.refHz, question.timbre, { delay: 0.15 });
  }

  function pick(a: ChordAnswer) {
    const st = r.current;
    if (!q || !q.choices.includes(a)) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // an audition would check the answer
      // audition any chord on the question's root after answering (and stop the auto-advance)
      cancelAdvance();
      st.probes++;
      let quality: Quality;
      if (a === 'sus') {
        // the merged button plays sus4 and sus2 in turn, starting with the one that sounded
        // or the one nearer to the real chord
        const both = qualitiesOf('sus', q.qualityPool);
        quality = st.susTurn && both.includes(st.susTurn) ? st.susTurn : soundOf('sus', q.quality, q.qualityPool);
        st.susTurn = both.find((x) => x !== quality) ?? quality;
      } else quality = a;
      const { notes, inversion } = notesOn(q, quality);
      const { events } = chordEvents(notes, { play: q.play, dur: 1.0, step: q.rollStep });
      playEvents(events, q.refHz, q.timbre, { delay: 0.01 });
      setHeard(describe(quality, inversion));
      return;
    }
    enter(a);
  }

  /** The answer: a chord, or 모르겠음. */
  function enter(a: ChordReply) {
    const st = r.current;
    // nothing to answer before the chord has sounded
    if (!q || (st.phase !== 'listening' && st.phase !== 'answer') || wall() < st.answerFrom) return;
    buzz(TAP);
    void submit(q, a);
  }

  function replay() {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // no listening after the answer in an exam
      // after answering, replays are for listening again; don't touch the timing record,
      // count them for the followup and stop the auto-advance
      cancelAdvance();
      st.postReplays++;
      const { events } = chordEvents(q.notes, { play: q.play, dur: q.dur, step: q.rollStep });
      playEvents(events, q.refHz, q.timbre, { delay: 0.1 });
      setHeard(describe(q.quality, q.inversion));
      return;
    }
    if (st.phase !== 'listening' && st.phase !== 'answer') return; // not heard yet
    st.replays++;
    play(q, 0.12);
  }

  /**
   * Hint: the chord spread out so each note can be picked out. The answer then no longer
   * counts as a clean hit.
   */
  function hint() {
    const st = r.current;
    if (!q || st.exam || (st.phase !== 'listening' && st.phase !== 'answer') || wall() < st.hintFrom) return;
    st.aided++;
    spread(q, 0.08);
    flash('힌트: 한 음씩 펼쳐 들려줘요. 맞혀도 정답으로 세지 않아요');
  }

  /** After the answer the spread-out chord is free. */
  function spreadAgain() {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    cancelAdvance();
    st.postSpreads++;
    spread(q, 0.08);
    setHeard(describe(q.quality, q.inversion));
  }

  function resolveAgain() {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    const events = resolveEvents(q, 0);
    if (!events.length) return;
    cancelAdvance();
    st.postResolves++;
    playEvents(events, q.refHz, q.timbre, { delay: 0.08 });
    setHeard(`${describeChord(q.quality, q.inversion).name}: ${PULL_NAMES[q.quality]}`);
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

  /** Withdraw the last answered trial (a mis-tap, an interruption). It stays in the log, marked. */
  function withdrawLast() {
    const st = r.current;
    const last = st.last;
    if (!last || last.voided) return;
    last.voided = true;
    addStars(-starsOf(last.rec));
    last.trialId.then((id) => voidTrial(id, last.sessionId)).catch((e) => console.error('withdraw not saved', e));
    st.history = st.history.filter((t) => t !== last.rec);
    st.model = new ChordModel(st.history, SELECTION_RECENCY);
    setTally((t) => ({ n: t.n - 1, ok: t.ok - (last.rec.correct && !last.rec.aided ? 1 : 0), streak: 0 }));
    flash('방금 기록을 지웠어요. 통계와 출제에서 빠져요');
  }

  function quit() {
    clearTimers();
    cancelAdvance();
    stopAll();
    go('home');
  }

  // The buttons keep their places whatever chords are switched on: a chord that is off
  // leaves an empty slot, so the others never move under the thumb.
  const split = q?.splitSus ?? settings.value.chord.splitSus;
  const slots = answerButtons(QUALITIES, split);

  // PC keyboard: 1–5 (1–6 with sus4 and sus2 apart) = the buttons from the left, 0 = 모르겠음,
  // Space = replay, H = hint, Enter = next / start
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const digit = /^Digit([1-6])$/.exec(e.code);
    if (digit) {
      const a = slots[+digit[1] - 1];
      if (a) pick(a);
    } else if (e.code === 'Digit0') enter('unsure');
    else if (e.code === 'Space') replay();
    else if (e.code === 'KeyH') hint();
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

  const s = settings.value;
  const acc = tally.n ? Math.round((100 * tally.ok) / tally.n) : 0;
  const hearing = phase === 'cue' || phase === 'listening';
  const done = phase === 'feedback' && result !== null && q !== null;
  const real = q ? describeChord(q.quality, q.inversion) : null;
  const small = (a: ChordAnswer) => (a === 'sus' ? 'sus4·sus2' : formula(a).replace(/ /g, ''));
  const mark = (a: ChordAnswer) => {
    if (!done) return '';
    if (a === picked) return result ? 'good' : 'bad';
    return a === q!.answerKey ? 'reveal' : '';
  };
  const susInPlay = qualitiesOf('sus', s.chord.qualities).length === 2;
  const exam = r.current.exam;
  const recorded = exam && phase === 'feedback'; // answered in an exam: nothing to show but the answer given
  const unsure = picked === 'unsure';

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
            <h2>코드 성질 맞추기</h2>
            <p class="muted small">
              매 문제마다 근음 높이{s.detune ? '(±50센트)' : ''}, 음역, 음색이 바뀝니다.
              <br />
              조성 맥락 없이 코드 하나만 울려요. 어떤 코드인지 고르세요.
              {susInPlay && (s.chord.splitSus ? ' sus4와 sus2는 따로 답해요.' : ' sus4와 sus2는 둘 다 sus로 답해요.')}
              <br />
              {exam ? (
                '시험이에요. 정답도, 맞았는지도 알려 주지 않고 힌트도 없어요. 문제는 모두 랜덤으로 나와요. 확신이 없으면 찍지 말고 모르겠음을 누르세요.'
              ) : (
                <>
                  확신이 없으면 찍지 말고 힌트나 모르겠음을 쓰세요.{(s.autoCompare ?? true) && ' 틀리면 정답과 고른 코드를 이어서 들려줘요.'}
                </>
              )}
            </p>
            <button class="primary" onClick={() => next()}>
              첫 문제 듣기
            </button>
          </>
        ) : (
          <>
            <div class={`orb ${hearing ? 'listening' : ''} ${done ? (result ? 'good' : unsure ? 'unsure' : 'bad') : ''}`}>{recorded ? '·' : done ? real!.name : hearing ? '♪' : '?'}</div>
            {/* three fixed lines, so the orb stays put between listening and feedback */}
            <div class="feedback lines">
              {recorded ? (
                <div>{picked === 'unsure' ? '모르겠음으로 기록했어요' : picked ? `내 답 ${CHORD_NAMES[picked]} · 기록했어요` : '기록했어요'}</div>
              ) : done ? (
                <>
                  <div class={result ? '' : 'answer'}>
                    {result ? `정답${hinted ? ' (힌트 사용)' : ''}` : `정답은 ${real!.name}`}
                    {real!.position ? ` · ${real!.position}` : ''}
                  </div>
                  <div class="sub">{real!.detail}</div>
                  {!result && (
                    <div class="sub">
                      {compared
                        ? `정답 → 고른 ${picked === 'sus' ? `sus(${CHORD_NAMES[compared]})` : CHORD_NAMES[compared]} → 펼친 정답${PULL_NAMES[q!.quality] ? ' → 풀림' : ''} 순서로 들려요`
                        : unsure
                          ? `펼친 정답${PULL_NAMES[q!.quality] ? ' → 풀림' : ''} 순서로 들려요`
                          : '아래 버튼을 눌러 비교해 보세요'}
                    </div>
                  )}
                </>
              ) : (
                <div>{hearing ? '듣는 중' : '어떤 코드일까요?'}</div>
              )}
            </div>
          </>
        )}
      </div>

      {q && phase !== 'ready' && (
        <>
          <div class="controls">
            {/* an exam has no listening after the answer and no hint */}
            {!recorded && (
              <button class={phase === 'feedback' ? '' : 'wide'} onClick={replay}>
                다시 듣기
              </button>
            )}
            {phase === 'feedback' ? (
              <>
                {!exam && <button onClick={spreadAgain}>펼쳐 듣기</button>}
                {!exam && (
                  <button onClick={resolveAgain} disabled={!PULL_NAMES[q.quality]}>
                    풀림 듣기
                  </button>
                )}
                <button class="primary" onClick={() => next()}>
                  다음
                </button>
              </>
            ) : (
              !exam && <button onClick={hint}>힌트</button>
            )}
          </div>
          {phase === 'feedback' ? (
            <div class="caption">{exam ? '' : heard ? `♪ ${heard}` : '버튼을 누르면 같은 근음으로 그 코드가 들려요'}</div>
          ) : (
            <div class="controls minor">
              <button class="ghost" onClick={skip}>
                건너뛰기
              </button>
              <button class="reply" onClick={() => enter('unsure')} disabled={phase === 'cue'}>
                모르겠음
              </button>
            </div>
          )}
          <div class={`pad flat chords ${slots.length > 5 ? 'six' : ''}`} style={{ '--n': String(slots.length) }}>
            {slots.map((a) =>
              q.choices.includes(a) ? (
                <button
                  key={a}
                  class={`deg ${mark(a)}`}
                  style={recorded ? { opacity: '0.45' } : undefined}
                  aria-disabled={recorded}
                  aria-label={CHORD_NAMES[a]}
                  // fire on touch-down for accurate response times
                  onPointerDown={(e) => {
                    e.preventDefault();
                    pick(a);
                  }}
                >
                  <span>{CHORD_NAMES[a]}</span>
                  {(s.smallLabel ?? 'movable0') !== 'none' && <span class="sol">{small(a)}</span>}
                </button>
              ) : (
                <div key={a} class="deg off" aria-hidden="true" />
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
