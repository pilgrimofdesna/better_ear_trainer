// Module 4: Harmonic Pad -> Bass Sniping & 4-Note Extractive Arpeggiation (`pad`)
// Bridges Harmonic Fusion (Bregman, 1990; Huron, 2001) and Extractive Listening (Karpinski, 2000):
//   - Tier 1 (Stepping stone): Snipe lowest voice (`bassDegree`) + functional chord tag (`functionTag`).
//   - Tier 2 (Full Module 4): Phase 1 (Bass + Function) -> Phase 2 (No-replay bottom-to-top 4-note arpeggio).

import { type Mode, pc, pick } from './theory';
import type { NoteEvent } from './context';
import type { PadTrialPayload } from '../data/db';

export interface PadChordDef {
  tag: string; // e.g. "IVM7", "V7/vi", "iv6", "bVII7"
  secondary: boolean; // false = core diatonic 7ths, true = secondary dominants / borrowed chords
  voicings: [number, number, number, number][]; // strictly ascending [bass, inner1, inner2, top], 4 distinct pcs
}

export const PAD_CHORDS: Record<Mode, PadChordDef[]> = {
  major: [
    // Diatonic 4-note functions
    {
      tag: 'IM7',
      secondary: false,
      voicings: [
        [-12, -1, 4, 7],
        [-12, 4, 7, 11],
        [-12, 7, 11, 16],
      ],
    },
    {
      tag: 'ii7',
      secondary: false,
      voicings: [
        [-10, 0, 5, 9],
        [-10, -3, 0, 5],
        [-10, 5, 9, 12],
      ],
    },
    {
      tag: 'iii7',
      secondary: false,
      voicings: [
        [-8, -1, 2, 7],
        [-8, 2, 7, 11],
      ],
    },
    {
      tag: 'IVM7',
      secondary: false,
      voicings: [
        [-7, 0, 4, 9],
        [-7, 4, 9, 12],
        [-7, -3, 0, 4],
      ],
    },
    {
      tag: 'V7',
      secondary: false,
      voicings: [
        [-5, -1, 2, 5],
        [-5, 2, 5, 11],
        [-5, 5, 11, 14],
      ],
    },
    {
      tag: 'vi7',
      secondary: false,
      voicings: [
        [-3, 0, 4, 7],
        [-3, 4, 7, 12],
      ],
    },
    // Secondary dominants & borrowed romantic/anime harmonic vocabulary
    {
      tag: 'V7/vi',
      secondary: true,
      voicings: [
        [-8, -1, 2, 8],
        [-8, 2, 8, 11],
      ],
    },
    {
      tag: 'V7/V',
      secondary: true,
      voicings: [
        [-10, -3, 0, 6],
        [-10, 0, 6, 9],
      ],
    },
    {
      tag: 'V7/IV',
      secondary: true,
      voicings: [
        [-12, -2, 4, 7],
        [-12, 4, 7, 10],
      ],
    },
    {
      tag: 'iv6',
      secondary: true,
      voicings: [
        [-7, 0, 2, 8], // F - C - D - Ab (ivm6 nostalgic cadence)
        [-7, -4, 0, 2], // F - Ab - C - D
      ],
    },
    {
      tag: 'bVII7',
      secondary: true,
      voicings: [
        [-2, 2, 5, 8],
        [-14, -4, 2, 5],
      ],
    },
    {
      tag: 'vii°7',
      secondary: true,
      voicings: [
        [-1, 2, 5, 8],
        [-13, -4, 2, 5],
      ],
    },
  ],
  minor: [
    {
      tag: 'im7',
      secondary: false,
      voicings: [
        [-12, -2, 3, 7],
        [-12, 3, 7, 10],
      ],
    },
    {
      tag: 'iiø7',
      secondary: false,
      voicings: [
        [-10, -4, 0, 5],
        [-10, 0, 5, 8],
      ],
    },
    {
      tag: 'bIIIM7',
      secondary: false,
      voicings: [
        [-9, -2, 2, 7],
        [-9, 2, 7, 10],
      ],
    },
    {
      tag: 'iv7',
      secondary: false,
      voicings: [
        [-7, 0, 3, 8],
        [-7, -4, 0, 3],
      ],
    },
    {
      tag: 'V7',
      secondary: false,
      voicings: [
        [-5, -1, 2, 5],
        [-5, 2, 5, 11],
      ],
    },
    {
      tag: 'bVIM7',
      secondary: false,
      voicings: [
        [-4, 0, 3, 7],
        [-4, 3, 7, 12],
      ],
    },
    {
      tag: 'V7/V',
      secondary: true,
      voicings: [
        [-10, -3, 0, 6],
        [-10, 0, 6, 9],
      ],
    },
    {
      tag: 'V7/iv',
      secondary: true,
      voicings: [
        [-12, -2, 4, 7],
        [-12, 4, 7, 10],
      ],
    },
    {
      tag: 'bVII7',
      secondary: true,
      voicings: [
        [-2, 2, 5, 8],
        [-14, -4, 2, 5],
      ],
    },
    {
      tag: 'vii°7',
      secondary: true,
      voicings: [
        [-1, 2, 5, 8],
        [-13, -4, 2, 5],
      ],
    },
  ],
};

