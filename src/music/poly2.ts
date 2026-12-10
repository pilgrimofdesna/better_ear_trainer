// Module 3: Low-Voice-First 2-Voice Outer Counterpoint (`poly2`)
// Partimento & Galant outer-voice schemata (Gjerdingen, 2007; Sanguinetti, 2012) with
// High-Voice Superiority compensation (Trainor et al., 2014):
//   - Stage 1: Heterogeneous timbres (flute upper + epiano lower), 1:1 rhythmic motion.
//   - Stage 2: Homogeneous timbre (epiano + epiano), 1:1 & genuine duple 2:1 species counterpoint.
//   - Combines canonical Galant/Partimento schemata with procedural scale-step counterpoint so
//     patterns cannot be memorized by rote.
//   - Retrieval order is strictly `low_first` (lower voice entered before upper voice).

import { type Mode, SCALES, pc, pick } from './theory';
import type { NoteEvent } from './context';
import type { TimbreId } from '../audio/timbres';
import type { Poly2TrialPayload } from '../data/db';

export type Poly2Motion = 'contrary' | 'oblique' | 'parallel_3_6';

interface Poly2Schema {
  motion: Poly2Motion;
  subdivision: '1:1' | '2:1';
  lower: number[]; // semitones from tonic, around [-12 .. +8]
  upper: number[]; // semitones from tonic, around [+9 .. +22], strictly above lower
  lowerBeats?: number[]; // explicit duple beat grid; defaults to [0, 1, ...]
  upperBeats?: number[];
  chromatic?: boolean;
}

// Consonant vertical pitch-class intervals allowed on strong/arrival beats (3rds, 5ths, 6ths, 8ves)
const CONSONANT_MOD12 = new Set([0, 3, 4, 7, 8, 9]);

const SCHEMAS_LEN3: Record<Mode, Poly2Schema[]> = {
  major: [
    // Contrary motion (voice exchange, cadential wedge, chromatic wedge)
    { motion: 'contrary', subdivision: '1:1', lower: [0, 2, 4], upper: [16, 14, 12] },
    { motion: 'contrary', subdivision: '1:1', lower: [4, 2, 0], upper: [12, 14, 16] },
    { motion: 'contrary', subdivision: '1:1', lower: [-7, -5, 0], upper: [16, 14, 12] },
    { motion: 'contrary', subdivision: '1:1', lower: [2, -1, 0], upper: [14, 17, 16] },
    { motion: 'contrary', subdivision: '1:1', lower: [5, 6, 7], upper: [16, 15, 14], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7, 0], upper: [12, 14, 16], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [-3, -1, 0], upper: [16, 14, 12] },
    // Oblique motion (tonic/dominant pedal)
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0, 0], upper: [16, 14, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5, -5], upper: [12, 11, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 2, 4], upper: [19, 19, 19] },
    { motion: 'oblique', subdivision: '1:1', lower: [4, 5, 7], upper: [12, 12, 12] },
    // Parallel 3rds/10ths & 6ths (Prinner / Fauxbourdon / Monte)
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, -1, -3], upper: [16, 14, 12] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [5, 4, 2], upper: [21, 19, 17] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [4, 2, 0], upper: [12, 11, 9] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [7, 5, 4], upper: [16, 14, 12] },
    // Stage 2 genuine duple 2:1 second-species counterpoint:
    // Slower voice holds for 1 full beat [0, 1] while florid voice moves in half-beats [0, 0.5, 1],
    // so both voices align cleanly on beat 0 and beat 1 (never an accidental 3:2 polyrhythm!).
    {
      motion: 'oblique',
      subdivision: '2:1',
      lower: [0, -5],
      upper: [16, 14, 11],
      lowerBeats: [0, 1],
      upperBeats: [0, 0.5, 1],
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [0, 2, 4],
      upper: [16, 12],
      lowerBeats: [0, 0.5, 1],
      upperBeats: [0, 1],
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [5, 6, 7],
      upper: [17, 14],
      lowerBeats: [0, 0.5, 1],
      upperBeats: [0, 1],
      chromatic: true,
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [-1, 0],
      upper: [17, 16, 12],
      lowerBeats: [0, 1],
      upperBeats: [0, 0.5, 1],
    },
    {
      motion: 'parallel_3_6',
      subdivision: '2:1',
      lower: [4, 0],
      upper: [16, 14, 12],
      lowerBeats: [0, 1],
      upperBeats: [0, 0.5, 1],
    },
  ],
  minor: [
    { motion: 'contrary', subdivision: '1:1', lower: [0, 2, 3], upper: [15, 14, 12] },
    { motion: 'contrary', subdivision: '1:1', lower: [3, 2, 0], upper: [12, 14, 15] },
    { motion: 'contrary', subdivision: '1:1', lower: [-7, -5, 0], upper: [15, 14, 12] },
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7, 0], upper: [12, 11, 12], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [5, 6, 7], upper: [15, 14, 11], chromatic: true },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0, 0], upper: [15, 14, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5, -5], upper: [14, 12, 11], chromatic: true },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 2, 3], upper: [19, 19, 19] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [3, 2, 0], upper: [12, 10, 8] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [7, 5, 3], upper: [15, 14, 12] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, -2, -4], upper: [15, 14, 12] },
    // Stage 2 genuine duple 2:1 second-species counterpoint
    {
      motion: 'oblique',
      subdivision: '2:1',
      lower: [0, -5],
      upper: [15, 14, 11],
      lowerBeats: [0, 1],
      upperBeats: [0, 0.5, 1],
      chromatic: true,
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [8, 6, 7],
      upper: [12, 14],
      lowerBeats: [0, 0.5, 1],
      upperBeats: [0, 1],
      chromatic: true,
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [0, 2, 3],
      upper: [15, 12],
      lowerBeats: [0, 0.5, 1],
      upperBeats: [0, 1],
    },
    {
      motion: 'contrary',
      subdivision: '2:1',
      lower: [-1, 0],
      upper: [14, 12, 15],
      lowerBeats: [0, 1],
      upperBeats: [0, 0.5, 1],
      chromatic: true,
    },
  ],
};

