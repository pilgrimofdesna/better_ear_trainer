import { signal, effect } from '@preact/signals';
import type { DegreePreset, LabelKind, Mode } from './music/theory';
import type { TimbreId } from './audio/timbres';
import type { ContextKind } from './music/context';

export interface ExerciseSettings {
  preset: DegreePreset;
  custom: number[];
  modes: Mode[];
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
  contextEvery: number; // play context before every Nth question (1 = always)
  contextKinds: ContextKind[];
  timbres: TimbreId[];
  detune: boolean; // ±50 cent continuous reference offset
  labels: 'number' | 'solfege' | 'both'; // unused since v0.2, kept so old saved settings still parse
  subLabel: 'pc' | 'solfege' | 'none'; // unused since v0.3 (see label / smallLabel)
  label: LabelKind; // big name on the answer buttons and in feedback
  smallLabel: LabelKind | 'none'; // small text under it
  autoNext: boolean;
  volume: number;
  fluteBreath: boolean; // breath noise in the soft flute (off since v0.6)
  autoCompare: boolean; // after a miss, play the answer given and then the right one
}

export const DEFAULTS: Settings = {
  single: { preset: 'diatonic', custom: [], modes: ['major'], octaves: [-1, 0, 1], drone: false, droneMix: false },
  dictation: { preset: 'diatonic', custom: [], modes: ['major'], length: 4, maxLeap: 7, firstHint: false, drone: false, droneMix: false, droneLevel: 0.5, droneFade: false, chromaticShare: 0.3, leapBias: 0.5, gap: 'none', answer: 'all', octave: false },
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
