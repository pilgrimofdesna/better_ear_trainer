// Module 5: Continuous Pad Inner Chromatic Guide-Tone Tracking (`guidetone`)
// Plays 3–4 consecutive 4-voice `string_pad` chords where an inner voice (tenor = 1 or alto = 2,
// strictly framed between bass and soprano) traces a chromatic / stepwise line cliché or
// 3rd-7th guide-tone thread.

import { type Mode, pc, pick } from './theory';
import type { NoteEvent } from './context';
import type { GuideToneTrialPayload } from '../data/db';

interface GuideToneProgression {
  labels: string[];
  chords: [number, number, number, number][]; // strictly ascending [bass, tenor, alto, soprano]
  guideVoiceIndex: 1 | 2;
}

const PROGRESSIONS_4: Record<Mode, GuideToneProgression[]> = {
  major: [
    // 1. I -> Iaug -> IV -> iv (alto: 7 -> 8 -> 9 -> 8, soprano pedal 12, bass -12 -> -7)
    {
      labels: ['I', 'Iaug', 'IV', 'iv'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 4, 7, 12],
        [-12, 4, 8, 12],
        [-7, 5, 9, 12],
        [-7, 5, 8, 12],
      ],
    },
    // 2. I -> III7 -> vi7 -> I7 (alto: 7 -> 8 -> 9 -> 10, soprano 16 -> 14 -> 12 -> 16)
    {
      labels: ['I', 'III7', 'vi7', 'I7'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 4, 7, 16],
        [-8, 2, 8, 14],
        [-3, 4, 9, 12],
        [-12, 4, 10, 16],
      ],
    },
    // 3. IVM7 -> iv6 -> iii7 -> V7/ii (alto: 9 -> 8 -> 7 -> 6 = 6 -> b6 -> 5 -> #4 Royal Road cliché)
    {
      labels: ['IVM7', 'iv6', 'iii7', 'V7/ii'],
      guideVoiceIndex: 2,
      chords: [
        [-7, 0, 9, 16],
        [-7, 2, 8, 12],
        [-8, 2, 7, 11],
        [-3, 1, 6, 12], // A7(13)/#9? Use clean A7: [-3, 1, 7, 12] has 7; for 6 (F#) use V7/V (D7): [-10, 0, 6, 14]!
      ],
    },
    // 4. IM7 -> I7 -> IVM7 -> iv6 (alto: 11 -> 10 -> 9 -> 8 = 7 -> b7 -> 6 -> b6)
    {
      labels: ['IM7', 'I7', 'IVM7', 'iv6'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 4, 11, 16],
        [-12, 4, 10, 16],
        [-7, 4, 9, 16],
        [-7, 2, 8, 12],
      ],
    },
    // 5. ii7 -> V7 -> I7 -> IVM7 (tenor 3rd-7th chain: 0 -> -1 -> -2 -> -3 = 1 -> 7 -> b7 -> 6)
    {
      labels: ['ii7', 'V7', 'I7', 'IVM7'],
      guideVoiceIndex: 1,
      chords: [
        [-10, 0, 5, 9],
        [-5, -1, 5, 14],
        [-12, -2, 4, 7],
        [-7, -3, 4, 12],
      ],
    },
    // 6. I -> V7/V -> V7 -> I (alto: 7 -> 6 -> 5 -> 4 = 5 -> #4 -> 4 -> 3)
    {
      labels: ['I', 'V7/V', 'V7', 'I'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 0, 7, 16],
        [-10, 0, 6, 14],
        [-5, -1, 5, 14],
        [-12, 0, 4, 12],
      ],
    },
  ],
  minor: [
    // 1. im -> im(M7) -> im7 -> iv7 (alto: 12 -> 11 -> 10 -> 8 = 1 -> #7 -> b7 -> b6)
    {
      labels: ['im', 'im(M7)', 'im7', 'iv7'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 3, 12, 15],
        [-12, 3, 11, 15],
        [-12, 3, 10, 15],
        [-7, 3, 8, 15],
      ],
    },
    // 2. im -> im(#5) -> im6 -> im(#5) (alto: 7 -> 8 -> 9 -> 8 = 5 -> b6 -> 6 -> b6)
    {
      labels: ['im', 'im(♭6)', 'im6', 'im(♭6)'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 3, 7, 15],
        [-12, 3, 8, 15],
        [-12, 3, 9, 15],
        [-12, 3, 8, 15],
      ],
    },
    // 3. im -> V7/V -> iv -> im (alto: 7 -> 6 -> 5 -> 3 = 5 -> #4 -> 4 -> b3)
    {
      labels: ['im', 'V7/V', 'iv', 'im'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 0, 7, 15],
        [-10, 0, 6, 14],
        [-7, 0, 5, 12],
        [-12, 0, 3, 12],
      ],
    },
    // 4. im -> V7/iv -> iv -> V (tenor: 3 -> 4 -> 5 -> 7 = b3 -> 3 -> 4 -> 5)
    {
      labels: ['im', 'V7/iv', 'iv', 'V'],
      guideVoiceIndex: 1,
      chords: [
        [-12, 3, 7, 12],
        [-12, 4, 10, 12],
        [-7, 5, 8, 12],
        [-5, 7, 11, 14],
      ],
    },
    // 5. bVIM7 -> V7 -> im -> V7/iv (tenor: 3 -> 2 -> 3 -> 4 = b3 -> 2 -> b3 -> 3)
    {
      labels: ['♭VIM7', 'V7', 'im', 'V7/iv'],
      guideVoiceIndex: 1,
      chords: [
        [-4, 3, 7, 12],
        [-5, 2, 5, 11],
        [-12, 3, 7, 12],
        [-12, 4, 10, 12],
      ],
    },
  ],
};

