// Module 4: Harmonic Pad -> Bass Sniping & 4-Note Extractive Arpeggiation (`pad`)
// Bridges Harmonic Fusion (Bregman, 1990; Huron, 2001) and Extractive Listening (Karpinski, 2000):
//   - Tier 1 (Stepping stone): Snipe lowest voice (`bassDegree`) + functional chord tag (`functionTag`).
//   - Tier 2 (Full Module 4): Phase 1 (Bass + Function) -> Phase 2 (No-replay bottom-to-top 4-note arpeggio).
//   - Includes root-position, 1st-inversion, and 2nd-inversion voicings (plus procedural Drop-2 / register
//     variants obeying the Low Interval Limit) so bass degree alone NEVER gives away chord identity by 1:1 bijection.

import { type Mode, pc, pick } from './theory';
import type { NoteEvent } from './context';
import type { PadTrialPayload } from '../data/db';

export interface PadChordDef {
  tag: string; // e.g. "IVM7", "V7/vi", "ivm6", "bVII7"
  secondary: boolean; // false = core diatonic 7ths, true = secondary dominants / borrowed chords
  voicings: [number, number, number, number][]; // strictly ascending [bass, inner1, inner2, top], 4 distinct pcs, bass < 0
}

/**
 * Low Interval Limit guard: when bass sits below G2 (`semi < -5`), require at least a perfect 4th
 * (`>= 5` semitones) between bass and tenor so fused sawtooth string pads never turn to sub-bass mud.
 */
export function obeysLowIntervalLimit(v: [number, number, number, number]): boolean {
  if (!(v[0] < v[1] && v[1] < v[2] && v[2] < v[3])) return false;
  if (v[0] >= 0 || v[0] < -14 || v[3] > 20) return false;
  if (v[0] < -5 && v[1] - v[0] < 5) return false;
  return new Set(v.map(pc)).size === 4;
}