const SCHEMAS_LEN2: Record<Mode, Poly2Schema[]> = {
  major: [
    { motion: 'contrary', subdivision: '1:1', lower: [2, 0], upper: [11, 12] }, // Clausula vera: 2->1 vs 7->1
    { motion: 'contrary', subdivision: '1:1', lower: [-1, 0], upper: [14, 12] }, // 7->1 vs 2->1
    { motion: 'contrary', subdivision: '1:1', lower: [5, 4], upper: [11, 12] }, // 4->3 vs 7->1
    { motion: 'contrary', subdivision: '1:1', lower: [-1, -3], upper: [17, 16] }, // 7->6 vs 4->3 (deceptive)
    { motion: 'contrary', subdivision: '1:1', lower: [6, 7], upper: [16, 14], chromatic: true }, // #4->5 vs 3->2
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7], upper: [11, 14], chromatic: true }, // b6->5 vs 7->2
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0], upper: [11, 12] },
    { motion: 'oblique', subdivision: '1:1', lower: [-5, -5], upper: [16, 14] }, // 4->3 -> 3->2 over dominant (consonant arrival)
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, 2], upper: [16, 17] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [4, 2], upper: [12, 11] },
  ],
  minor: [
    { motion: 'contrary', subdivision: '1:1', lower: [2, 0], upper: [11, 12], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [-1, 0], upper: [14, 12], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [8, 7], upper: [11, 14], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [5, 3], upper: [11, 12], chromatic: true },
    { motion: 'contrary', subdivision: '1:1', lower: [6, 7], upper: [15, 14], chromatic: true },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0], upper: [15, 14] },
    { motion: 'oblique', subdivision: '1:1', lower: [0, 0], upper: [13, 12], chromatic: true },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [3, 2], upper: [12, 10] },
    { motion: 'parallel_3_6', subdivision: '1:1', lower: [0, 2], upper: [15, 17] },
  ],
};

