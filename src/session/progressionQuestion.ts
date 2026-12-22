// Builds one 화음 진행 question: a few chords in a held key, played the way a pad or a piano
// would play them under a song (music/progression.ts says why the exercise exists).
//
// - A key stays for PROGRESSION_RUN questions with one instrument, and its context comes once, at
//   the start. Every question has I or V in it, so the chords keep the key up themselves.
// - Half of the questions are random, half aim at weak spots, in the same hidden blocks as the
//   other exercises. A random question holds one chord drawn evenly from those in play, because the
//   ways chords follow each other would otherwise ask I three times as often as iii.
// - The second question of a weak-spot pair is the first one with a single chord exchanged, most
//   often for the one it gets mistaken for: only that chord tells the two apart.
import { type Mode, pick, uniform } from '../music/theory';
import { makeContext, type ContextPhrase } from '../music/context';
import { canFollow, keyStaysClear, makeProgression, rootsIn, voiceProgression } from '../music/progression';
import { type Difficulty, type RetryQueue, type Slot, modeTag } from '../adaptive/model';
import { type ProgressionModel, progressionPatterns } from '../adaptive/progression';
import { type Reference, newReference } from './question';
import type { TimbreId } from '../audio/timbres';
import { playable } from '../audio/strings';
import type { Settings } from '../settings';

export const PROGRESSION_RUN = 6;

export interface ProgressionQuestion extends Reference {
  slot: Slot;
  context: ContextPhrase | null;
  timbre: TimbreId;
  contextTimbre: TimbreId;
  pool: number[]; // roots of the chords in play: the answer buttons
  roots: number[]; // the chords, as semitones above do
  voiced: number[][]; // the notes of each, bass first, in semitones from the tonic
  step: number; // seconds from one chord to the next
  keyRun: number; // questions asked in this key before this one
  biasPattern?: string;
  biasLevel?: Difficulty;
  patterns: string[];
}

/** Voices that make a chord sound like the middle of a song. One is kept for the whole key. */
const SOUNDS: Record<Settings['progression']['sound'], TimbreId[]> = {
  mix: ['pad', 'piano', 'epiano'],
  pad: ['pad'],
  piano: ['piano'],
  strings: ['strings'],
};

export interface ProgressionBuildArgs {
  s: Settings;
  slot: Slot;
  model: ProgressionModel;
  index: number; // question index in the session
  prev: ProgressionQuestion | null;
  retries?: RetryQueue;
  cutContext?: ContextPhrase | null; // the key's context, skipped before it ended, to play with this question
}

function newKeyRef(modes: Mode[], detune: boolean, prev: Reference | null): Reference {
  let ref = newReference(modes, detune);
  while (prev && ref.tonicPc === prev.tonicPc) ref = newReference(modes, detune);
  return ref;
}

/** The chords of the last question with one exchanged, and what for. */
function exchange(prev: ProgressionQuestion, pool: number[], model: ProgressionModel): { roots: number[]; from: number; to: number } | null {
  const { mode, roots } = prev;
  const all = roots.flatMap((from, i) =>
    pool
      .filter((to) => to !== from && (i === 0 || canFollow(mode, roots[i - 1], to)) && (i === roots.length - 1 || canFollow(mode, to, roots[i + 1])))
      .map((to) => ({ roots: roots.map((r, k) => (k === i ? to : r)), from, to, w: 0.4 + model.confused(mode, from, to) }))
      .filter((x) => keyStaysClear(mode, x.roots)),
  );
  let r = Math.random() * all.reduce((s, x) => s + x.w, 0);
  for (const x of all) {
    r -= x.w;
    if (r <= 0) return x;
  }
  return all[all.length - 1] ?? null;
}

export function buildProgressionQuestion(a: ProgressionBuildArgs): ProgressionQuestion {
  const { s, slot, model, prev } = a;
  const c = s.progression;
  const modes: Mode[] = c.modes.length ? c.modes : ['major'];
  const biased = slot.selection === 'biased';
  const pairSecond = biased && slot.pairPos === 1 && prev?.slot.selection === 'biased';
  const run = prev ? prev.keyRun + 1 : 0;
  // the second of a pair stays in the key of the first
  const newKey = !prev || (run >= PROGRESSION_RUN && !pairSecond);
  const ref = newKey ? newKeyRef(modes, s.detune, prev) : prev;
  const { mode, tonicPc, detuneCents, tonicHz } = ref;
  const m = modeTag(mode);
  const pool = rootsIn(c.set, mode);
  const avoid = prev?.mode === mode ? prev.roots : null;
  const sounds = playable(SOUNDS[c.sound] ?? []);
  const timbre = newKey ? pick(sounds.length ? sounds : SOUNDS.mix) : prev.timbre;

  let roots: number[] | null = null;
  let biasPattern: string | undefined;
  let biasLevel: Difficulty | undefined;
  if (pairSecond) {
    const x = exchange(prev!, pool, model);
    if (x) {
      roots = x.roots;
      biasPattern = `pair:${m}:${x.from}>${x.to}`;
    }
  }
  if (biased && !roots) {
    const retry = a.retries?.due(a.index, (md, p) => md === mode && pool.includes(p)) ?? null;
    if (retry) {
      roots = makeProgression(mode, c.length, pool, { want: retry.pc, avoid });
      biasPattern = `retry:${m}:${retry.pc}`;
    } else {
      const cands = Array.from({ length: 40 }, () => makeProgression(mode, c.length, pool, { want: pick(pool), avoid }));
      const keysOf = (p: number[]) => progressionPatterns(mode, p);
      const keys = [...new Set(cands.flatMap(keysOf))];
      // Thompson over what was actually tried; an untried move gets a modest fixed draw, so this
      // half goes to known weaknesses (the random half does the exploring), as in dictation
      const draws = new Map(keys.map((k) => [k, model.evidence(k) > 0.5 ? model.sample(k) : 0.2]));
      const focus = keys.reduce((b, k) => (draws.get(k)! > draws.get(b)! ? k : b));
      const level = model.difficulty(focus);
      const rest = (p: number[]) => {
        const ks = keysOf(p).filter((k) => k !== focus);
        return ks.length ? ks.reduce((x, k) => x + model.errorRate(k), 0) / ks.length : 0;
      };
      // a chord that mostly fails is asked among ones that work, later among other weak ones
      const from = cands.filter((p) => keysOf(p).includes(focus));
      roots = level === 'mid' ? pick(from) : from.reduce((b, p) => ((level === 'easy' ? rest(p) < rest(b) : rest(p) > rest(b)) ? p : b));
      biasPattern = focus;
      biasLevel = level;
    }
  }
  roots ??= makeProgression(mode, c.length, pool, { want: pick(pool), avoid });
  return {
    mode,
    tonicPc,
    detuneCents,
    tonicHz,
    slot,
    context: newKey ? makeContext(mode, s.contextKinds) : (a.cutContext ?? null),
    timbre,
    contextTimbre: timbre === 'pad' ? 'epiano' : timbre,
    pool,
    roots,
    voiced: voiceProgression(mode, roots, tonicPc),
    step: uniform(1.35, 1.7),
    keyRun: newKey ? 0 : run,
    biasPattern,
    biasLevel,
    patterns: progressionPatterns(mode, roots),
  };
}
