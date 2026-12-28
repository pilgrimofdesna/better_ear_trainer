// 들린 대로 답하기 (since v0.17): an answer can say what was heard, or that it was not clear.
//
// Why it exists: the user asked to be able to press wrong notes too, for a 모르겠음 button, and for
// the log to show "here it was heard as X" or "I could not be sure". Three things hid that:
// - the degree buttons offered only the tones that could be asked. Under a drone do is never
//   asked, so a note heard as do, a frequent mistake of theirs in minor, had to be answered as
//   something it was not heard as;
// - without a way to say "I don't know" a doubtful answer was a guess. A guess hides among the
//   hits, and a wrong one puts a confusion into the log that nobody heard;
// - on the piano keyboard a right key does not prove the right degree. When the key has shifted
//   in the ear, the right key can still be found from the keys pressed just before.
//
// What was done about each:
// - every tone can be answered, on the buttons as on the keyboard: choiceSet is all twelve and
//   degreePool says which of them can be asked. What is asked has not changed;
// - 모르겠음 is an answer of its own in every exercise, in exams too: UNSURE in the log ('unsure'
//   for a lone chord). It is not a right answer, so it lowers the hit rate and the note comes back
//   like a missed one, but it is never a confusion with a tone, and its time is not the time of an
//   answer. No red mark and no buzz for it: honesty should not cost more than a guess;
// - after a single note, 다르게 들렸어요 (and then the tone) or 확신이 없었어요 tells how it was heard,
//   whatever was pressed. Trials are never edited, so it goes into the followup as `felt`, and
//   reading the log puts it back beside the answer (data/db.ts, everyTrial). The trial's `correct`,
//   and with it every hit rate, still says what was pressed. Only the choice of the next questions
//   listens to the report: a right answer that was heard as something else comes back as a miss.
//   An exam has it as well, whatever the answer was, since it tells nothing about being right.
import type { TrialRec } from '../data/db';

/** 모르겠음, where an answer otherwise has a pitch class or a chord's root. (-1 is a note that was not asked.) */
export const UNSURE = -2;

/** The tone note `i` was heard as: what was reported after the answer, else what was pressed. UNSURE if neither says. */
export const heardAs = (t: Pick<TrialRec, 'answer' | 'felt'>, i: number): number => t.felt ?? t.answer[i];