export const PAD_CHORDS: Record<Mode, PadChordDef[]> = {
  major: [
    // Diatonic 4-note functions (root position + idiomatic piano inversions so bass pcs overlap!)
    {
      tag: 'IM7',
      secondary: false,
      voicings: [
        [-12, -1, 4, 7], // root (bass 0)
        [-12, 4, 7, 11], // root open (bass 0)
        [-8, -1, 0, 7], // 1st inv IM6/5 (bass 4 = mi, overlaps iii7 & V7/vi!)
        [-5, 0, 4, 11], // 2nd inv IM4/3 (bass 7 = sol, overlaps V7!)
      ],
    },
    {
      tag: 'ii7',
      secondary: false,
      voicings: [
        [-10, 0, 5, 9], // root (bass 2)
        [-10, -3, 0, 5], // root close-mid (bass 2, interval 7 >= 5)
        [-7, 0, 2, 9], // 1st inv ii6/5 (bass 5 = fa, overlaps IVM7 & ivm6!)
        [-3, 2, 5, 12], // 2nd inv ii4/3 (bass 9 = la, overlaps vi7!)
      ],
    },
    {
      tag: 'iii7',
      secondary: false,
      voicings: [
        [-8, -1, 2, 7], // root (bass 4 = mi)
        [-8, 2, 7, 11], // root open (bass 4)
        [-5, -1, 2, 4], // 1st inv iii6/5 (bass 7 = sol)
      ],
    },
    {
      tag: 'IVM7',
      secondary: false,
      voicings: [
        [-7, 0, 4, 9], // root (bass 5 = fa)
        [-7, 4, 9, 12], // root open (bass 5)
        [-3, 0, 4, 5], // 1st inv IV6/5 (bass 9 = la, overlaps vi7!)
        [-12, -3, 4, 5], // 2nd inv IV4/3 over tonic pedal register (bass 0 = do, overlaps IM7!)
      ],
    },
    {
      tag: 'V7',
      secondary: false,
      voicings: [
        [-5, -1, 2, 5], // root (bass 7 = sol)
        [-5, 2, 5, 11], // root open (bass 7)
        [-1, 2, 5, 7], // 1st inv V6/5 (bass 11 = ti, overlaps vii°7!)
        [-7, -1, 2, 7], // 3rd inv V4/2 (bass 5 = fa, overlaps IVM7 & ii6/5!)
      ],
    },
    {
      tag: 'vi7',
      secondary: false,
      voicings: [
        [-3, 0, 4, 7], // root (bass 9 = la)
        [-3, 4, 7, 12], // root open (bass 9)
        [-12, -3, 4, 7], // 1st inv vi6/5 (bass 0 = do, overlaps IM7!)
        [-8, 0, 7, 9], // 2nd inv vi4/3 (bass 4 = mi, overlaps iii7 & IM6/5!)
      ],
    },
    // Secondary dominants & borrowed romantic/anime harmonic vocabulary
    {
      tag: 'V7/vi',
      secondary: true,
      voicings: [
        [-8, -1, 2, 8], // root E7 (bass 4)
        [-8, 2, 8, 11], // root open (bass 4)
        [-4, -1, 2, 4], // 1st inv E7/G# (bass 8 = le/si#)
      ],
    },
    {
      tag: 'V7/V',
      secondary: true,
      voicings: [
        [-10, -3, 0, 6], // root D7 (bass 2, -10 to -3 is P5)
        [-10, 0, 6, 9], // root open (bass 2)
        [-6, 0, 2, 9], // 1st inv D7/F# (bass 6 = fi)
      ],
    },
    {
      tag: 'V7/IV',
      secondary: true,
      voicings: [
        [-12, -2, 4, 7], // root C7 (bass 0)
        [-12, 4, 7, 10], // root open (bass 0)
        [-8, -2, 0, 7], // 1st inv C7/E (bass 4)
      ],
    },
    {
      tag: 'ivm6',
      secondary: true,
      voicings: [
        [-7, 0, 2, 8], // Fm6 root open: F2-C3-D3-Ab3 (clean P5 bottom, zero mud!)
        [-7, 2, 8, 12], // Fm6 Drop-2: F2-D3-Ab3-C4
        [-4, 2, 5, 12], // Fm6/Ab (true iv65 first inversion, bass 8 = le!)
      ],
    },
    {
      tag: 'bVII7',
      secondary: true,
      voicings: [
        [-2, 2, 5, 8], // Bb7 root (bass 10)
        [-14, -7, 2, 8], // Bb1-F2-D3-Ab3 open root (clean P5 bottom, 4 distinct pcs)
        [-7, -2, 2, 8], // Bb7/F 2nd inv (bass 5 = fa)
      ],
    },
    {
      tag: 'vii°7',
      secondary: true,
      voicings: [
        [-1, 2, 5, 8], // B°7 (bass 11)
        [-10, -4, -1, 5], // D2-Ab2-B2-F3 (1st inv, interval 6 >= 5, bass 2)
        [-4, -1, 2, 5], // Ab2-B2-D3-F3 (bass 8)
      ],
    },
  ],
  minor: [
    {
      tag: 'im7',
      secondary: false,
      voicings: [
        [-12, -2, 3, 7], // root (bass 0)
        [-12, 3, 7, 10], // root open (bass 0)
        [-9, -2, 0, 7], // 1st inv (bass 3 = me, overlaps bIIIM7!)
        [-5, 0, 3, 10], // 2nd inv (bass 7 = sol, overlaps V7!)
      ],
    },
    {
      tag: 'iiø7',
      secondary: false,
      voicings: [
        [-10, -4, 0, 5], // root (bass 2, interval 6 >= 5)
        [-10, 0, 5, 8], // root open (bass 2)
        [-7, 0, 2, 8], // 1st inv iiø6/5 (bass 5 = fa, overlaps iv7!)
      ],
    },
    {
      tag: 'bIIIM7',
      secondary: false,
      voicings: [
        [-9, -2, 2, 7], // root (bass 3 = me)
        [-9, 2, 7, 10], // root open (bass 3)
        [-5, -2, 2, 3], // 1st inv (bass 7 = sol, overlaps V7 & im4/3!)
      ],
    },
    {
      tag: 'iv7',
      secondary: false,
      voicings: [
        [-7, 0, 3, 8], // root (bass 5 = fa)
        [-7, 3, 8, 12], // root open (bass 5, replaces muddy [-7,-4,0,3])
        [-4, 0, 3, 5], // 1st inv iv6/5 (bass 8 = le, overlaps bVIM7!)
      ],
    },
    {
      tag: 'V7',
      secondary: false,
      voicings: [
        [-5, -1, 2, 5], // root (bass 7 = sol)
        [-5, 2, 5, 11], // root open (bass 7)
        [-1, 2, 5, 7], // 1st inv V6/5 (bass 11 = ti, overlaps vii°7!)
        [-7, -1, 2, 7], // 3rd inv V4/2 (bass 5 = fa, overlaps iv7!)
      ],
    },
    {
      tag: 'bVIM7',
      secondary: false,
      voicings: [
        [-4, 0, 3, 7], // root (bass 8 = le)
        [-4, 3, 7, 12], // root open (bass 8)
        [-12, -4, 3, 7], // 1st inv (bass 0 = do, interval 8 >= 5, overlaps im7!)
      ],
    },
    {
      tag: 'V7/V',
      secondary: true,
      voicings: [
        [-10, -3, 0, 6],
        [-10, 0, 6, 9],
        [-6, 0, 2, 9], // 1st inv (bass 6)
      ],
    },
    {
      tag: 'V7/iv',
      secondary: true,
      voicings: [
        [-12, -2, 4, 7],
        [-12, 4, 7, 10],
        [-8, -2, 0, 7], // 1st inv (bass 4)
      ],
    },
    {
      tag: 'bVII7',
      secondary: true,
      voicings: [
        [-2, 2, 5, 8],
        [-14, -7, 2, 8], // Bb1-F2-D3-Ab3 (clean P5 bottom)
        [-7, -2, 2, 8], // 2nd inv (bass 5)
      ],
    },
    {
      tag: 'vii°7',
      secondary: true,
      voicings: [
        [-1, 2, 5, 8],
        [-10, -4, -1, 5],
        [-4, -1, 2, 5],
      ],
    },
  ],
};

