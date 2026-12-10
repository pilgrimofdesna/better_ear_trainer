// Module 5: Continuous Pad Inner Chromatic Guide-Tone Tracking (`guidetone`)
// Plays 3–4 consecutive 4-voice `string_pad` chords where a single designated inner voice
// (`guideVoiceIndex`: 1 = tenor / lower inner voice, 2 = alto / upper inner voice) traces a
// chromatic or stepwise line cliché / 3rd-7th guide-tone thread while the other inner voice
// remains oblique/stationary (common-tone anchor) so the target stream is 100% identifiable.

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
    // 1. I -> Iaug -> IV -> iv (alto: 7 -> 8 -> 9 -> 8, tenor oblique 4/5? Keep tenor common-tone 0 = do!)
    {
      labels: ['I', 'Iaug', 'IV', 'iv'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 0, 7, 16],
        [-12, 0, 8, 16],
        [-7, 0, 9, 17],
        [-7, 0, 8, 17],
      ],
    },
    // 2. I -> III7 -> vi7 -> I7 (alto: 7 -> 8 -> 9 -> 10, tenor stationary 4 = mi)
    {
      labels: ['I', 'III7', 'vi7', 'I7'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 4, 7, 16],
        [-8, 4, 8, 14],
        [-3, 4, 9, 12],
        [-12, 4, 10, 16],
      ],
    },
    // 3. IVM7 -> ivm6 -> I/E -> V7/V (alto: 9 -> 8 -> 7 -> 6 = 6 -> b6 -> 5 -> #4, tenor stationary 0 = do)
    {
      labels: ['IVM7', 'ivm6', 'I6', 'V7/V'],
      guideVoiceIndex: 2,
      chords: [
        [-7, 0, 9, 16],
        [-7, 0, 8, 14],
        [-8, 0, 7, 12],
        [-10, 0, 6, 14],
      ],
    },
    // 4. IM7 -> I7 -> IVM7 -> ivm6 (alto: 11 -> 10 -> 9 -> 8 = 7 -> b7 -> 6 -> b6, tenor pedal 4->4->4->2? Keep tenor 0!)
    {
      labels: ['IM7', 'I7', 'IVM7', 'ivm6'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 4, 11, 16],
        [-12, 4, 10, 16],
        [-7, 0, 9, 16],
        [-7, 0, 8, 14],
      ],
    },
    // 5. ii7 -> V7 -> I7 -> IVM7 (tenor 3rd-7th chain: 0 -> -1 -> -2 -> -3 = 1 -> 7 -> b7 -> 6; alto pedal 5->5->4->4? Keep alto common 9/7/4!)
    {
      labels: ['ii7', 'V7', 'I7', 'IVM7'],
      guideVoiceIndex: 1,
      chords: [
        [-10, 0, 5, 14],
        [-5, -1, 5, 14],
        [-12, -2, 4, 12],
        [-7, -3, 4, 12],
      ],
    },
    // 6. I -> V7/V -> V7 -> I (alto: 7 -> 6 -> 5 -> 4 = 5 -> #4 -> 4 -> 3, tenor pedal 0 -> 0 -> -1? Keep tenor 0/2 minimal!)
    {
      labels: ['I', 'V7/V', 'V7/G', 'I'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 0, 7, 16],
        [-10, 0, 6, 14],
        [-5, -1, 5, 14],
        [-12, 0, 4, 12],
      ],
    },
    // 7. vi -> vi(M7) -> vi7 -> vi6 (alto James-Bond/anime minor-relative cliché: 9 -> 8 -> 7 -> 6, tenor pedal 0 = do)
    {
      labels: ['vi', 'vi(M7)', 'vi7', 'V7/V'],
      guideVoiceIndex: 2,
      chords: [
        [-3, 0, 9, 16],
        [-3, 0, 8, 16],
        [-3, 0, 7, 16],
        [-10, 0, 6, 14],
      ],
    },
    // 8. I -> #ii°7 -> ii7 -> I6 (tenor chromatic/stepwise descent 4 -> 3 -> 2 -> 0, alto common-tone 7/6/9/7)
    {
      labels: ['I', '♯ii°7', 'ii7', 'I6'],
      guideVoiceIndex: 1,
      chords: [
        [-12, 4, 7, 12],
        [-9, 3, 6, 12],
        [-10, 2, 9, 12],
        [-8, 0, 7, 12],
      ],
    },
    // 9. IV -> V7/vi -> vi -> Vm7/IV (alto rising chromatic: 5 -> 6 -> 7 -> 8? Use 4 -> 5 -> 6 -> 7: I -> IV -> V7/V -> V!)
    {
      labels: ['I', 'IV', 'V7/V', 'V'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 0, 4, 12],
        [-7, 0, 5, 12],
        [-10, 0, 6, 14],
        [-5, -1, 7, 14],
      ],
    },
    // 10. Tenor rising chromatic 4 -> 5 -> 6 -> 7 under high soprano pedal 12
    {
      labels: ['I', 'IV', 'V7/V', 'sus→V'],
      guideVoiceIndex: 1,
      chords: [
        [-12, 4, 7, 12],
        [-7, 5, 9, 12],
        [-10, 6, 9, 14],
        [-5, 7, 11, 14],
      ],
    },
  ],
  minor: [
    // 1. im -> im(M7) -> im7 -> iv7 (alto: 12 -> 11 -> 10 -> 8 = 1 -> #7 -> b7 -> b6, tenor stationary 3 = me)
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
    // 2. im -> im(b6) -> im6 -> im(b6) (alto: 7 -> 8 -> 9 -> 8 = 5 -> b6 -> 6 -> b6, tenor stationary 3 = me)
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
    // 3. im -> V7/V -> iv -> im (alto: 7 -> 6 -> 5 -> 3 = 5 -> #4 -> 4 -> b3, tenor stationary 0 = do)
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
    // 4. im -> V7/iv -> iv -> V7 (tenor: 3 -> 4 -> 5 -> 7 = b3 -> 3 -> 4 -> 5, alto pedal 12 -> 12 -> 12 -> 11)
    {
      labels: ['im', 'V7/iv', 'iv', 'V'],
      guideVoiceIndex: 1,
      chords: [
        [-12, 3, 12, 15],
        [-2, 4, 12, 16],
        [-7, 5, 12, 17],
        [-5, 7, 11, 14],
      ],
    },
    // 5. bVIM7 -> V7 -> im -> V7/iv (tenor: 3 -> 2 -> 3 -> 4 = b3 -> 2 -> b3 -> 3, alto stationary 7 = sol!)
    {
      labels: ['♭VIM7', 'V7', 'im', 'V7/iv'],
      guideVoiceIndex: 1,
      chords: [
        [-4, 3, 7, 12],
        [-5, 2, 7, 11],
        [-12, 3, 7, 12],
        [-12, 4, 7, 10],
      ],
    },
    // 6. iv -> im/Eb -> iiø7 -> V7 (alto: 8 -> 7 -> 8 -> 11? Stepwise <=2: 8 -> 7 -> 6 -> 7: iv -> im -> V7/V -> V!)
    {
      labels: ['iv', 'im', 'V7/V', 'V'],
      guideVoiceIndex: 2,
      chords: [
        [-7, 0, 8, 12],
        [-12, 0, 7, 15],
        [-10, 0, 6, 14],
        [-5, -1, 7, 14],
      ],
    },
    // 7. im -> bVII7 -> bVIM7 -> V7 (tenor lament: 0 -> -2 -> -4 -> -1? -4 to -1 is 3; use alto: 12 -> 10 -> 8 -> 7 = 8 -> b7 -> b6 -> 5, tenor pedal 3/2)
    {
      labels: ['im', '♭VII', '♭VIM7', 'V'],
      guideVoiceIndex: 2,
      chords: [
        [-12, 3, 12, 15],
        [-2, 2, 10, 14],
        [-4, 3, 8, 12],
        [-5, 2, 7, 11],
      ],
    },
    // 8. Tenor chromatic descent 0 -> -1 -> -2 -> -4 (1 -> #7 -> b7 -> b6) under stationary alto 7 = sol
    {
      labels: ['im', 'V6/5', 'im7/B♭', '♭VIM7'],
      guideVoiceIndex: 1,
      chords: [
        [-12, 0, 7, 15],
        [-5, -1, 7, 14],
        [-10, -2, 7, 15],
        [-8, -4, 7, 12],
      ],
    },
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
