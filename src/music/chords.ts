// Triads for the chord exercise. Everything is 12-TET semitones from the chord root.
import type { NoteEvent } from './context';

export type Quality = 'maj' | 'min' | 'dim' | 'aug' | 'sus4' | 'sus2';

/** What the user answers: sus4 and sus2 share one button unless they are split in settings. */
export type ChordAnswer = Quality | 'sus';

/** An answer as given: a button, or 모르겠음 (since v0.17, session/heard.ts). */
export type ChordReply = ChordAnswer | 'unsure';

export const QUALITIES: readonly Quality[] = ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'];

export const CHORD_TONES: Record<Quality, readonly [number, number, number]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus4: [0, 5, 7],
  sus2: [0, 2, 7],
};

export const isSus = (q: Quality) => q === 'sus4' || q === 'sus2';

/**
 * Inversions that are a different thing to hear. An augmented triad turned over is another
 * augmented triad in root position, so it has one. Csus2 and Gsus4 are the same three
 * notes, so once sus2 and sus4 are answered separately they stay in root position.
 */
export function inversionsOf(q: Quality, splitSus: boolean): number[] {
  if (q === 'aug' || (splitSus && isSus(q))) return [0];
  return [0, 1, 2];
}

/**
 * Close-position notes, lowest first, in semitones from the root. Inversion 1 has the
 * middle chord tone in the bass with the root on top; inversion 2 has the top chord tone
 * in the bass, an octave down, so every inversion sits around the same register.
 */
export function voicing(q: Quality, inversion = 0): number[] {
  const [a, b, c] = CHORD_TONES[q];
  const n = ((inversion % 3) + 3) % 3;
  return n === 0 ? [a, b, c] : n === 1 ? [b, c, a + 12] : [c - 12, a, b];
}

export const answerFor = (q: Quality, splitSus: boolean): ChordAnswer => (!splitSus && isSus(q) ? 'sus' : q);

const BUTTON_ORDER: readonly ChordAnswer[] = ['maj', 'min', 'dim', 'aug', 'sus', 'sus4', 'sus2'];

/** The answer buttons for a set of qualities, always in the same order. */
export function answerButtons(qualities: readonly Quality[], splitSus: boolean): ChordAnswer[] {
  const have = new Set(qualities.map((q) => answerFor(q, splitSus)));
  return BUTTON_ORDER.filter((a) => have.has(a));
}

/** The qualities behind one answer button, among those in play. */
export const qualitiesOf = (a: ChordAnswer, qualities: readonly Quality[]): Quality[] =>
  qualities.filter((q) => (a === 'sus' ? isSus(q) : q === a));

/** The same name on chips, buttons, feedback and stats. */
export const CHORD_NAMES: Record<ChordAnswer, string> = {
  maj: 'Maj',
  min: 'min',
  dim: 'dim',
  aug: 'aug',
  sus: 'sus',
  sus4: 'sus4',
  sus2: 'sus2',
};

// Chord tones are named from the chord's own root, the way chords are spelt (a diminished
// fifth is ♭5, not ♯4). Not solfège: do stays the name of a key's tonic.
const TONE_NAMES: Record<Quality, readonly [string, string, string]> = {
  maj: ['1', '3', '5'],
  min: ['1', '♭3', '5'],
  dim: ['1', '♭3', '♭5'],
  aug: ['1', '3', '♯5'],
  sus4: ['1', '4', '5'],
  sus2: ['1', '2', '5'],
};

/** "1 · ♭3 · ♭5": the chord tones, root first. */
export const formula = (q: Quality) => TONE_NAMES[q].join(' · ');

/** The chord tones from the lowest sounding note up, e.g. "3 · 5 · 1" for a first inversion. */
export function formulaFromBass(q: Quality, inversion: number): string {
  const n = ((inversion % 3) + 3) % 3;
  const t = TONE_NAMES[q];
  return [...t.slice(n), ...t.slice(0, n)].join(' · ');
}

/** How a root-position chord is stacked, lowest interval first. */
export const STACK: Record<Quality, string> = {
  maj: '장3도 + 단3도',
  min: '단3도 + 장3도',
  dim: '단3도 + 단3도',
  aug: '장3도 + 장3도',
  sus4: '완전4도 + 장2도',
  sus2: '장2도 + 완전4도',
};

export const INVERSION_NAMES = ['기본 위치', '첫째 자리바꿈', '둘째 자리바꿈'] as const;

const INTERVAL_NAMES: Record<number, string> = {
  1: '단2도',
  2: '장2도',
  3: '단3도',
  4: '장3도',
  5: '완전4도',
  6: '증4도',
  7: '완전5도',
  8: '단6도',
  9: '장6도',
  10: '단7도',
  11: '장7도',
  12: '옥타브',
};

/** The intervals between neighbouring notes, lowest first: "단3도 + 완전4도". */
export const stackFromBass = (notes: readonly number[]) =>
  notes
    .slice(1)
    .map((n, i) => INTERVAL_NAMES[n - notes[i]] ?? `${n - notes[i]}반음`)
    .join(' + ');

const turns = (inversion: number) => ((inversion % 3) + 3) % 3;

/**
 * The name shown for a chord that sounded. Turned over, a sus4 is a sus2 on another root
 * (and the other way round), so an inverted sus is only called "sus".
 */
export const shownName = (q: Quality, inversion: number): string => CHORD_NAMES[isSus(q) && turns(inversion) > 0 ? 'sus' : q];