/**
 * Expand a seed voicing with acoustically clean upper-voice redistributions (raising inner1 or inner2
 * by an octave into open/Drop-2 spacing) while preserving the bass note and Low Interval Limit.
 */
function expandVoicingVariants(seeds: [number, number, number, number][]): [number, number, number, number][] {
  const seen = new Set<string>();
  const out: [number, number, number, number][] = [];
  const add = (v: [number, number, number, number]) => {
    if (!obeysLowIntervalLimit(v)) return;
    const key = v.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };
  for (const s of seeds) {
    add(s);
    // Open / Drop-2 variant: lift inner1 (v[1]) up an octave and sort upper 3 voices
    const up1 = [s[0], ...[s[1] + 12, s[2], s[3]].sort((a, b) => a - b)] as [number, number, number, number];
    add(up1);
    // Drop-top variant: drop top voice an octave if it stays strictly above v[0]
    const downTop = [s[0], ...[s[1], s[2], s[3] - 12].sort((a, b) => a - b)] as [number, number, number, number];
    add(downTop);
  }
  return out.length ? out : seeds;
}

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
    // Backwards-compatible alias if historical weakness stored 'iv6'
    const normalizedTag = opts.focusTag === 'iv6' ? 'ivm6' : opts.focusTag;
    const byTag = pool.filter((c) => c.tag === normalizedTag);
    if (byTag.length) pool = byTag;
  } else if (opts.focusBassPc !== null && opts.focusBassPc !== undefined) {
    const byBass = pool.filter((c) => expandVoicingVariants(c.voicings).some((v) => pc(v[0]) === opts.focusBassPc));
    if (byBass.length) pool = byBass;
  }
  const chord = pick(pool);
  let voicings = expandVoicingVariants(chord.voicings);
  if (opts.focusBassPc !== null && opts.focusBassPc !== undefined && !opts.focusTag) {
    const matchingBass = voicings.filter((v) => pc(v[0]) === opts.focusBassPc);
    if (matchingBass.length) voicings = matchingBass;
  }
  const voicing = [...pick(voicings)] as [number, number, number, number];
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

/**
 * Compare the user's attempted 4-note extractive arpeggio directly against the target arpeggio
 * and fused pad so forward-model audiation errors are heard immediately.
 */
export function padCompareUserArpeggioEvents(
  userSemis: number[],
  targetVoicing: [number, number, number, number],
): { events: NoteEvent[]; length: number } {
  const step = 0.3;
  const userArp: NoteEvent[] = userSemis.map((semi, i) => ({
    semi,
    t: i * step,
    dur: 0.48,
    vel: 0.65,
    timbre: 'epiano',
  }));
  const offset = userSemis.length * step + 0.45;
  const target = padArpeggioThenFusedEvents(targetVoicing);
  const shiftedTarget = target.events.map((e) => ({ ...e, t: e.t + offset }));
  return { events: [...userArp, ...shiftedTarget], length: offset + target.length };
}
