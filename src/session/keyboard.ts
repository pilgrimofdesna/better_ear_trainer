// 건반 답하기 (answering on a piano keyboard, since v0.13), for 개별 음 and 딕테이션.
//
// Why it exists: the user's goal is to play what they hear or imagine, at once, on a piano.
// On the degree pad do is always the leftmost button, so it trains sound -> degree only. Here
// the keys are fixed (C is C) and do moves with the key, so a degree has to be found where it
// really lies: sound -> degree -> piano key. They practise this lying down with a phone and
// have a real piano (no label on its keys either), so what carries over matters most:
// - no names on the keys; a name shows only on keys that sound or are marked after the answer;
// - do glows only while the key context plays and goes out before the question, so the answer
//   is not counted up from a lit key;
// - a key stays for KEY_RUN questions with one instrument throughout. A new key every question
//   would turn it into a search for do; a new instrument would add a second thing to settle;
// - the pitch is the piano's own: the middle octave is C4-B4 at A = 440, or the whole keyboard
//   moved together by up to 50 cents (`shift`), so the key pressed always sounds like the
//   question did;
// - every white and black key answers, in or out of the scale, as on a piano (so a trial's
//   choiceSet is all twelve, as the pad's is too since v0.17, see heard.ts);
// - a single note's key sounds when pressed, as on a piano, and that press is the answer;
// - while a melody is being answered the keys are silent (since v0.16, the user's wish). Up to
//   v0.15 they sounded: the notes pressed covered the melody still held in memory, and a wrong
//   one could be heard before the next was chosen. Silent keys give nothing away, so the last
//   one can be taken back, and it stays marked, without a name, until the next. After the
//   answer every key sounds. An exam is silent throughout.
//
// Keyboard trials carry `keyboard: true` and have their own weakness model and statistics:
// a note that is right on the pad and wrong here is a problem of finding the key, not of hearing.
import { midiToHz, pc, pick, uniform, type Mode } from '../music/theory';
import type { Settings } from '../settings';

export type KeySet = Settings['keyboard']['keySet'];

/** The keyboard on screen: three octaves from C3, so the middle one is the piano's C4-B4. */
export const KEYBOARD_LOW = 48;
export const KEYBOARD_KEYS = 36;

/** Questions asked in one key before it changes. */
export const KEY_RUN = 10;

/** Sharps or flats in the signature of a key. */
export function accidentals(tonicPc: number, mode: Mode): number {
  const major = mode === 'minor' ? tonicPc + 3 : tonicPc; // a minor key shares its relative major's
  const fifths = pc(major * 7);
  return Math.min(fifths, 12 - fifths);
}

const MOST: Record<KeySet, number> = { basic: 1, near: 3, all: 6 };

/** Tonics in play: C, G, F (A, E, D in minor), then up to three sharps or flats, then all. */
export const keysIn = (set: KeySet, mode: Mode): number[] => Array.from({ length: 12 }, (_, p) => p).filter((p) => accidentals(p, mode) <= MOST[set]);

/** A key for the next run of questions, never with the same do as the last one. */
export function keyboardReference(mode: Mode, s: Settings['keyboard'], prevTonic?: number) {
  const tonicPc = pick(keysIn(s.keySet, mode).filter((p) => p !== prevTonic));
  const shifted = s.shift === 'on' || (s.shift === 'half' && Math.random() < 0.5);
  const detuneCents = shifted ? uniform(-50, 50) : 0;
  return { mode, tonicPc, detuneCents, tonicHz: midiToHz(KEYBOARD_LOW + tonicPc + detuneCents / 100) };
}

/** Index on the keyboard (0 = C3) of a note `semi` semitones above the tonic, and back. */
export const keyOf = (semi: number, tonicPc: number) => semi + tonicPc;
export const semiOf = (key: number, tonicPc: number) => key - tonicPc;

const onKeyboard = (semi: number, tonicPc: number) => keyOf(semi, tonicPc) >= 0 && keyOf(semi, tonicPc) < KEYBOARD_KEYS;

/** Octaves (relative to the tonic) in which degree `p` lies on the keyboard: always three. */
export const octavesOnKeyboard = (p: number, tonicPc: number): number[] => [-1, 0, 1, 2].filter((o) => onKeyboard(p + 12 * o, tonicPc));

/**
 * The line moved by whole octaves onto the keyboard: to any place it fits, or the one nearest
 * to `near` (its first note). A line spans two octaves at most, so one always fits.
 */
export function fitToKeyboard(semis: number[], tonicPc: number, near?: number): number[] {
  const shifts = [-3, -2, -1, 0, 1, 2, 3].map((o) => 12 * o).filter((d) => semis.every((x) => onKeyboard(x + d, tonicPc)));
  if (!shifts.length) return semis;
  const d = near === undefined ? pick(shifts) : shifts.reduce((a, b) => (Math.abs(semis[0] + b - near) < Math.abs(semis[0] + a - near) ? b : a));
  return semis.map((x) => x + d);
}

export interface PianoKey {
  key: number; // 0 = C3
  black: boolean;
  left: number; // in white-key widths from the left end
  width: number;
}

// A white key is 23.5 mm wide and a black one 13.7. Black keys are not centred on the gap:
// within each group they spread outward, so the white tails between them come out even.
const BLACK_WIDTH = 13.7 / 23.5;
const WHITE_AT = [0, -1, 1, -1, 2, 3, -1, 4, -1, 5, -1, 6];
const BLACK_CENTRE: Record<number, number> = { 1: 0.9, 3: 2.1, 6: 3.86, 8: 5, 10: 6.14 };

/** `count` keys laid out from a C upward. */
export const layKeys = (count: number): PianoKey[] =>
  Array.from({ length: count }, (_, key) => {
    const p = key % 12;
    const from = 7 * Math.floor(key / 12);
    return p in BLACK_CENTRE
      ? { key, black: true, left: from + BLACK_CENTRE[p] - BLACK_WIDTH / 2, width: BLACK_WIDTH }
      : { key, black: false, left: from + WHITE_AT[p], width: 1 };
  });
export const pianoKeys = layKeys(KEYBOARD_KEYS);
export const WHITE_KEYS = pianoKeys.filter((k) => !k.black).length;
