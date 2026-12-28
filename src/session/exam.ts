// 시험 모드 (exam mode, since v0.12): the trainers ask as usual and say nothing about the answers.
//
// Why it exists: the user asked for a way to answer without being told the right answer or
// whether theirs was right. Practice feedback teaches, but it also leaks into what the log
// measures: a diagnosis of the practice log reported that hearing the post-answer walk home to
// do goes with a much higher hit rate on the next question (it replays the key just before it),
// while the right/wrong marks themselves changed little. So practice accuracy mixes the ear with
// the help the app gives. Exam trials are the unaided measurement, comparable across months;
// analyses should report them apart from practice trials.
//
// What an exam leaves out, and why each one would otherwise tell or teach:
// - the right answer, right/wrong marks and colours, the score and the streak in the top bar
//   (a streak that drops back says "wrong"), the buzz after a miss;
// - every sound after the answer: the note walking home to do, the landing tonic, "your answer
//   then the right one", button auditions and replays. Besides telling, the walk home plays the
//   key once more just before the next question;
// - the hint, which plays that walk home before the answer;
// - weak-spot questions. A missed note asked again a few questions later, a contrast pair after
//   a confusion, or weak-spot picks would each give away which answers were wrong, so every exam
//   question is drawn at random from the options in play;
// - a pause that depends on the answer: practice moves on by itself only after a hit, so an exam
//   waits the same time whatever the answer was (EXAM_ADVANCE_MS, EXAM_TELL_MS).
// Kept: the answer the user gave (shown neutrally, so a mis-tap can be seen and withdrawn with
// 방금 기록 지우기), replays before answering, skip. Since v0.17 also 모르겠음, and telling how a single
// note was heard (heard.ts): both are the user's own words and say nothing about being right.
// No score at the end: results are read in 기록과 분석 or in the uploaded log.
//
// How it is wired: `settings.exam` (opt-in, default false; chosen on Home, ModeSwitch) is read
// once when a trainer mounts, so a session is all practice or all exam, as its settings
// snapshot says. Each trainer passes its slot through examSlot, logs `exam: true`, skips the
// retry queue, and returns from submit() before setting `result`: every render path that shows
// correctness keys off `result`, so none of them runs. The handlers that make sound after the
// answer (auditions, replays, hint, line playback, spread) return early in an exam. Exam answers
// still feed the weakness model and the statistics: they measure the same skill, cleanly.
import type { Slot } from '../adaptive/model';

/** Every question of an exam is a random draw; the block positions stay for the log. */
export const examSlot = (slot: Slot): Slot => ({ ...slot, selection: 'random' });

/**
 * From the answer to the next question when questions follow on by themselves: long enough to
 * read back the answer given, and the same for every answer.
 */
export const EXAM_ADVANCE_MS = 700;

/** The same after a single note, where 다르게 들렸어요 and 확신이 없었어요 have to be reached in time (pressing one stops the wait). */
export const EXAM_TELL_MS = 1500;
