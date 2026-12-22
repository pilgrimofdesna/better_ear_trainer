// The second line of each Home card (the options in play, in a few words) and the chord
// chips that line stands for. No DOM and no signals in here: everything takes the settings.
import type { Settings } from '../settings';
import { CHORD_NAMES, QUALITIES, answerButtons, type ChordAnswer, type Quality } from '../music/chords';
import { numeralOf, rootsIn, type ChordSet } from '../music/progression';
import type { DegreePreset, Mode } from '../music/theory';

const PRESET_NAMES: Record<DegreePreset, string> = {
  triad: '1·3·5',
  diatonic: '다이아토닉',
  chromatic: '크로매틱',
  custom: '직접 선택',
};

// always major first, whatever order the chips were tapped in
const MODE_NAMES: readonly (readonly [Mode, string])[] = [
  ['major', '장조'],
  ['minor', '단조'],
];

export const PLAY_NAMES: Record<Settings['chord']['play'], string> = {
  block: '동시에',
  arp: '펼쳐서',
  mix: '섞기',
};

/** What the single and dictation cards share. */
type DegreeOptions = Pick<Settings['single'], 'preset' | 'modes' | 'keys' | 'drone' | 'droneMix'>;

// A part that is off, or a value this version does not know, is left out.
const line = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ');

const presetAndModes = (ex: DegreeOptions) => [
  PRESET_NAMES[ex.preset],
  MODE_NAMES.filter(([m]) => ex.modes.includes(m))
    .map(([, name]) => name)
    .join('+'),
];

// the same precedence as the drone chips: "always" wins over "mix"
const drone = (ex: DegreeOptions) => `드론 ${ex.drone ? '항상' : ex.droneMix ? '섞기' : '끔'}`;

/** `크로매틱 · 장조+단조 · 드론 끔`, with `건반` in front when the piano keyboard answers. */
export function singleSummary(s: Settings): string {
  return line([s.single.keys && '건반', ...presetAndModes(s.single), drone(s.single)]);
}

/**
 * `다이아토닉 · 장조 · 3음 · 옥타브까지 · 드론 끔`. On the piano keyboard the octave is the
 * rule, so the line says nothing of it there and has room for `건반`.
 */
export function dictationSummary(s: Settings): string {
  const d = s.dictation;
  return line([d.keys && '건반', ...presetAndModes(d), `${d.length}음`, d.octave && !d.keys && '옥타브까지', drone(d)]);
}

/**
 * `Maj min dim aug sus · 기본 위치만 · 동시에`. The chords are named as the answer buttons
 * will be, so with sus4 and sus2 answered apart the line says `sus4 sus2`.
 */
export function chordSummary(s: Settings): string {
  const c = s.chord;
  const names = answerButtons(c.qualities, c.splitSus)
    .map((a) => CHORD_NAMES[a])
    .join(' ');
  return line([names, c.inversions ? '자리바꿈 포함' : '기본 위치만', PLAY_NAMES[c.play]]);
}

/** The chords of a set as the chips and the summary name them; in minor's numerals when only minor is in play. */
export function setName(set: ChordSet, modes: readonly Mode[]): string {
  const mode: Mode = modes.length === 1 && modes[0] === 'minor' ? 'minor' : 'major';
  const [first, second] = [rootsIn('three', mode), rootsIn('four', mode)];
  if (set === 'three') return first.map((r) => numeralOf(mode, r)).join(' ');
  if (set === 'four') return second.map((r) => numeralOf(mode, r)).join(' ');
  return '여섯 화음';
}

export const SOUND_NAMES: Record<Settings['progression']['sound'], string> = {
  mix: '섞기',
  piano: '피아노',
  pad: '패드',
  strings: '현악 합주',
};

/** `I IV V vi · 장조 · 화음 3개 · 소리 섞기` */
export function progressionSummary(s: Settings): string {
  const p = s.progression;
  const modes = MODE_NAMES.filter(([m]) => p.modes.includes(m))
    .map(([, name]) => name)
    .join('+');
  // en spaces: the line is set tight, and "I IV V" must not run together
  return line([setName(p.set, p.modes).replace(/ (?=[iIvV])/g, '\u2002'), modes, `화음 ${p.length}개`, p.sound === 'mix' ? '소리 섞기' : SOUND_NAMES[p.sound]]);
}

/** The chips of the chord card: five, because sus4 and sus2 go on and off together. */
export type ChordChip = Exclude<ChordAnswer, 'sus4' | 'sus2'>;

export const CHORD_CHIPS: readonly ChordChip[] = ['maj', 'min', 'dim', 'aug', 'sus'];

const chipOf = (q: Quality): ChordChip => (q === 'sus4' || q === 'sus2' ? 'sus' : q);

export const chordChipOn = (qualities: readonly Quality[], chip: ChordChip): boolean => qualities.some((q) => chipOf(q) === chip);

/**
 * The qualities in play after a tap on a chip, in the order of QUALITIES. Two chips always
 * stay on (one chord alone is no question): a tap that would leave fewer changes nothing.
 */
export function toggleChordChip(qualities: readonly Quality[], chip: ChordChip): Quality[] {
  const next = chordChipOn(qualities, chip) ? qualities.filter((q) => chipOf(q) !== chip) : [...qualities, ...QUALITIES.filter((q) => chipOf(q) === chip)];
  if (CHORD_CHIPS.filter((c) => chordChipOn(next, c)).length < 2) return [...qualities];
  return QUALITIES.filter((q) => next.includes(q));
}