// Clean chord #4 of progression #3 in Major to genuine V7/V (`D7`: D, C, F#, D = [-10, 0, 6, 14])
PROGRESSIONS_4.major[2] = {
  labels: ['IVM7', 'iv6', 'iii7', 'V7/V'],
  guideVoiceIndex: 2,
  chords: [
    [-7, 0, 9, 16],
    [-7, 2, 8, 12],
    [-8, 2, 7, 11],
    [-10, 0, 6, 14],
  ],
};

export function generateGuideToneQuestion(opts: {
  mode: Mode;
  length: 3 | 4;
  focusPc?: number | null;
}): { payload: GuideToneTrialPayload; chordDur: number } {
  const { mode, length } = opts;
  let pool = PROGRESSIONS_4[mode];
  if (opts.focusPc !== null && opts.focusPc !== undefined) {
    const focused = pool.filter((p) =>
      p.chords.slice(0, length).some((c) => pc(c[p.guideVoiceIndex]) === opts.focusPc),
    );
    if (focused.length) pool = focused;
  }
  const chosen = pick(pool);
  const chords = chosen.chords.slice(0, length).map((c) => [...c] as [number, number, number, number]);
  const labels = chosen.labels.slice(0, length);
  const guideSemis = chords.map((c) => c[chosen.guideVoiceIndex]);
  const guideDegrees = guideSemis.map(pc);

  const payload: GuideToneTrialPayload = {
    exercise: 'guidetone',
    progressionTag: labels.join(' → '),
    chordLabels: labels,
    chords,
    guideVoiceIndex: chosen.guideVoiceIndex,
    guideSemis,
    guideDegrees,
    envelope: 'string_pad',
  };

  return { payload, chordDur: 1.15 };
}

/**
 * Continuous string_pad progression events.
 * When `spotlightInner` is true (feedback replay), outer/other voices are attenuated and the
 * inner guide-tone line is doubled gently on `flute` so the user hears the hidden thread pop out.
 */
export function guideToneEvents(
  payload: GuideToneTrialPayload,
  chordDur = 1.15,
  spotlightInner = false,
): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = [];
  payload.chords.forEach((chord, ci) => {
    const t = ci * chordDur;
    const isLast = ci === payload.chords.length - 1;
    const dur = isLast ? chordDur * 1.35 : chordDur * 0.96;
    chord.forEach((semi, vi) => {
      const isGuide = vi === payload.guideVoiceIndex;
      events.push({
        semi,
        t,
        dur,
        vel: spotlightInner ? (isGuide ? 0.8 : 0.32) : vi === 0 ? 0.74 : 0.6,
        envelope: 'string_pad',
      });
      if (spotlightInner && isGuide) {
        events.push({
          semi,
          t,
          dur: dur * 0.92,
          vel: 0.72,
          timbre: 'flute',
        });
      }
    });
  });
  const total = (payload.chords.length - 1) * chordDur + chordDur * 1.35 + 0.35;
  return { events, length: total };
}
