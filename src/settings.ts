import { signal, effect } from '@preact/signals';
import type { DegreePreset, LabelKind, Mode } from './music/theory';
import type { TimbreId } from './audio/timbres';
import type { ContextKind } from './music/context';
import type { Quality } from './music/chords';
import type { ChordSet } from './music/progression';
import type { Exercise } from './data/db';

export interface ExerciseSettings {
  preset: DegreePreset;
  custom: number[];
  modes: Mode[];
  keys: boolean; // answer on a piano keyboard instead of the degree buttons (since v0.13); see session/keyboard.ts
}

export interface Settings {
  single: ExerciseSettings & { octaves: number[]; drone: boolean; droneMix: boolean };
  dictation: ExerciseSettings & {
    length: number;
    maxLeap: number;
    firstHint: boolean;
    drone: boolean; // tonic keeps sounding under the whole question
    droneMix: boolean; // a random half of the questions get the drone
    droneLevel: number; // 0..1
    droneFade: boolean; // fade it out over the session
    chromaticShare: number; // 0..1 share of melodies that contain a chromatic degree
    leapBias: number; // 0 = mostly steps, 1 = leaps as likely as steps
    gap: 'none' | 'rest' | 'tonic' | 'pause'; // between melody notes: nothing, a rest, or a soft tonic
    answer: 'all' | 'last' | 'mix'; // which notes are asked for
    octave: boolean; // answer the octave too; every move goes up or down with equal chance
  };
  chord: {
    qualities: Quality[]; // chords in play (sus4 and sus2 go together on the Home chip)
    splitSus: boolean; // answer sus4 and sus2 separately (they then stay in root position)
    inversions: boolean; // first and second inversions too
    play: 'block' | 'arp' | 'mix'; // struck together, rolled from the bottom, or either
    octaves: number[]; // registers of the root
  };
  progression: {
    // 화음 진행 듣기 (since v0.14); see music/progression.ts
    set: ChordSet; // chords in play: I IV V, with vi, or all six (in minor i iv V, with VI, or all six)
    modes: Mode[];
    length: number; // chords in a question
    sound: 'mix' | 'pad' | 'piano' | 'strings';
    unfold: boolean; // after a right answer, play the chords unpacked (풀어 듣기) before moving on
  };
  keyboard: {
    // answering on the piano keyboard, shared by the exercises that use it
    octave: boolean; // the key must be in the right octave too
    keySet: 'basic' | 'near' | 'all'; // signatures in play: up to 1, 3 or 6 sharps or flats
    shift: 'off' | 'half' | 'on'; // pitch: the piano's own, or the whole keyboard moved by up to 50 cents (in half the keys, in all)
    piano: boolean; // every key in the piano voice instead of a drawn one (since v0.14), for practice meant for the real instrument
  };
  strings: {
    // how the bowed voices play (since v0.15); see audio/strings.ts
    slide: 'off' | 'some' | 'more'; // from one note into the next
    vibrato: boolean;
  };
  homeOpen?: Exercise | null; // which Home card shows its options
  contextEvery: number; // play context before every Nth question (1 = always); keyboard answers play it once per key instead
  contextKinds: ContextKind[];
  timbres: TimbreId[];
  detune: boolean; // ±50 cent continuous reference offset (the keyboard has its own, keyboard.shift)
  labels: 'number' | 'solfege' | 'both'; // unused since v0.2, kept so old saved settings still parse
  subLabel: 'pc' | 'solfege' | 'none'; // unused since v0.3 (see label / smallLabel)
  label: LabelKind; // big name on the answer buttons and in feedback
  smallLabel: LabelKind | 'none'; // small text under it
  autoNext: boolean;
  volume: number;
  fluteBreath: boolean; // breath noise in the soft flute (off since v0.6)
  autoCompare: boolean; // after a miss, play the right answer and the one given side by side
  vibrate: boolean; // a tick at every answer tap, and a double one at a miss
  rescue: boolean; // after two misses in a row in a held key, play its context before the next question (since v0.14; stats.ts keyHold says why)
  exam: boolean; // 시험 모드 (since v0.12): nothing says what the answer was or whether it was right; see session/exam.ts
}

export const DEFAULTS: Settings = {
  single: { preset: 'diatonic', custom: [], modes: ['major'], keys: false, octaves: [-1, 0, 1], drone: false, droneMix: false },
  dictation: { preset: 'diatonic', custom: [], modes: ['major'], keys: false, length: 4, maxLeap: 7, firstHint: false, drone: false, droneMix: false, droneLevel: 0.5, droneFade: false, chromaticShare: 0.3, leapBias: 0.5, gap: 'none', answer: 'all', octave: false },
  chord: { qualities: ['maj', 'min', 'dim', 'aug', 'sus4', 'sus2'], splitSus: false, inversions: false, play: 'block', octaves: [0, 1] },
  progression: { set: 'four', modes: ['major'], length: 3, sound: 'mix', unfold: true },
  keyboard: { octave: true, keySet: 'basic', shift: 'off', piano: false },
  strings: { slide: 'some', vibrato: true }, // heard only once one of these voices is switched on
  homeOpen: null,
  contextEvery: 1,
  contextKinds: ['cadence', 'drone', 'scale', 'arpeggio'],
  timbres: ['glass', 'epiano', 'musicbox', 'harp', 'flute'],
  detune: true,
  labels: 'both',
  subLabel: 'pc',
  label: 'degree',
  smallLabel: 'movable0',
  autoNext: true,
  volume: 0.9,
  fluteBreath: false,
  autoCompare: true,
  vibrate: true,
  rescue: false, // opt-in, like the next one
  exam: false, // opt-in: the log is compared across months, so practice stays as it was
};

const KEY = 'stellar-ear.settings.v1';

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        ...DEFAULTS,
        ...s,
        single: { ...DEFAULTS.single, ...s.single },
        dictation: { ...DEFAULTS.dictation, ...s.dictation },
        chord: { ...DEFAULTS.chord, ...s.chord },
        progression: { ...DEFAULTS.progression, ...s.progression },
        keyboard: { ...DEFAULTS.keyboard, ...s.keyboard },
        strings: { ...DEFAULTS.strings, ...s.strings },
      };
    }
  } catch {
    /* private mode or corrupt: use defaults */
  }
  return structuredClone(DEFAULTS);
}

export const settings = signal<Settings>(load());

effect(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings.value));
  } catch {
    /* ignore */
  }
});

export function patch(fn: (s: Settings) => void) {
  const next = structuredClone(settings.value);
  fn(next);
  settings.value = next;
}

// Which exercise was practised last, so the stats page opens on it.
const LAST_KEY = 'stellar-ear.lastExercise';
export function lastExercise(): Exercise {
  try {
    const v = localStorage.getItem(LAST_KEY);
    if (v === 'single' || v === 'dictation' || v === 'chord' || v === 'progression') return v;
  } catch {
    /* ignore */
  }
  return 'single';
}
export function rememberExercise(e: Exercise) {
  try {
    localStorage.setItem(LAST_KEY, e);
  } catch {
    /* ignore */
  }
}