export function padFunctionChoices(mode: Mode, includeSecondary: boolean): string[] {
  return PAD_CHORDS[mode].filter((c) => includeSecondary || !c.secondary).map((c) => c.tag);
}

export function generatePadQuestion(opts: {
  mode: Mode;
  tier: 1 | 2;
  includeSecondary: boolean;
  focusTag?: string | null;
  focusBassPc?: number | null;
}): { payload: PadTrialPayload; functionChoices: string[] } {
  const { mode, tier, includeSecondary } = opts;
  let pool = PAD_CHORDS[mode].filter((c) => includeSecondary || !c.secondary);
  if (opts.focusTag) {
    const byTag = pool.filter((c) => c.tag === opts.focusTag);
    if (byTag.length) pool = byTag;
  } else if (opts.focusBassPc !== null && opts.focusBassPc !== undefined) {
    const byBass = pool.filter((c) => c.voicings.some((v) => pc(v[0]) === opts.focusBassPc));
    if (byBass.length) pool = byBass;
  }
  const chord = pick(pool);
  const voicing = [...pick(chord.voicings)] as [number, number, number, number];
  const arpeggioDegrees = voicing.map(pc);

  const payload: PadTrialPayload = {
    exercise: 'pad',
    tier,
    voicingSemis: voicing,
    chordFunctionTag: chord.tag,
    envelope: 'string_pad',
    responsePhases: {
      bassDegree: arpeggioDegrees[0],
      functionTag: chord.tag,
      arpeggioDegrees,
    },
  };

  return {
    payload,
    functionChoices: padFunctionChoices(mode, includeSecondary),
  };
}

/** Simultaneous 4-voice string_pad chord events (attack 180ms, sustain 1800ms, release 400ms). */
export function padChordEvents(voicingSemis: [number, number, number, number], dur = 1.8): { events: NoteEvent[]; length: number } {
  const events: NoteEvent[] = voicingSemis.map((semi, i) => ({
    semi,
    t: 0,
    dur,
    vel: i === 0 ? 0.78 : 0.62,
    envelope: 'string_pad',
  }));
  return { events, length: dur + 0.35 };
}

/** Bottom-to-top extractive arpeggio followed by fused string_pad chord for post-answer feedback. */
export function padArpeggioThenFusedEvents(voicingSemis: [number, number, number, number]): { events: NoteEvent[]; length: number } {
  const step = 0.32;
  const arp: NoteEvent[] = voicingSemis.map((semi, i) => ({
    semi,
    t: i * step,
    dur: 0.55,
    vel: 0.72,
    timbre: 'epiano',
  }));
  const fuseStart = 4 * step + 0.35;
  const fused: NoteEvent[] = voicingSemis.map((semi, i) => ({
    semi,
    t: fuseStart,
    dur: 1.3,
    vel: i === 0 ? 0.75 : 0.6,
    envelope: 'string_pad',
  }));
  return { events: [...arp, ...fused], length: fuseStart + 1.65 };
}