/**
 * Procedural Partimento generator: synthesizes fresh 2-voice outer counterpoint phrases across all
 * scale steps (parallel 10ths, parallel 6ths, contrary voice-exchange, and tonic/dominant pedals)
 * so repeated practice develops genuine two-stream audiation rather than memorizing 10 fixed patterns.
 */
function synthesizeProceduralPoly2(mode: Mode, stage: 1 | 2, length: 2 | 3): Poly2Schema[] {
  const scale = SCALES[mode]; // length 7, ascending 0..11
  const degAt = (stepIdx: number) => {
    const oct = Math.floor(stepIdx / 7);
    const d = ((stepIdx % 7) + 7) % 7;
    return scale[d] + 12 * oct;
  };

  const out: Poly2Schema[] = [];

  // 1. Parallel 10ths (+9 steps = compound 3rd) & Parallel 6ths (+5 steps) across every scale degree
  for (let start = -3; start <= 4; start++) {
    for (const dir of [-1, 1] as const) {
      const steps = Array.from({ length }, (_, k) => start + dir * k);
      for (const offsetSteps of [5, 9]) {
        const lower = steps.map(degAt);
        const upper = steps.map((st) => degAt(st + offsetSteps));
        if (
          Math.min(...lower) >= -12 &&
          Math.max(...lower) <= 8 &&
          Math.min(...upper) >= 9 &&
          Math.max(...upper) <= 22 &&
          Math.max(...lower) + 4 <= Math.min(...upper)
        ) {
          out.push({ motion: 'parallel_3_6', subdivision: '1:1', lower, upper });
        }
      }
    }
  }

  // 2. Contrary diatonic wedges & voice exchanges landing on consonant intervals
  for (let lowStart = -2; lowStart <= 4; lowStart++) {
    for (const lowDir of [-1, 1] as const) {
      const upDir = -lowDir;
      for (let upStart = 7; upStart <= 12; upStart++) {
        const lower = Array.from({ length }, (_, k) => degAt(lowStart + lowDir * k));
        const upper = Array.from({ length }, (_, k) => degAt(upStart + upDir * k));
        if (Math.min(...lower) < -12 || Math.max(...lower) > 8) continue;
        if (Math.min(...upper) < 9 || Math.max(...upper) > 22) continue;
        if (Math.max(...lower) + 4 > Math.min(...upper)) continue;
        const firstInt = pc(upper[0] - lower[0]);
        const lastInt = pc(upper[length - 1] - lower[length - 1]);
        if (!CONSONANT_MOD12.has(firstInt) || !CONSONANT_MOD12.has(lastInt)) continue;
        // Forbid parallel 5ths/8ves (impossible in contrary motion, but avoid 0->0 or 7->7 consecutive perfect intervals)
        if (length === 2 && (firstInt === 0 || firstInt === 7) && firstInt === lastInt) continue;
        out.push({ motion: 'contrary', subdivision: '1:1', lower, upper });
      }
    }
  }

  // 3. Stage 2 procedural 2:1 passing-tone diminutions (3 notes against 2 notes on strict [0, 0.5, 1] vs [0, 1] grid)
  if (stage === 2 && length === 3) {
    for (let baseStep = -2; baseStep <= 3; baseStep++) {
      for (const dir of [-1, 1] as const) {
        // Florid upper voice spans a 3rd [s, s+dir, s+2*dir] against contrary step in bass
        const upSteps = [baseStep + 9, baseStep + 9 + dir, baseStep + 9 + 2 * dir];
        const lowSteps = [baseStep + 2 * dir, baseStep];
        const lower = lowSteps.map(degAt);
        const upper = upSteps.map(degAt);
        if (
          Math.min(...lower) >= -12 &&
          Math.max(...upper) <= 22 &&
          Math.max(...lower) + 4 <= Math.min(...upper) &&
          CONSONANT_MOD12.has(pc(upper[0] - lower[0])) &&
          CONSONANT_MOD12.has(pc(upper[2] - lower[1]))
        ) {
          out.push({
            motion: 'contrary',
            subdivision: '2:1',
            lower,
            upper,
            lowerBeats: [0, 1],
            upperBeats: [0, 0.5, 1],
          });
        }
      }
    }
  }

  return out;
}

