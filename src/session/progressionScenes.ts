// What 화음 진행 plays after an answer, with the picture that goes with it (ui/StarChart.tsx).
// A scene is one stretch of sound: the chords as they were or as they were answered, the bass
// alone, one chord by itself, or the whole harmony unpacked (music/unfold.ts). The trainer
// strings scenes together and lights the picture up in time with them.
import type { NoteEvent } from '../music/context';
import { type Family, bassEvents, familyOf, numeralOf, progressionEvents, voiceChord } from '../music/progression';
import { TEXTURE_NAMES, type Part, type Texture, unfold } from '../music/unfold';
import type { TimbreId } from '../audio/timbres';
import { UNSURE } from './heard';
import type { ProgressionQuestion } from './progressionQuestion';

export interface ChartChord {
  root: number;
  notes: readonly number[]; // semitones from the tonic
  label: string;
  look: Family | 'wrong';
  from: number; // seconds from the start
  to: number;
  tail?: boolean; // not part of the question: added on the way home
}
export interface ChartStar {
  semi: number;
  t: number;
  dur: number;
  part: Part;
  name?: string; // written beside the star while it sounds
}
export interface Score {
  chords: ChartChord[];
  stars: ChartStar[]; // in the order they sound
  length: number;
}
export interface Scene {
  score: Score;
  events: NoteEvent[];
  length: number; // seconds until it has died away enough for the next one
  sound: TimbreId;
  say: string; // the caption meanwhile
}

type Asked = Pick<ProgressionQuestion, 'mode' | 'tonicPc' | 'timbre' | 'roots' | 'voiced' | 'step'>;

/** The chords as they were answered: the right ones as they sounded, each other one placed near the one before it. No notes for 모르겠음. */
export function voicedAs(q: Asked, answer: readonly number[]): number[][] {
  let near = q.voiced[0];
  return answer.map((root, i) => {
    if (root === UNSURE) return [];
    return (near = root === q.roots[i] ? q.voiced[i] : voiceChord(q.mode, root, q.tonicPc, near));
  });
}

const cloud = (q: Asked, root: number, notes: readonly number[], from: number, to: number): ChartChord => ({
  root,
  notes,
  label: numeralOf(q.mode, root),
  look: familyOf(q.mode, root),
  from,
  to,
});

/** The question's chords, or with `answer` the chords that were answered (the wrong ones marked, a rest for 모르겠음). */
export function chordsScene(q: Asked, say: string, opts: { answer?: readonly number[]; step?: number } = {}): Scene {
  const roots = opts.answer ?? q.roots;
  const voiced = opts.answer ? voicedAs(q, opts.answer) : q.voiced;
  const step = opts.step ?? q.step;
  const chords = roots.flatMap((r, i) => {
    if (r === UNSURE) return [];
    const c = cloud(q, r, voiced[i], i * step, (i + 1) * step);
    return r === q.roots[i] ? c : { ...c, look: 'wrong' as const };
  });
  return { score: { chords, stars: [], length: roots.length * step }, ...progressionEvents(voiced, step), sound: q.timbre, say };
}

/** One chord by itself: the question's own notes where it was in it, else next to where the ear is. */
export function chordScene(q: Asked, root: number, near: readonly number[]): Scene {
  const at = q.roots.indexOf(root);
  const notes = at >= 0 ? q.voiced[at] : voiceChord(q.mode, root, q.tonicPc, near);
  const long = 1.3;
  return { score: { chords: [cloud(q, root, notes, 0, long)], stars: [], length: long }, ...progressionEvents([notes], long), sound: q.timbre, say: `♪ ${numeralOf(q.mode, root)}` };
}

export function bassScene(q: Asked, name: (semi: number) => string): Scene {
  const step = 0.75 * q.step;
  const { events, length } = bassEvents(q.voiced, step);
  return {
    score: {
      chords: q.roots.map((r, i) => cloud(q, r, q.voiced[i], i * step, (i + 1) * step)),
      stars: events.map((e) => ({ semi: e.semi, t: e.t, dur: e.dur, part: 'bass', name: name(e.semi) })),
      length: q.roots.length * step,
    },
    events,
    length,
    sound: q.timbre,
    say: '베이스만: 화음의 자리는 맨 아래 음이 먼저 알려 줘요',
  };
}

/** 풀어 듣기: the harmony as a piano texture, home to I. A new setting at every call. */
export function unfoldScene(q: Asked, texture: Texture, name: (semi: number) => string): Scene {
  const u = unfold(q.mode, q.roots, q.tonicPc, q.voiced.map((v) => Math.max(...v)), texture);
  const notes: number[][] = [];
  u.chords.forEach((c, i) => notes.push(c.tail ? voiceChord(q.mode, c.root, q.tonicPc, notes[i - 1]) : q.voiced[i]));
  // every note of two lines has its name; of a broken chord only the tune and the bass under it
  const named = (e: (typeof u.events)[number]) => texture === 'duet' || e.part === 'upper' || u.chords.some((c) => Math.abs(c.t - e.t) < 1e-6);
  return {
    score: {
      chords: u.chords.map((c, i) => ({ ...cloud(q, c.root, notes[i], c.t, c.end), tail: c.tail })),
      stars: u.events.map((e) => ({ semi: e.semi, t: e.t, dur: e.dur, part: e.part, name: named(e) ? name(e.semi) : undefined })),
      length: u.length,
    },
    events: u.events,
    length: u.length + 0.4,
    sound: 'piano',
    say: TEXTURE_NAMES[texture],
  };
}
