// 조 되찾기 (since v0.14): noticing that the key was lost, and giving it back.
//
// Why it exists: when a context is played once for many questions (맥락 주기 4 or 12, the runs of
// the piano keyboard and of 화음 진행) do has to be kept in the head, which is what those settings
// are for. The log of December 2026 shows what happens when it slips. Without a drone, a single
// note was right 61% of the time after two hits in a row in its key and 16% after two misses in
// a row. Two misses in a row were off by the same amount, give or take a semitone, in 44% of 80
// cases (28% by chance): the answers then fit a do that has moved, and practising on in a key
// that is gone ties sounds to wrong names.
// So after two misses in a row the key's own context is offered again:
// - without asking, when `settings.rescue` is on. It is off by default, because it changes what
//   the following questions measure;
// - otherwise as a button in the feedback, for that one time.
// Never in an exam: it would say that both answers were wrong. A question asked this way is
// logged with `rescue: true` and counts as one with a context.

/** Misses in a row in one key after which it counts as lost. */
export const SLIPS = 2;

/** Fewer than half of the notes (or chords) right. One wrong note in a melody says nothing about the key. */
export const slipped = (hits: readonly boolean[]) => 2 * hits.filter(Boolean).length < hits.length;

/** Misses in a row after another answer. Hearing the context, with the question or on request, starts the count anew. */
export const countSlips = (before: number, heardContext: boolean, hits: readonly boolean[]) => (slipped(hits) ? (heardContext ? 1 : before + 1) : 0);
