// Builds one chord question: a triad on a random root (continuous pitch), in a random
// register and timbre, with no key context. Half of the questions are random and half aim
// at weak spots, in the same hidden blocks as the degree exercises.
//
// A weak-spot pair asks a weak chord first, in conditions matched to how weak it is, then
// another chord right after it (most often the one it gets mistaken for), so the two are heard
// back to back. The second one gets a root, register, voice and playback of its own: on the
// same root, the root alone would say "a different chord from the last one", ruling out an
// answer and giving away that this was a weak-spot pair. Hearing the two on one root is what
// the comparison after a miss and the button auditions are for.
import { midiToHz, pick, rand, uniform } from '../music/theory';
import {
  type ChordAnswer,
  type ChordPlay,
  type Quality,
  QUALITIES,
  ROLL_STEP,
  answerButtons,
  answerFor,
  inversionsOf,
  qualitiesOf,
  voicing,
} from '../music/chords';
import { type ChordModel, chordPatterns } from '../adaptive/chord';
import type { Difficulty, Slot } from '../adaptive/model';
import type { TimbreId } from '../audio/timbres';
import { forChords, playable } from '../audio/strings';
import type { Settings } from '../settings';

export interface ChordQuestion {
  slot: Slot;
  rootPc: number;
  detuneCents: number;
  refHz: number; // the root in register 0; notes are semitones above it
  registerOctave: number;
  quality: Quality;
  inversion: number;
  notes: number[]; // lowest first
  play: ChordPlay;
  rollStep: number;
  dur: number; // seconds the full chord sounds
  timbre: TimbreId;
  qualityPool: Quality[];
  choices: ChordAnswer[];
  splitSus: boolean;
  answerKey: ChordAnswer;
  biasPattern?: string;
  biasLevel?: Difficulty;
  patterns: string[];
}

/** Seconds a chord sounds once all its notes are in. */
export const CHORD_DUR = 1.6;
/** A rolled chord has already been heard note by note on the way in, so it is held a little shorter. */
export const ROLLED_DUR = 1.2;

/**
 * Voices that suit chords. The glass bell is left out: it is FM with a 3.5 ratio, so for
 * the first quarter second every note carries a partial a major tenth above it that is
 * louder than the note itself. On a minor chord that puts a major third over the root.
 * A chord on the violin or the cello is played, and logged, as a string section.
 */
export function chordTimbres(timbres: readonly TimbreId[]): TimbreId[] {
  const ok = forChords(playable(timbres)).filter((t) => t !== 'glass');
  return ok.length ? ok : ['epiano'];
}

/** The chords in play: what the settings name, or all of them if that leaves under two answers. */
export function chordPool(s: Settings): Quality[] {
  const pool = QUALITIES.filter((q) => s.chord.qualities.includes(q));
  return answerButtons(pool, s.chord.splitSus).length >= 2 ? pool : [...QUALITIES];
}

/**
 * The root in register 0 sits between F3 and E4 (about 175 to 330 Hz, before detune): lower
 * than that, the three notes of a close triad are 25 to 40 Hz apart and every chord turns
 * rough and alike.
 */
function reference(detune: boolean) {
  const rootPc = rand(12);
  const detuneCents = detune ? uniform(-50, 50) : 0;
  const midi = 48 + rootPc < 53 ? 60 + rootPc : 48 + rootPc;
  return { rootPc, detuneCents, refHz: midiToHz(midi + detuneCents / 100) };
}

export interface ChordBuildArgs {
  s: Settings;
  slot: Slot;
  model: ChordModel;
  /** The previous question of the session (for the contrast pair). */
  prev: ChordQuestion | null;
}

export function buildChordQuestion(a: ChordBuildArgs): ChordQuestion {
  const { s, slot, model, prev } = a;
  const splitSus = s.chord.splitSus;
  const pool = chordPool(s);
  const choices = answerButtons(pool, splitSus);
  const timbres = chordTimbres(s.timbres);
  const octaves = s.chord.octaves.length ? s.chord.octaves : [0];
  const plays: ChordPlay[] = s.chord.play === 'mix' ? ['block', 'arp'] : [s.chord.play];
  const invs = (q: Quality) => (s.chord.inversions ? inversionsOf(q, splitSus) : [0]);
  const biased = slot.selection === 'biased';

  let plan: { quality: Quality; inversion?: number; oct?: number; timbre?: TimbreId; play?: ChordPlay; pattern: string; level?: Difficulty } | null = null;
  // second of a weak-spot pair, right after its first: another chord, drawn like a random question otherwise
  if (biased && slot.pairPos === 1 && prev && prev.slot.selection === 'biased' && pool.includes(prev.quality)) {
    const partner = model.partner(prev.quality, pool, splitSus);
    if (partner) plan = { quality: partner, pattern: `pair:${prev.quality}>${partner}` };
  }
  if (biased && !plan) {
    // one chord per answer button, so a button that holds two chords (sus) is not drawn twice as often
    const cands = choices.map((b) => `q:${pick(qualitiesOf(b, pool))}`);
    const key = model.pick(cands);
    const quality = key.slice(2) as Quality;
    // The chord first, then conditions matched to how weak it is: a chord that mostly fails
    // is asked where it works best, one that mostly works where it is weakest.
    const level = model.difficulty(key);
    const cond = (keys: string[]) => model.pickCondition(keys, level).split('@')[1];
    plan = {
      quality,
      inversion: +cond(invs(quality).map((i) => `inv:${quality}@${i}`)),
      oct: +cond(octaves.map((o) => `reg:${quality}@${o}`)),
      timbre: cond(timbres.map((t) => `tim:${quality}@${t}`)) as TimbreId,
      play: cond(plays.map((p) => `play:${quality}@${p}`)) as ChordPlay,
      pattern: key,
      level,
    };
  }
  // random: every answer button equally likely, then one of its chords
  const quality = plan?.quality ?? pick(qualitiesOf(pick(choices), pool));
  const inversion = plan?.inversion ?? pick(invs(quality));
  const registerOctave = plan?.oct ?? pick(octaves);
  const timbre = plan?.timbre ?? pick(timbres);
  const play = plan?.play ?? pick(plays);
  const ref = reference(s.detune);
  const notes = voicing(quality, inversion).map((x) => x + 12 * registerOctave);
  return {
    slot,
    ...ref,
    registerOctave,
    quality,
    inversion,
    notes,
    play,
    rollStep: ROLL_STEP,
    dur: play === 'arp' ? ROLLED_DUR : CHORD_DUR,
    timbre,
    qualityPool: pool,
    choices,
    splitSus,
    answerKey: answerFor(quality, splitSus),
    biasPattern: plan?.pattern,
    biasLevel: plan?.level,
    patterns: chordPatterns({ quality, inversion, registerOctave, timbre, play }),
  };
}