export interface Poly2Generated {
  payload: Poly2TrialPayload;
  target: number[]; // [...lowerVoice, ...upperVoice] in low_first retrieval order
  beatDur: number; // seconds per full beat
}

function defaultBeatsFor(len: number): number[] {
  return Array.from({ length: len }, (_, i) => i);
}

export function generatePoly2(opts: { mode: Mode; stage: 1 | 2; length: 2 | 3; focusPc?: number | null }): Poly2Generated {
  const { mode, stage, length } = opts;
  const canonical = length === 2 ? SCHEMAS_LEN2[mode] : SCHEMAS_LEN3[mode];
  const procedural = synthesizeProceduralPoly2(mode, stage, length);
  const all = [...canonical, ...procedural];
  let cands = stage === 1 ? all.filter((s) => s.subdivision === '1:1' && !s.chromatic) : all;
  if (!cands.length) cands = all.filter((s) => s.subdivision === '1:1');

  if (opts.focusPc !== null && opts.focusPc !== undefined) {
    const focused = cands.filter(
      (s) => s.lower.some((x) => pc(x) === opts.focusPc) || s.upper.some((x) => pc(x) === opts.focusPc),
    );
    if (focused.length) cands = focused;
  }
  const chosen = pick(cands);
  const upperTimbre: TimbreId = stage === 1 ? 'flute' : 'epiano';
  const lowerTimbre: TimbreId = 'epiano';
  // For 2:1 schemas on a [0, 0.5, 1] grid, give each full beat 1.05s so half-beats are a crisp ~525ms
  const beatDur = chosen.subdivision === '2:1' ? 1.05 : stage === 1 ? 0.78 : 0.72;
  const lowerBeats = chosen.lowerBeats ? [...chosen.lowerBeats] : defaultBeatsFor(chosen.lower.length);
  const upperBeats = chosen.upperBeats ? [...chosen.upperBeats] : defaultBeatsFor(chosen.upper.length);

  const payload: Poly2TrialPayload = {
    exercise: 'poly2',
    stage,
    length,
    subdivision: chosen.subdivision,
    motionType: chosen.motion,
    upperVoice: [...chosen.upper],
    lowerVoice: [...chosen.lower],
    upperBeats,
    lowerBeats,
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
  const lowBeats = payload.lowerBeats?.length === payload.lowerVoice.length
    ? payload.lowerBeats
    : defaultBeatsFor(payload.lowerVoice.length);
  const upBeats = payload.upperBeats?.length === payload.upperVoice.length
    ? payload.upperBeats
    : defaultBeatsFor(payload.upperVoice.length);
  const lastBeat = Math.max(
    lowBeats[lowBeats.length - 1] ?? 0,
    upBeats[upBeats.length - 1] ?? 0,
  );
  const tailBeats = payload.subdivision === '2:1' ? 0.85 : 1.25;
  const events: NoteEvent[] = [];

  const emitVoice = (voice: number[], beats: number[], vel: number, timbre: TimbreId) => {
    voice.forEach((semi, i) => {
      const b = beats[i];
      const nextB = i + 1 < beats.length ? beats[i + 1] : lastBeat + tailBeats;
      const spanSec = Math.max(0.25, (nextB - b) * beatDur);
      const isLast = i === voice.length - 1;
      events.push({
        semi,
        t: b * beatDur,
        dur: isLast ? spanSec : spanSec * 0.94,
        vel,
        timbre,
      });
    });
  };

  if (which === 'both' || which === 'lower') {
    emitVoice(payload.lowerVoice, lowBeats, 0.78, payload.lowerTimbre as TimbreId);
  }
  if (which === 'both' || which === 'upper') {
    emitVoice(payload.upperVoice, upBeats, 0.62, payload.upperTimbre as TimbreId);
  }

  const maxEnd = events.reduce((m, e) => Math.max(m, e.t + e.dur), 0);
  return { events, length: maxEnd };
}