/**
 * How a sounding chord is built, for the feedback line:
 *   root position   { position: '', detail: '1 · ♭3 · ♭5 (단3도 + 단3도)' }
 *   inverted        { position: '첫째 자리바꿈', detail: '아래부터 3 · 5 · 1' }
 *   inverted sus    { position: '', detail: '아래부터 장2도 + 완전4도' }
 * An augmented triad is the same shape in every inversion and is described in root position.
 */
export function describeChord(q: Quality, inversion: number): { name: string; position: string; detail: string } {
  const n = q === 'aug' ? 0 : turns(inversion);
  const name = shownName(q, n);
  if (n === 0) return { name, position: '', detail: `${formula(q)} (${STACK[q]})` };
  if (isSus(q)) return { name, position: '', detail: `아래부터 ${stackFromBass(voicing(q, n))}` };
  return { name, position: INVERSION_NAMES[n], detail: `아래부터 ${formulaFromBass(q, n)}` };
}

/** The sus chord nearer to a chord: sus2 beside a minor third (3 down to 2 semitones), sus4 beside a major third (4 up to 5). */
export const susNear = (real: Quality): Quality => (real === 'min' || real === 'dim' || real === 'sus2' ? 'sus2' : 'sus4');

/**
 * The chord an answer button stands for when it is played beside the chord `real`. The
 * merged sus button plays the sus that sounded, or else the one nearer to the real chord.
 */
export function soundOf(answer: ChordAnswer, real: Quality, pool: readonly Quality[] = QUALITIES): Quality {
  if (answer !== 'sus') return answer;
  const have = qualitiesOf('sus', pool);
  const want = isSus(real) ? real : susNear(real);
  return have.includes(want) || !have.length ? want : have[0];
}

/**
 * What a chord sounds like, whatever it was generated as. An inverted sus4 is a
 * root-position sus2 on another root (and the other way round), and the remaining
 * inversion of either is a stack of two fourths; an augmented triad is the same in every
 * inversion. Other chords keep their quality and inversion.
 */
export type Shape = Quality | 'quartal';
export function soundingShape(q: Quality, inversion: number): { shape: Shape; inversion: number } {
  const n = ((inversion % 3) + 3) % 3;
  if (q === 'aug') return { shape: 'aug', inversion: 0 };
  if (isSus(q) && n > 0) {
    const v = voicing(q, n);
    const up = [v[1] - v[0], v[2] - v[0]].join(',');
    return { shape: up === '5,7' ? 'sus4' : up === '2,7' ? 'sus2' : 'quartal', inversion: 0 };
  }
  return { shape: q, inversion: n };
}

export const SHAPE_NAMES: Record<Shape, string> = { ...CHORD_NAMES, quartal: 'sus (4도 쌓기)' };

// How far each chord tone (root, middle, top) moves when a restless chord lets go.
const PULL: Partial<Record<Quality, readonly [number, number, number]>> = {
  dim: [1, -2, -1],
  aug: [0, 1, 1],
  sus4: [0, -1, 0],
  sus2: [0, 2, 0],
};

/**
 * 풀림 듣기 (since v0.14): the notes a restless chord moves to, each voice by a step at most, or
 * null for a major or minor triad, which rests as it is.
 *
 * Why it exists: in the log of December 2026 aug was heard as dim in 12 of 35 questions, and dim
 * as aug in 8 of 19 in root position. Struck alone they are two evenly stacked, tense chords. What
 * tells them apart in music is where the tension goes: the tritone of a dim closes inward to a
 * third, the upper voices of an aug push outward. So after the answer the chord can be heard letting go.
 */
export function resolutionOf(q: Quality, inversion: number): number[] | null {
  const pull = PULL[q];
  if (!pull) return null;
  const n = turns(inversion);
  return voicing(q, n).map((x, i) => x + pull[(i + n) % 3]);
}

export const PULL_NAMES: Partial<Record<Quality, string>> = {
  dim: '안으로 좁혀지며 풀려요',
  aug: '바깥으로 벌어지며 풀려요',
  sus4: '4가 3으로 내려와 풀려요',
  sus2: '2가 3으로 올라가 풀려요',
};

export type ChordPlay = 'block' | 'arp';

/** Seconds between the note onsets of a rolled chord. */
export const ROLL_STEP = 0.3;

/**
 * Note events of one chord: struck together, or rolled from the bottom with every note
 * held until the chord has sounded in full for `dur` seconds. `full` is when the last note
 * enters and `length` when the chord ends.
 */
export function chordEvents(
  notes: number[],
  opts: { play: ChordPlay; dur: number; from?: number; vel?: number; step?: number },
): { events: NoteEvent[]; full: number; length: number } {
  const from = opts.from ?? 0;
  const vel = opts.vel ?? 0.5;
  const step = opts.play === 'arp' ? (opts.step ?? ROLL_STEP) : 0;
  const full = from + step * (notes.length - 1);
  const events = notes.map((semi, i) => ({ semi, t: from + i * step, dur: full - (from + i * step) + opts.dur, vel }));
  return { events, full, length: full + opts.dur };
}

/** The notes one after another with nothing held: every chord tone heard on its own. */
export function separateEvents(notes: number[], step = 0.6, from = 0, vel = 0.55): { events: NoteEvent[]; length: number } {
  const events = notes.map((semi, i) => ({ semi, t: from + i * step, dur: step * 0.9, vel }));
  return { events, length: from + notes.length * step };
}
