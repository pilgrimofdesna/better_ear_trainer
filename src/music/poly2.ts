// Module 3: Low-Voice-First 2-Voice Outer Counterpoint (`poly2`)
// Partimento & Galant outer-voice schemata (Gjerdingen, 2007; Sanguinetti, 2012) with
// High-Voice Superiority compensation (Trainor et al., 2014):
//   - Stage 1: Heterogeneous timbres (flute upper + epiano lower), 1:1 rhythmic motion.
//   - Stage 2: Homogeneous timbre (epiano + epiano), 1:1 & 2:1 florid oblique/contrary motion.
//   - Retrieval order is strictly `low_first` (lower voice entered before upper voice).

import { type Mode, pc, pick } from './theory';
import type { NoteEvent } from './context';
import type { TimbreId } from '../audio/timbres';
import type { Poly2TrialPayload } from '../data/db';

export type Poly2Motion = 'contrary' | 'oblique' | 'parallel_3_6';

interface Poly2Schema {
  motion: Poly2Motion;
  subdivision: '1:1' | '2:1';
  lower: number[]; // semitones from tonic, around [-12 .. +8]
  upper: number[]; // semitones from tonic, around [+9 .. +21], strictly above lower
  chromatic?: boolean;
}

const SCHEMAS_LEN3: Record<Mode, Poly2Schema[]> = {
  major: [
    // Contrary motion (voice exchange, cadential wedge, chromatic wedge)
    { motion: 'contrary', subdivision: '1:1', lower: [0, 2, 4], upper: [16, 14, 12] }, // 1-2-3 vs 3-2-1
    { motion: 'contrary', subdivision: '1:1', lower: [4, 2, 0], upper: [12, 14, 16] }, // 3-2-1 vs 1-2-3
    { motion: 'contrary', subdivision: '1:1', lower: [-7, -5, 0], upper: [16, 14, 12] }, // 4-5-1 vs 3-2-1
    { motion: 'contrary', subdivision: '1:1', lower: [2, -1, 0], upper: [14, 17, 16] }, // 2-7-1 vs 2-4-3
    { motion: 'contrary', subdivision: '1:1', lower: [5, 6, 7], upper: [16, 15, 14], chromatic: true }, // 4-#4-5 vs 3-#2-2
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7, 0], upper: [12, 14, 16], chromatic: true }, // b6-5-1 vs 1-2-3
    // Oblique motion (tonic/dominant pedal)
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0, 0], upper: [16, 14, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5, -5], upper: [12, 11, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 2, 4], upper: [19, 19, 19] }, // sol pedal over 1-2-3
    { motion: 'oblique', subdivision: '1:1', lower: [4, 5, 7], upper: [12, 12, 12] }, // do pedal over 3-4-5
    // Parallel 3rds/10ths & 6ths (Prinner / Fauxbourdon)
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, -1, -3], upper: [16, 14, 12] }, // 10ths: 1-7-6 vs 3-2-1
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [5, 4, 2], upper: [21, 19, 17] }, // 10ths: 4-3-2 vs 6-5-4
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [4, 2, 0], upper: [12, 11, 9] }, // 6ths: 3-2-1 vs 1-7-6
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [7, 5, 4], upper: [16, 14, 12] }, // 6ths: 5-4-3 vs 3-2-1
    // Stage 2 florid 2:1 (one voice moves twice while the other sustains/steps)
    { motion: 'oblique', subdivision: '2:1', lower: [0, -5], upper: [16, 14, 12] },
    { motion: 'contrary', subdivision: '2:1', lower: [0, 4, 7], upper: [16, 12] },
    { motion: 'contrary', subdivision: '2:1', lower: [5, 6, 7], upper: [17, 14], chromatic: true },
  ],
  minor: [
    { motion: 'contrary', subdivision: '1:1', lower: [0, 2, 3], upper: [15, 14, 12] }, // 1-2-b3 vs b3-2-1
    { motion: 'contrary', subdivision: '1:1', lower: [3, 2, 0], upper: [12, 14, 15] }, // b3-2-1 vs 1-2-b3
    { motion: 'contrary', subdivision: '1:1', lower: [-7, -5, 0], upper: [15, 14, 12] }, // 4-5-1 vs b3-2-1
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7, 0], upper: [12, 11, 12], chromatic: true }, // b6-5-1 vs 1-#7-1
    { motion: 'contrary', subdivision: '1:1', lower: [5, 6, 7], upper: [15, 14, 11], chromatic: true }, // 4-#4-5 vs b3-2-#7
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0, 0], upper: [15, 14, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5, -5], upper: [12, 11, 12], chromatic: true },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 2, 3], upper: [19, 19, 19] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [3, 2, 0], upper: [12, 10, 8] }, // 6ths: b3-2-1 vs 1-b7-b6
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [7, 5, 3], upper: [15, 14, 12] }, // 6ths: 5-4-b3 vs b3-2-1
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, -2, -4], upper: [15, 14, 12] }, // 10ths: 1-b7-b6 vs b3-2-1
    // Stage 2 florid 2:1
    { motion: 'oblique', subdivision: '2:1', lower: [0, -5], upper: [15, 14, 11], chromatic: true },
    { motion: 'contrary', subdivision: '2:1', lower: [8, 6, 7], upper: [12, 14], chromatic: true },
  ],
};

