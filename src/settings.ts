import { signal, effect } from '@preact/signals';
import type { DegreePreset, LabelKind, Mode } from './music/theory';
import type { TimbreId } from './audio/timbres';
import type { ContextKind } from './music/context';
import type { DictationGrammarSettings } from './data/db';

export interface ExerciseSettings {
  preset: DegreePreset;
  custom: number[];
  modes: Mode[];
}

export interface Poly2Settings {
  modes: Mode[];
  stage: 1 | 2; // 1: flute + epiano 1:1, 2: epiano + epiano (1:1 & 2:1 oblique/contrary)
  length: 2 | 3;
  singlePlayStrict: boolean; // Module 3: allow listening only once before answering
  echoicLockMs: number;
}

export interface PadSettings {
  modes: Mode[];
  tier: 1 | 2; // 1: Bass + Function tag (stepping stone), 2: + 4-note extractive arpeggio
  includeSecondary: boolean; // include V7/vi, V7/V, V7/IV, ivm6, bVII7, vii°7
  echoicLockMs: number;
}

export interface GuideToneSettings {
  modes: Mode[];
  length: 3 | 4;
  echoicLockMs: number;
}

export interface Settings {
  single: ExerciseSettings & {
    octaves: number[];
    drone: boolean;
    droneMix: boolean;
    pairOrthogonal: boolean; // opt-in: force ±1 octave & different timbre on pairPos=1 contrast pairs
  };
  dictation: ExerciseSettings & {
    length: number;
    maxLeap: number;
    firstHint: boolean;
    drone: boolean; // tonic keeps sounding under the whole question
    droneMix: boolean; // a random half of the questions get the drone
    droneLevel: number; // 0..1
    droneFade: boolean; // fade it out over the session
    allowDoWithDrone: boolean; // v0.11 fix: keep degree 0 (do) in pool/choices even when drone is on
    chromaticShare: number; // 0..1 share of melodies that contain a chromatic degree (free mode)
    clearKeyShare: number; // 0..1 share of free-mode melodies required to have clear key (melodyKeyRank <= 3)
    leapBias: number; // 0 = mostly steps, 1 = leaps as likely as steps
    gap: 'none' | 'rest' | 'tonic' | 'pause'; // between melody notes: nothing, a rest, or a soft tonic
    answer: 'all' | 'last' | 'mix' | 'sperling'; // which notes are asked for ('sperling' = post-cue partial/reverse)
    octave: boolean; // answer the octave too
    octaveLimitLeap: boolean; // v0.11 fix: enforce maxLeap on final octave-displaced target contour
    pairOrthogonal: boolean; // opt-in: orthogonal timbre on dictation contrast pairs
    grammar: DictationGrammarSettings;
  };
  poly2: Poly2Settings;
  pad: PadSettings;
  guidetone: GuideToneSettings;
  contextEvery: number; // play context before every Nth question (1 = always)
  modeBlockSize: number; // 1 = random mode switch per key, 6 = lock major/minor for at least 6 questions
  useEmaSampler: boolean; // opt-in: use EMA 12x12 Boltzmann softmax active confusion sampler on biased slots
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
  keepAlive: boolean; // opt-in: 0.0001 silent gain node to prevent Bluetooth/WebView sink sleep
}

export const DEFAULT_GRAMMAR: DictationGrammarSettings = {
  enabled: false,
  stage: 1,
  maxChromaticNotes: 1,
  maxKeyRank: 1,
  minLogLikelihoodMargin: 0.08,
  adaptiveIoi: false,
  adaptiveIoiMs: 800,
  echoicLockMs: 0,
  partialReportProb: 0.2,
  contextBlockSize: 6,
  contextDecayBlock: false,
};

export const DEFAULTS: Settings = {
  single: {
    preset: 'diatonic',
    custom: [],
    modes: ['major'],
    octaves: [-1, 0, 1],
    drone: false,
    droneMix: false,
    pairOrthogonal: false,
  },
  dictation: {
    preset: 'diatonic',
    custom: [],
    modes: ['major'],
    length: 4,
    maxLeap: 7,
    firstHint: false,
    drone: false,
    droneMix: false,
    droneLevel: 0.5,
    droneFade: false,
    allowDoWithDrone: true,
    chromaticShare: 0.3,
    clearKeyShare: 0,
    leapBias: 0.5,
    gap: 'none',
    answer: 'all',
    octave: false,
    octaveLimitLeap: true,
    pairOrthogonal: false,
    grammar: structuredClone(DEFAULT_GRAMMAR),
  },
  poly2: {
    modes: ['major'],
    stage: 1,
    length: 3,
    singlePlayStrict: true,
    echoicLockMs: 0,
  },
  pad: {
    modes: ['major'],
    tier: 1,
    includeSecondary: true,
    echoicLockMs: 0,
  },
  guidetone: {
    modes: ['major'],
    length: 4,
    echoicLockMs: 0,
  },
  contextEvery: 1,
  modeBlockSize: 1,
  useEmaSampler: false,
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
  keepAlive: false,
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
        dictation: {
          ...DEFAULTS.dictation,
          ...s.dictation,
          grammar: { ...DEFAULT_GRAMMAR, ...(s.dictation?.grammar ?? {}) },
        },
        poly2: { ...DEFAULTS.poly2, ...(s.poly2 ?? {}) },
        pad: { ...DEFAULTS.pad, ...(s.pad ?? {}) },
        guidetone: { ...DEFAULTS.guidetone, ...(s.guidetone ?? {}) },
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
