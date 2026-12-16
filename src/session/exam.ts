// 시험 모드 (since v0.12): the trainers ask as usual and say nothing about the answers.
//
// What an exam leaves out, and why each one would otherwise tell or teach:
// - the right answer, right/wrong marks and colours, the score and the streak in the top bar,
//   the buzz after a miss;
// - every sound after the answer: the note walking home to do, the landing tonic, "your answer
//   then the right one", button auditions and replays. Besides telling, the walk home plays the
//   key once more just before the next question;
// - the hint, which plays that walk home before the answer;
// - weak-spot questions. A missed note asked again a few questions later, a contrast pair after
//   a confusion, or a choice that moves toward what was just missed would each give away which
//   answers were wrong, so every exam question is drawn at random from the options in play.
// The next question comes after the same pause whatever the answer was. Answers are logged as
// usual, marked `exam: true`, and count in the statistics.
import type { Slot } from '../adaptive/model';

/** Every question of an exam is a random draw; the block positions stay for the log. */
export const examSlot = (slot: Slot): Slot => ({ ...slot, selection: 'random' });

/** From the answer to the next question when questions follow on by themselves. */
export const EXAM_ADVANCE_MS = 700;