const SCHEMAS_LEN2: Record<Mode, Poly2Schema[]> = {
  major: [
    { motion: 'contrary', subdivision: '1:1', lower: [2, 0], upper: [11, 12] }, // Clausula vera: 2->1 vs 7->1
    { motion: 'contrary', subdivision: '1:1', lower: [-1, 0], upper: [14, 12] }, // 7->1 vs 2->1
    { motion: 'contrary', subdivision: '1:1', lower: [5, 4], upper: [11, 12] }, // 4->3 vs 7->1 (tritone resolution)
    { motion: 'contrary', subdivision: '1:1', lower: [-1, -3], upper: [17, 16] }, // 7->6 vs 4->3 (deceptive)
    { motion: 'contrary', subdivision: '1:1', lower: [6, 7], upper: [16, 14], chromatic: true }, // #4->5 vs 3->2
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7], upper: [11, 14], chromatic: true }, // b6->5 vs 7->2
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0], upper: [11, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5], upper: [17, 16] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, 2], upper: [16, 17] }, // 1->2 vs 3->4
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [4, 2], upper: [12, 11] }, // 3->2 vs 1->7
  ],
  minor: [
    { motion: 'contrary', subdivision: '1:1', lower: [2, 0], upper: [11, 12], chromatic: true }, // 2->1 vs #7->1
    { motion: 'contrary', subdivision: '1:1', lower: [-1, 0], upper: [14, 12], chromatic: true }, // #7->1 vs 2->1
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7], upper: [11, 12], chromatic: true }, // b6->5 vs #7->1
    { motion: 'contrary', subdivision: '1:1', lower: [5, 3], upper: [11, 12], chromatic: true }, // 4->b3 vs #7->1
    { motion: 'contrary', subdivision: '1:1', lower: [6, 7], upper: [15, 14], chromatic: true }, // #4->5 vs b3->2
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0], upper: [15, 14] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5], upper: [13, 12], chromatic: true }, // b2->1 over 5
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [3, 2], upper: [12, 10] }, // b3->2 vs 1->b7
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, 2], upper: [15, 17] }, // 1->2 vs b3->4
  ],
};

export interface Poly2Generated {
  payload: Poly2TrialPayload;
  target: number[]; // [...lowerVoice, ...upperVoice] in low_first retrieval order
  beatDur: number; // seconds per beat
}

export function generatePoly2(opts: { mode: Mode; stage: 1 | 2; length: 2 | 3; focusPc?: number | null }): Poly2Generated {
  const { mode, stage, length } = opts;
  const src = length === 2 ? SCHEMAS_LEN2[mode] : SCHEMAS_LEN3[mode];
  // Stage 1 uses 1:1 schemas (mostly diatonic/basic); Stage 2 unlocks 2:1 florid & full chromaticism
  let cands = stage === 1 ? src.filter((s) => s.subdivision === '1:1') : src;
  if (opts.focusPc !== null && opts.focusPc !== undefined) {
    const focused = cands.filter(
      (s) => s.lower.some((x) => pc(x) === opts.focusPc) || s.upper.some((x) => pc(x) === opts.focusPc),
    );
    if (focused.length) cands = focused;
  }
  const chosen = pick(cands);
  const upperTimbre: TimbreId = stage === 1 ? 'flute' : 'epiano';
  const lowerTimbre: TimbreId = 'epiano';
  const beatDur = stage === 1 ? 0.78 : 0.72;

  const payload: Poly2TrialPayload = {
    exercise: 'poly2',
    stage,
    length,
    subdivision: chosen.subdivision,
    motionType: chosen.motion,
    upperVoice: [...chosen.upper],
    lowerVoice: [...chosen.lower],
    upperTimbre,
    lowerTimbre,
    inputOrder: 'low_first',
  };

  return {
    payload,
    target: [...chosen.lower, ...chosen.upper],
    beatDur,
  };
}

/** Build synchronized 2-voice Web Audio NoteEvents for a `poly2` trial (or solo voice audition). */
export function poly2Events(
  payload: Poly2TrialPayload,
  beatDur = 0.75,
  which: 'both' | 'lower' | 'upper' = 'both',
): { events: NoteEvent[]; length: number } {
  const totalSpan = Math.max(payload.lowerVoice.length, payload.upperVoice.length) * beatDur;
  const events: NoteEvent[] = [];

  if (which === 'both' || which === 'lower') {
    const step = totalSpan / payload.lowerVoice.length;
    payload.lowerVoice.forEach((semi, i) => {
      const isLast = i === payload.lowerVoice.length - 1;
      events.push({
        semi,
        t: i * step,
        dur: isLast ? step * 1.25 : step * 0.94,
        vel: 0.78, // slightly firmer bass so phone/earbud low voice is crystal clear
        timbre: payload.lowerTimbre as TimbreId,
      });
    });
  }

  if (which === 'both' || which === 'upper') {
    const step = totalSpan / payload.upperVoice.length;
    payload.upperVoice.forEach((semi, i) => {
      const isLast = i === payload.upperVoice.length - 1;
      events.push({
        semi,
        t: i * step,
        dur: isLast ? step * 1.25 : step * 0.94,
        vel: 0.62, // balanced against high-voice superiority
        timbre: payload.upperTimbre as TimbreId,
      });
    });
  }

  const maxEnd = events.reduce((m, e) => Math.max(m, e.t + e.dur), 0);
  return { events, length: maxEnd };
}
