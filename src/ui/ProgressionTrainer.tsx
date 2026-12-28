// 화음 진행 듣기 (since v0.14): a few chords in a held key, answered by their function.
// music/progression.ts says why the exercise exists and what it asks, music/unfold.ts what
// 풀어 듣기 plays, StarChart.tsx how it is drawn. The session, log and timing rules are those of the
// other two trainers.
import { useEffect, useRef, useState } from 'preact/hooks';
import { useSignal, type ReadonlySignal } from '@preact/signals';
import { go } from './App';
import { DARK, StarChart, type Light } from './StarChart';
import { MISS, TAP, buzz } from './buzz';
import { skyFlash } from './sky';
import { addStars, starsOf } from './stars';
import { rememberExercise, settings } from '../settings';
import { audio, audioDiag, playEvents, readyPiano, setVolume, stopAll, wallClock } from '../audio/engine';
import { loadVoices } from '../audio/strings';
import { BlockSchedule, RetryQueue, SELECTION_RECENCY } from '../adaptive/model';
import { ProgressionModel, progressionOk } from '../adaptive/progression';
import { PROGRESSION_RUN, buildProgressionQuestion, type ProgressionQuestion } from '../session/progressionQuestion';
import { bassScene, chordScene, chordsScene, unfoldScene, type Scene, type Score } from '../session/progressionScenes';
import { noPresentation, notePlayback } from '../session/question';
import { EXAM_ADVANCE_MS, examSlot } from '../session/exam';
import { UNSURE } from '../session/heard';
import { SLIPS, countSlips } from '../session/rescue';
import { addFollowup, addTrial, allProgressionTrials, db, endSession, startSession, voidTrial, type ProgressionTrialRec } from '../data/db';
import { type Mode, labelFor } from '../music/theory';
import type { ContextPhrase } from '../music/context';
import { FUNCTIONS, bassEvents, columnOf, familyOf, functionOf, numeralOf, progressionEvents } from '../music/progression';
import type { Texture } from '../music/unfold';

// 'cue': the key's context or the lead is sounding, no chord yet
type Phase = 'loading' | 'ready' | 'cue' | 'listening' | 'answer' | 'feedback';

const wall = () => Date.now();

const LEAD = 0.4; // as in the chord trainer: clear of the feedback sound and of the finger
// A chord can be answered from this long after it began: an earlier tap was aimed at something else.
const ANSWER_GUARD_MS = 200;
const ADVANCE_PAUSE_MS = 500;
const COMPARE_STEP = 1; // seconds per chord when the answer and the real chords are compared

const keyName = (mode: Mode, tonicPc: number) => `${labelFor('note', 0, mode, tonicPc)}${mode === 'major' ? '장조' : '단조'}`;

export function ProgressionTrainer() {
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [q, setQ] = useState<ProgressionQuestion | null>(null);
  const [input, setInputState] = useState<number[]>([]);
  const [begun, setBegunState] = useState(0); // chords that can be answered: they have begun to sound
  const [sounding, setSounding] = useState(-1); // before the answer: the chord sounding now
  const [result, setResult] = useState<boolean[] | null>(null);
  const [hinted, setHinted] = useState(false);
  const [lost, setLost] = useState(false); // after the answer: the key seems to be gone (session/rescue.ts)
  const [score, setScore] = useState<Score | null>(null); // the chart after the answer
  const [said, setSaid] = useState(''); // what is playing after the answer
  const [tally, setTally] = useState({ n: 0, ok: 0, streak: 0 });
  const [notice, setNotice] = useState('');
  const light = useSignal<Light>(DARK); // changes with every note: only the chart and the pad follow it

  const r = useRef({
    sessionId: null as Promise<number> | null,
    exam: !!settings.value.exam, // read once, so a session is all practice or all exam
    model: new ProgressionModel([], SELECTION_RECENCY),
    schedule: new BlockSchedule(),
    retries: new RetryQueue(),
    index: 0,
    prevQ: null as ProgressionQuestion | null,
    lastContext: null as ContextPhrase | null, // the key's own, for 맥락부터
    contextPlayed: false,
    slips: 0, // misses in a row in this key (session/rescue.ts)
    rescued: false, // this question came with its key's context again because of them
    asking: false,
    tPresented: 0,
    pres: noPresentation(),
    tInputs: [] as number[],
    replays: 0,
    contextReplays: 0,
    aided: 0,
    // listening after the answer, saved later as a followup of the trial
    probes: 0,
    postReplays: 0,
    postContextReplays: 0,
    postSpreads: 0,
    postBass: 0,
    near: [] as readonly number[], // the last chord heard after the answer: the next one tried lies near it
    texture: (Math.random() < 0.5 ? 'broken' : 'duet') as Texture, // the two take turns
    lastSubmit: null as number | null,
    answered: null as { trialId: Promise<number>; sessionId: number } | null,
    history: [] as ProgressionTrialRec[],
    last: null as { trialId: Promise<number>; sessionId: number; rec: ProgressionTrialRec; voided: boolean } | null,
    timers: [] as number[],
    advance: 0,
    // handlers read these, not the render's copies, so a tap landing before a re-render
    // can't act on the previous question's state
    phase: 'loading' as Phase,
    input: [] as number[],
    begun: 0,
  });

  const setPhase = (p: Phase) => {
    r.current.phase = p;
    setPhaseState(p);
  };
  const setInput = (xs: number[]) => {
    r.current.input = xs;
    setInputState(xs);
  };
  const setBegun = (n: number) => {
    r.current.begun = n;
    setBegunState(n);
  };
  const later = (ms: number, fn: () => void) => r.current.timers.push(window.setTimeout(fn, Math.max(0, ms)));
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
    r.current.advance = window.setTimeout(() => next(), ms);
  };
  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 2500);
  };

  /** Log what was listened to after answering; `final` closes the trial (see the other trainers). */
  function writeFollowup(final: boolean) {
    const st = r.current;
    const a = st.answered;
    if (!a) return;
    if (final) st.answered = null;
    if (!st.probes && !st.postReplays && !st.postContextReplays && !st.postSpreads && !st.postBass) return;
    const f = {
      sessionId: a.sessionId,
      probes: st.probes,
      postReplays: st.postReplays,
      postContextReplays: st.postContextReplays,
      ...(st.postSpreads ? { postSpreads: st.postSpreads } : {}),
      ...(st.postBass ? { postBass: st.postBass } : {}),
      tLeave: wall(),
    };
    st.probes = 0;
    st.postReplays = 0;
    st.postContextReplays = 0;
    st.postSpreads = 0;
    st.postBass = 0;
    a.trialId.then((trialId) => addFollowup({ trialId, ...f })).catch((e) => console.error('followup not saved', e));
  }

  const closeSession = () => void r.current.sessionId?.then((id) => endSession(id)).catch(() => {});

  useEffect(() => {
    setVolume(settings.value.volume);
    readyPiano();
    rememberExercise('progression');
    // storage can be blocked (private mode, sandboxed frame); training still works without it
    r.current.sessionId = startSession('progression', settings.value).catch(() => -1);
    void r.current.sessionId
      .then(async (id) => {
        if (id > 0) await db.sessions.update(id, { audio: audioDiag() });
      })
      .catch(() => {});
    let left = false;
    // the recorded voices are ready before the first question
    Promise.all([allProgressionTrials(), loadVoices(settings.value.progression.sound === 'strings' ? ['strings'] : [])])
      .then(([ts]) => {
        r.current.history = ts;
        r.current.model = new ProgressionModel(ts, SELECTION_RECENCY);
      })
      .catch(() => {})
      .finally(() => {
        if (left) return;
        setPhase('ready');
        // the page before the first question explains the exercise; who has done it this way before goes straight in
        if (r.current.history.some((t) => !!t.exam === r.current.exam)) next();
      });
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

  /** Sound the question, the key's context before it if asked, and time the phases to it. */
  function play(question: ProgressionQuestion, withContext: boolean) {
    const st = r.current;
    clearTimers();
    stopAll();
    audio();
    setSounding(-1);
    const phrase = withContext ? (question.context ?? st.lastContext) : null;
    let delay = st.pres.tPlays.length ? 0.12 : LEAD;
    if (phrase) {
      playEvents(phrase.events, question.tonicHz, question.contextTimbre, { delay, sustainTimbre: 'pad' });
      delay += phrase.length + 0.35;
    }
    const { events, length } = progressionEvents(question.voiced, question.step);
    const res = playEvents(events, question.tonicHz, question.timbre, { delay, keep: !!phrase });
    const now = wall();
    const start = wallClock(res.start);
    const end = wallClock(res.start + length);
    // replays are logged in tPlays; tAudioStart/End stay on the first presentation
    st.pres = notePlayback(st.pres, now, start, end);
    setPhase(st.pres.tPlays.length > 1 ? 'listening' : 'cue');
    question.roots.forEach((_, i) => {
      const at = wallClock(res.start + i * question.step) - now;
      later(at, () => {
        setSounding(i);
        if (st.phase === 'cue') setPhase('listening');
      });
      later(at + ANSWER_GUARD_MS, () => st.begun < i + 1 && setBegun(i + 1));
    });
    later(end - now, () => {
      setSounding(-1);
      if (st.phase === 'listening') setPhase('answer');
    });
  }

  /** `cut`: the key's context, skipped before it ended. `regain`: 맥락 듣고 다음 문제 was pressed. */
  function next(cut: ContextPhrase | null = null, regain = false) {
    const st = r.current;
    if (st.asking) return; // the auto-advance timer, 다음 and Enter can all fire for one trial
    cancelAdvance();
    writeFollowup(true);
    const slot = st.schedule.next();
    const again = !cut && !st.exam && st.slips >= SLIPS && (regain || settings.value.rescue) ? st.lastContext : null;
    const question = buildProgressionQuestion({
      s: settings.value,
      slot: st.exam ? examSlot(slot) : slot,
      model: st.model,
      index: st.index,
      prev: st.prevQ,
      retries: st.retries,
      cutContext: cut ?? again,
    });
    st.asking = true;
    st.prevQ = question;
    st.contextPlayed = !!question.context;
    st.rescued = !!again && question.context === again; // a question that opens a new key has a context of its own
    if (question.context) st.lastContext = question.context;
    st.pres = noPresentation();
    st.tInputs = [];
    st.replays = 0;
    st.contextReplays = 0;
    st.aided = 0;
    st.near = question.voiced[question.voiced.length - 1];
    st.tPresented = wall();
    light.value = DARK;
    setQ(question);
    setInput([]);
    setBegun(0);
    setResult(null);
    setHinted(false);
    setLost(false);
    setScore(null);
    setSaid('');
    play(question, !!question.context);
  }

  /** Play scenes one after the other with their pictures. Returns how long it takes, in ms. */
  function show(question: ProgressionQuestion, scenes: Scene[], delay: number): number {
    clearTimers();
    let at = delay;
    let last = 0;
    scenes.forEach((sc, k) => {
      const { start } = playEvents(sc.events, question.tonicHz, sc.sound, { delay: at, keep: k > 0 });
      const now = wall();
      const ms = (t: number) => wallClock(start + t) - now;
      const begin = () => {
        light.value = DARK;
        setScore(sc.score);
        setSaid(sc.say);
      };
      if (k) later(ms(-0.1), begin);
      else begin();
      sc.score.chords.forEach((c, i) => later(ms(c.from), () => (light.value = { ...light.value, chord: i })));
      sc.score.stars.forEach((s, i) => {
        later(ms(s.t), () => (light.value = { ...light.value, stars: [...light.value.stars, i], upto: i }));
        later(ms(s.t + s.dur), () => (light.value = { ...light.value, stars: light.value.stars.filter((x) => x !== i) }));
      });
      last = ms(sc.length);
      later(last, () => (light.value = { ...light.value, chord: -1, stars: [] }));
      at += sc.length + 0.25;
    });
    return last;
  }

  /** Listening after the answer: it stops the auto-advance and cuts off what is playing. */
  function listen(question: ProgressionQuestion, scene: Scene) {
    cancelAdvance();
    stopAll();
    show(question, [scene], 0.06);
  }

  const nameIn = (question: ProgressionQuestion) => (semi: number) => labelFor(settings.value.label ?? 'degree', semi, question.mode, question.tonicPc);
  const unpack = (question: ProgressionQuestion) => {
    const st = r.current;
    const scene = unfoldScene(question, st.texture, nameIn(question));
    st.texture = st.texture === 'duet' ? 'broken' : 'duet';
    return scene;
  };

  async function submit(question: ProgressionQuestion, answer: number[]) {
    const st = r.current;
    if (!st.asking) return;
    st.asking = false;
    const tSubmit = wall();
    const correct = answer.map((a, i) => a === question.roots[i]);
    const allCorrect = correct.every(Boolean);
    const named = answer.some((a) => a !== UNSURE); // a chord of theirs to set beside the right ones (session/heard.ts)
    const cmp = !st.exam && !allCorrect && named && (settings.value.autoCompare ?? true);
    const unfolds = !st.exam && allCorrect && settings.value.progression.unfold;
    const sessionId = (await st.sessionId)!;
    const rec: ProgressionTrialRec = {
      sessionId,
      exercise: 'progression',
      task: 'function',
      index: st.index,
      mode: question.mode,
      pool: question.pool,
      contextPlayed: st.contextPlayed,
      ...(st.contextPlayed && question.context ? { contextKind: question.context.kind, contextLabel: question.context.label } : {}),
      keyRun: question.keyRun,
      tonicPc: question.tonicPc,
      detuneCents: question.detuneCents,
      tonicHz: question.tonicHz,
      timbre: question.timbre,
      contextTimbre: question.contextTimbre,
      step: question.step,
      roots: question.roots,
      qualities: question.roots.map((x) => functionOf(question.mode, x).quality),
      voiced: question.voiced,
      selection: question.slot.selection,
      blockPos: question.slot.blockPos,
      pairPos: question.slot.pairPos,
      ...(question.biasPattern ? { biasPattern: question.biasPattern } : {}),
      ...(question.biasLevel ? { biasLevel: question.biasLevel } : {}),
      patterns: question.patterns,
      answer,
      correct,
      allCorrect,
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
      ...(st.aided ? { aided: st.aided } : {}),
      ...(cmp ? { autoCompared: true } : {}),
      ...(unfolds ? { autoUnfolded: st.texture } : {}),
      ...(st.rescued ? { rescue: true } : {}),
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
    // a missed chord comes back a few questions later (not in an exam, where that would tell)
    const missed = correct.indexOf(false);
    if (!st.exam && missed >= 0) st.retries.miss(question.mode, question.roots[missed], st.index);
    else if (!st.exam && question.biasPattern?.startsWith('retry:') && !st.aided) st.retries.pass(question.mode, +question.biasPattern.split(':')[2], st.index);
    st.lastSubmit = tSubmit;
    st.slips = countSlips(st.slips, st.contextPlayed || st.contextReplays > 0, correct);
    st.index++;
    const clean = allCorrect && !st.aided;
    setTally((t) => ({ n: t.n + 1, ok: t.ok + (clean ? 1 : 0), streak: clean ? t.streak + 1 : 0 }));
    setPhase('feedback');
    setSounding(-1);
    clearTimers();
    stopAll();
    if (st.exam) {
      // the same screen and the same pause whatever the answer: `result` and `score` stay null
      if (settings.value.autoNext) advanceLater(EXAM_ADVANCE_MS);
      return;
    }
    setResult(correct);
    setHinted(st.aided > 0);
    setLost(st.slips >= SLIPS && question.keyRun + 1 < PROGRESSION_RUN);
    if (allCorrect) {
      skyFlash();
      let wait = 700;
      if (unfolds) wait = show(question, [unpack(question)], 0.3);
      else setScore(chordsScene(question, '').score);
      if (settings.value.autoNext) advanceLater(wait + ADVANCE_PAUSE_MS);
      return;
    }
    if (answer.some((a, i) => a !== UNSURE && !correct[i])) buzz(MISS);
    // the line as answered, then as it was: in the key, so that each chord is heard doing its work
    const real = chordsScene(question, '♪ 정답', { step: COMPARE_STEP });
    if (cmp) show(question, [chordsScene(question, '♪ 내 답', { answer, step: COMPARE_STEP }), real], 0.25);
    else if (!named && (settings.value.autoCompare ?? true)) show(question, [real], 0.25);
    else setScore(chordsScene(question, '').score);
  }

  function pick(root: number) {
    const st = r.current;
    if (!q || !q.pool.includes(root)) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // an audition would check the answer
      st.probes++;
      const scene = chordScene(q, root, st.near);
      st.near = scene.score.chords[0].notes;
      listen(q, scene);
      return;
    }
    enter(root);
  }

  /** The answer to the next chord: its root, or UNSURE. */
  function enter(root: number) {
    const st = r.current;
    if (!q || (st.phase !== 'listening' && st.phase !== 'answer')) return;
    if (st.input.length >= st.begun) return; // the chord to answer has not sounded yet
    st.tInputs.push(wall());
    buzz(TAP);
    const xs = [...st.input, root];
    setInput(xs);
    if (xs.length >= q.roots.length) void submit(q, xs);
  }

  function undo() {
    const st = r.current;
    if (st.phase === 'feedback' || !st.input.length) return;
    st.tInputs.pop();
    setInput(st.input.slice(0, -1));
  }

  /** The context that opens a key is playing and no chord has sounded yet. */
  const cutShort = () => r.current.phase === 'cue' && !!q?.context;

  function replay(withContext: boolean) {
    const st = r.current;
    if (!q) return;
    if (st.phase === 'feedback') {
      if (st.exam) return; // no listening after the answer in an exam
      if (!withContext) {
        st.postReplays++;
        listen(q, chordsScene(q, '♪ 정답'));
      }
      return;
    }
    // a key's context plays once, so asking for the chords again doesn't cut it off
    if (cutShort()) withContext = true;
    if (withContext) st.contextReplays++;
    else st.replays++;
    play(q, withContext);
  }

  /** Hint: the bass line alone. The chords then no longer count as clean hits. */
  function hint() {
    const st = r.current;
    if (!q || st.exam || (st.phase !== 'listening' && st.phase !== 'answer')) return;
    st.aided++;
    const { events } = bassEvents(q.voiced, 0.8 * q.step);
    // the first presentation is over with this: every chord may be answered from now on
    clearTimers();
    setSounding(-1);
    setBegun(q.roots.length);
    setPhase('answer');
    const { start } = playEvents(events, q.tonicHz, q.timbre, { delay: 0.08 });
    const now = wall();
    events.forEach((e, i) => later(wallClock(start + e.t) - now, () => setSounding(i)));
    later(wallClock(start + events.length * 0.8 * q.step) - now, () => setSounding(-1));
    flash('힌트: 베이스만 들려줘요. 맞혀도 정답으로 세지 않아요');
  }

  function bassAgain() {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    st.postBass++;
    listen(q, bassScene(q, nameIn(q)));
  }

  function unfoldAgain() {
    const st = r.current;
    if (!q || st.exam || st.phase !== 'feedback') return;
    st.postSpreads++;
    listen(q, unpack(q));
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
    addStars(-starsOf(last.rec));
    last.trialId.then((id) => voidTrial(id, last.sessionId)).catch((e) => console.error('withdraw not saved', e));
    st.history = st.history.filter((t) => t !== last.rec);
    st.model = new ProgressionModel(st.history, SELECTION_RECENCY);
    setTally((t) => ({ n: t.n - 1, ok: t.ok - (progressionOk(last.rec) ? 1 : 0), streak: 0 }));
    flash('방금 기록을 지웠어요. 통계와 출제에서 빠져요');
  }

  function quit() {
    clearTimers();
    cancelAdvance();
    stopAll();
    go('home');
  }

  // PC keyboard: 1–7 = the chord on that degree, 0 = 모르겠음, Space = replay, C = context,
  // H = hint, Backspace = undo, Enter = next / start
  const typed = useRef<(e: KeyboardEvent) => void>(() => {});
  typed.current = (e: KeyboardEvent) => {
    const digit = /^Digit([1-7])$/.exec(e.code);
    if (digit) {
      const f = q && FUNCTIONS[q.mode].find((x) => columnOf(q.mode, x.root) === +digit[1] - 1);
      if (f) pick(f.root);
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

  const s = settings.value;
  const exam = r.current.exam;
  const n = q?.roots.length ?? s.progression.length;
  const acc = tally.n ? Math.round((100 * tally.ok) / tally.n) : 0;
  const recorded = exam && phase === 'feedback'; // answered in an exam: nothing to show but the answer given
  const right = result ? result.filter(Boolean).length : 0;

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
        ) : phase === 'ready' || !q ? (
          <>
            <h2>화음 진행 듣기</h2>
            <p class="muted small">
              조 하나를 {PROGRESSION_RUN}문제씩 이어서 풀어요. 맥락으로 조를 들려준 뒤 화음 {s.progression.length > 1 ? `${s.progression.length}개가 이어서` : '하나가'} 울려요.
              <br />
              맨 아래 음(베이스)이 조의 몇 번째 자리인지 들으면서, 울린 순서대로 고르세요.
            </p>
            <p class="muted small">
              버튼 색은 화음이 하는 일이에요. <span class="fam T">파랑</span>은 쉬고, <span class="fam S">보라</span>는 떠나고, <span class="fam D">초록</span>은 돌아가려 해요.
            </p>
            <p class="muted small">
              {exam
                ? '시험이에요. 정답도, 맞았는지도 알려 주지 않고 힌트도 없어요. 문제는 모두 랜덤으로 나와요. 확신이 없으면 찍지 말고 모르겠음을 누르세요.'
                : s.progression.unfold
                  ? '맞히면 같은 화음을 펼침화음이나 두 성부로 풀어서 피아노로 들려줘요. 확신이 없으면 찍지 말고 힌트나 모르겠음을 쓰세요.'
                  : '틀리면 고른 화음들과 정답을 이어서 들려줘요. 확신이 없으면 찍지 말고 힌트나 모르겠음을 쓰세요.'}
            </p>
            <button class="primary" onClick={() => next()}>
              첫 문제 듣기
            </button>
          </>
        ) : (
          <div class="prog-stage">
            <StarChart n={n} sounding={sounding} begun={begun} score={score} light={light} tonicPc={q.tonicPc} />
            <div class="prog-slots" style={{ '--n': String(n) }}>
              {q.roots.map((root, i) => {
                const filled = i < input.length;
                const blank = filled && input[i] === UNSURE;
                const cls = result ? (result[i] ? 'good' : blank ? 'unsure' : 'bad') : !filled && i === input.length && i < begun ? 'cur' : '';
                return (
                  <div class={`slot ${filled ? 'filled' : ''} ${cls}`} onClick={() => result && pick(root)}>
                    <div>
                      {filled && <span class="num">{blank ? '?' : numeralOf(q.mode, input[i])}</span>}
                      {result && !result[i] && <span class="fix num">{numeralOf(q.mode, root)}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
            <div class="feedback">
              {recorded
                ? '기록했어요'
                : result
                  ? right === n
                    ? `모두 정답${hinted ? ' (힌트 사용)' : ''} · ${keyName(q.mode, q.tonicPc)}`
                    : `${n > 1 ? `${right} / ${n} 정답 · ` : ''}작은 금색이 정답 · ${keyName(q.mode, q.tonicPc)}`
                  : phase === 'cue'
                    ? r.current.rescued
                      ? '두 번 이어 틀려서 맥락을 다시 들려줘요'
                      : q.context
                        ? '새 조예요. 맥락을 들어 보세요'
                        : '듣는 중'
                    : n > 1
                      ? `울린 순서대로 고르세요 (${input.length + 1}번째)`
                      : '몇 도 화음일까요?'}
            </div>
          </div>
        )}
      </div>

      {q && phase !== 'ready' && phase !== 'loading' && (
        <>
          <div class="controls">
            {/* an exam has no listening after the answer and no hint */}
            {!recorded && <button onClick={() => replay(false)}>다시 듣기</button>}
            {phase !== 'feedback' && <button onClick={() => replay(true)}>맥락부터</button>}
            {phase !== 'feedback' && !exam && (
              <button onClick={hint} disabled={phase === 'cue'}>
                힌트
              </button>
            )}
            {phase === 'feedback' && !exam && <button onClick={bassAgain}>베이스만</button>}
            {phase === 'feedback' && !exam && <button onClick={unfoldAgain}>풀어 듣기</button>}
            {phase === 'feedback' && (
              <button class="primary" onClick={() => next()}>
                다음
              </button>
            )}
          </div>
          {phase === 'feedback' && lost && s.rescue ? (
            <div class="caption">두 번 이어 틀려서, 다음 문제 앞에 맥락을 다시 들려줘요</div>
          ) : phase === 'feedback' && lost ? (
            <div class="controls minor">
              <button class="ghost" onClick={() => next(null, true)}>
                조를 놓친 것 같으면: 맥락 듣고 다음 문제
              </button>
            </div>
          ) : phase === 'feedback' ? (
            <div class="caption">{exam ? '' : said || '칸이나 버튼을 누르면 그 화음만 들려요'}</div>
          ) : (
            <div class="controls minor">
              {n > 1 && (
                <button class="ghost" onClick={undo} disabled={!input.length}>
                  지우기
                </button>
              )}
              <button class="ghost" onClick={skip}>
                건너뛰기
              </button>
              <button class="reply" onClick={() => enter(UNSURE)} disabled={phase === 'cue' || input.length >= begun}>
                모르겠음
              </button>
            </div>
          )}
          <NumeralPad q={q} onPick={pick} disabled={phase === 'cue' || recorded} score={score} light={light} />
        </>
      )}
    </div>
  );
}

/**
 * One column per scale degree: a chord keeps its place whatever set is in
 * play, and one that is not leaves an empty slot. The button of the chord sounding lights up.
 */
function NumeralPad({ q, onPick, disabled, score, light }: { q: ProgressionQuestion; onPick: (root: number) => void; disabled: boolean; score: Score | null; light: ReadonlySignal<Light> }) {
  const s = settings.value;
  const now = score?.chords[light.value.chord];
  return (
    <div class="pad numerals" style={{ opacity: disabled ? '0.45' : '1', transition: 'opacity 0.15s' }}>
      {Array.from({ length: 7 }, (_, col) => {
        const f = FUNCTIONS[q.mode].find((x) => columnOf(q.mode, x.root) === col && q.pool.includes(x.root));
        if (!f) return <div key={col} class="deg off" aria-hidden="true" />;
        const on = now?.root === f.root;
        return (
          <button
            key={col}
            class={`deg ${familyOf(q.mode, f.root)} ${on ? (now!.look === 'wrong' ? 'bad' : 'good') : ''}`}
            aria-disabled={disabled}
            aria-label={`${f.numeral}도 화음`}
            // fire on touch-down for accurate response times
            onPointerDown={(e) => {
              e.preventDefault();
              if (!disabled) onPick(f.root);
            }}
          >
            <span class="num">{f.numeral}</span>
            {(s.smallLabel ?? 'movable0') !== 'none' && <span class="sol">{labelFor(s.label ?? 'degree', f.root, q.mode, q.tonicPc)}</span>}
          </button>
        );
      })}
    </div>
  );
}
