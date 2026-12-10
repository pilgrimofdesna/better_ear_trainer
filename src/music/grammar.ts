// 3-Stage Resolution-Bound Chromatic Operator Grammar & Dual-Stream Parity Contrast Generator
// (Spec Section 3 Modules 1–2 & Section 5.2).
//
// Stage 1 (Diatonic Sandwich, L=4..5, R_max=1, maxChromatic=1):
//   pos 0..1 are diatonic anchors containing tonic-triad tones; followed by exactly 1
//   resolution-bound chromatic 2-gram or 3-gram operator cell.
// Stage 2 (Line Cliché & Dual Operator, L=4..5, R_max=2, maxChromatic=2):
//   1 tonic-triad anchor followed by a contiguous chromatic line cliché or 2 operator cells.
// Stage 3 (Unanchored Motif, L=3..4, R_max=4, maxChromatic=2):
//   pos 0 chromatic appoggiatura resolving immediately into the home-key skeleton.

import { type Mode, SCALES, TONIC_TRIAD, inScale, pc, pick } from './theory';
import { bayesianKeyCheck } from './keyfinder';
import { generateMelody, keyStats, type Melody } from './melody';

export interface GrammarOptions {
  mode: Mode;
  stage: 1 | 2 | 3;
  length?: number; // defaults: Stage 1 -> 4 or 5, Stage 2 -> 4, Stage 3 -> 3 or 4
  pool?: number[];
  maxLeap?: number;
  maxKeyRank?: number; // 1-based Bayesian rank ceiling (defaults: S1=1, S2=2, S3=4)
  minLogLikelihoodMargin?: number; // posterior log-likelihood margin threshold (default 0.05)
  focusPc?: number | null; // optional chromatic or target pitch class to highlight (biased slot)
}

// Signed semitone step arrays: cell[0] is starting pitch class, deltas are exact semitone moves
// so voice-leading never turns a +1 leading-tone resolution into a -11 leap.
interface OperatorCell {
  startPc: number;
  deltas: number[]; // e.g. startPc=6, deltas=[1] -> [6, 7] (#4 -> 5)
  chromaticPcs: number[];
}

const STAGE1_CELLS: Record<Mode, OperatorCell[]> = {
  major: [
    // Rising leading / secondary-dominant cells
    { startPc: 6, deltas: [1], chromaticPcs: [6] }, // #4 -> 5
    { startPc: 1, deltas: [1], chromaticPcs: [1] }, // #1 -> 2
    { startPc: 7, deltas: [1, 1], chromaticPcs: [8] }, // 5 -> #5 -> 6
    { startPc: 2, deltas: [1, 1], chromaticPcs: [3] }, // 2 -> #2 -> 3
    // Falling passing / borrowed cells
    { startPc: 10, deltas: [-1], chromaticPcs: [10] }, // b7 -> 6
    { startPc: 8, deltas: [-1], chromaticPcs: [8] }, // b6 -> 5
    { startPc: 6, deltas: [-1], chromaticPcs: [6] }, // b5 -> 4
    { startPc: 3, deltas: [-1], chromaticPcs: [3] }, // b3 -> 2
    { startPc: 1, deltas: [-1], chromaticPcs: [1] }, // b2 -> 1
    // Chromatic neighbor / enclosure cells
    { startPc: 7, deltas: [-1, 1], chromaticPcs: [6] }, // 5 -> #4 -> 5
    { startPc: 7, deltas: [1, -1], chromaticPcs: [8] }, // 5 -> b6 -> 5
    { startPc: 4, deltas: [-1, 1], chromaticPcs: [3] }, // 3 -> b3 -> 3
    { startPc: 9, deltas: [-1, -1], chromaticPcs: [8] }, // 6 -> b6 -> 5
    { startPc: 4, deltas: [-3, 1], chromaticPcs: [1] }, // 3 -> #1 -> 2 (enclosure)
    { startPc: 2, deltas: [-1, -1], chromaticPcs: [1] }, // 2 -> b2 -> 1
  ],
  minor: [
    // Rising leading / raised-6/7 / secondary-dominant cells
    { startPc: 11, deltas: [1], chromaticPcs: [11] }, // #7 -> 1 (harmonic leading tone)
    { startPc: 6, deltas: [1], chromaticPcs: [6] }, // #4 -> 5
    { startPc: 3, deltas: [1, 1], chromaticPcs: [4] }, // b3 -> 3 -> 4 (V/iv)
    { startPc: 1, deltas: [1], chromaticPcs: [1] }, // #1 -> 2
    { startPc: 8, deltas: [1, 1], chromaticPcs: [9] }, // b6 -> 6 -> b7
    // Falling Phrygian / blues / passing cells
    { startPc: 1, deltas: [-1], chromaticPcs: [1] }, // b2 -> 1
    { startPc: 6, deltas: [-1], chromaticPcs: [6] }, // b5 -> 4
    { startPc: 4, deltas: [-1], chromaticPcs: [4] }, // 3 -> b3
    { startPc: 9, deltas: [-1], chromaticPcs: [9] }, // 6 -> b6
    // Chromatic neighbor / enclosure cells
    { startPc: 7, deltas: [-1, 1], chromaticPcs: [6] }, // 5 -> #4 -> 5
    { startPc: 0, deltas: [-1, 1], chromaticPcs: [11] }, // 1 -> #7 -> 1
    { startPc: 0, deltas: [1, -1], chromaticPcs: [1] }, // 1 -> b2 -> 1
    { startPc: 5, deltas: [1, 1], chromaticPcs: [6] }, // 4 -> #4 -> 5
    { startPc: 2, deltas: [-1, -1], chromaticPcs: [1] }, // 2 -> b2 -> 1
  ],
};

// Stage 2: Line clichés & dual operators (every template ends on a resolved diatonic scale tone
// and obeys default maxLeap <= 7)
const STAGE2_TEMPLATES: Record<Mode, number[][]> = {
  major: [
    // 4-note line clichés & dual-operator cells
    [0, -1, -2, -3], // 1 -> 7 -> b7 -> 6 (0 -> 11 -> 10 -> 9)
    [7, 8, 9, 7], // 5 -> #5 -> 6 -> 5
    [7, 6, 5, 4], // 5 -> b5 -> 4 -> 3
    [4, 3, 2, 0], // 3 -> b3 -> 2 -> 1
    [6, 7, 1, 0], // #4 -> 5 -> b2 -> 1 (compact dual operator within maxLeap 7)
    [1, 2, 6, 7], // #1 -> 2 -> #4 -> 5
    [6, 7, 10, 9], // #4 -> 5 -> b7 -> 6
    // 5-note line clichés & dual-operator lines
    [7, 8, 9, 10, 9], // 5 -> #5 -> 6 -> b7 -> 6
    [12, 8, 7, 6, 5], // 8 -> b6 -> 5 -> b5 -> 4 (maxLeap = 4, replaces unplayable 0->8)
    [4, 3, 2, 1, 0], // 3 -> b3 -> 2 -> b2 -> 1
    [0, 6, 7, 1, 0], // dual operator: 1 -> #4 -> 5 -> b2 -> 1
    [4, 6, 7, 10, 9], // dual operator: 3 -> #4 -> 5 -> b7 -> 6
    [7, 6, 7, 1, 0], // dual operator: 5 -> #4 -> 5 -> b2 -> 1
    [0, 1, 2, 6, 7], // dual operator: 1 -> #1 -> 2 -> #4 -> 5
    [0, 4, 3, 2, 0], // 1 -> 3 -> b3 -> 2 -> 1
    [7, 10, 9, 8, 7], // dual operator: 5 -> b7 -> 6 -> b6 -> 5
  ],
  minor: [
    // 4-note line clichés & dual-operator cells
    [0, -1, -2, -4], // 1 -> #7 -> b7 -> b6 (minor lament bass)
    [7, 8, 9, 8], // 5 -> b6 -> 6 -> b6 (minor line cliché)
    [7, 6, 5, 3], // 5 -> b5 -> 4 -> b3
    [3, 2, 1, 0], // b3 -> 2 -> b2 -> 1
    [0, 1, 2, 3], // 1 -> b2 -> 2 -> b3
    [6, 7, 11, 12], // #4 -> 5 -> #7 -> 8
    [-1, 0, 6, 7], // #7 -> 1 -> #4 -> 5
    // 5-note line clichés & dual-operator lines
    [0, 7, 8, 9, 8], // 1 -> 5 -> b6 -> 6 -> b6
    [0, 6, 7, 11, 12], // dual operator: 1 -> #4 -> 5 -> #7 -> 8
    [3, 4, 5, 6, 7], // dual operator: b3 -> 3 -> 4 -> #4 -> 5
    [7, 6, 7, 1, 0], // dual operator: 5 -> #4 -> 5 -> b2 -> 1
    [0, -1, 0, 6, 7], // dual operator: 1 -> #7 -> 1 -> #4 -> 5
  ],
};

// Stage 3: Unanchored motifs opening directly on a chromatic appoggiatura (pos 0)
const STAGE3_MOTIFS: Record<Mode, number[][]> = {
  major: [
    [6, 7, 4], // #4 -> 5 -> 3
    [1, 0, 7], // b2 -> 1 -> 5 (or -5)
    [8, 7, 4], // b6 -> 5 -> 3
    [10, 9, 7], // b7 -> 6 -> 5
    [3, 4, 0], // #2 -> 3 -> 1
    [3, 2, 0], // b3 -> 2 -> 1
    [1, 2, 0], // #1 -> 2 -> 1
    [6, 7, 4, 0], // #4 -> 5 -> 3 -> 1
    [1, 0, 4, 7], // b2 -> 1 -> 3 -> 5
    [8, 7, 5, 4], // b6 -> 5 -> 4 -> 3
    [10, 9, 7, 0], // b7 -> 6 -> 5 -> 1
    [1, 2, 4, 0], // #1 -> 2 -> 3 -> 1
    [6, 5, 4, 0], // b5 -> 4 -> 3 -> 1
    [3, 2, 0, 7], // b3 -> 2 -> 1 -> 5
  ],
  minor: [
    [6, 7, 3], // #4 -> 5 -> b3
    [1, 0, 7], // b2 -> 1 -> 5
    [-1, 0, 3], // #7 -> 1 -> b3
    [4, 3, 0], // 3 -> b3 -> 1
    [9, 8, 7], // 6 -> b6 -> 5
    [6, 7, 3, 0], // #4 -> 5 -> b3 -> 1
    [1, 0, 3, 7], // b2 -> 1 -> b3 -> 5
    [-1, 0, 7, 3], // #7 -> 1 -> 5 -> b3
    [6, 5, 3, 0], // b5 -> 4 -> b3 -> 1
    [9, 8, 7, 0], // 6 -> b6 -> 5 -> 1
  ],
};

/** Place pitch classes smoothly from the last note of `prefix`, obeying `maxLeap` and register `[-5, 19]`. */
function placeNear(prev: number, targetPc: number, maxLeap: number): number | null {
  const cands = [targetPc - 12, targetPc, targetPc + 12, targetPc + 24].filter(
    (s) => s >= -5 && s <= 19 && Math.abs(s - prev) <= maxLeap && s !== prev,
  );
  if (!cands.length) {
    const same = [targetPc - 12, targetPc, targetPc + 12].filter((s) => s >= -5 && s <= 19 && Math.abs(s - prev) <= maxLeap);
    return same[0] ?? null;
  }
  cands.sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev));
  return cands[0];
}

function buildCellFromStart(startSemi: number, deltas: number[]): number[] | null {
  const out = [startSemi];
  let cur = startSemi;
  for (const d of deltas) {
    cur += d;
    if (cur < -6 || cur > 20) return null;
    out.push(cur);
  }
  return out;
}

function defaultRankForStage(stage: 1 | 2 | 3): number {
  return stage === 1 ? 1 : stage === 2 ? 2 : 4;
}

function stagePriorBoost(stage: 1 | 2 | 3): number {
  // Stage 1 requires pure melody #1 dominance (0 prior needed);
  // Stages 2 & 3 incorporate home-key prior against rival keys while bounding pure-melody rank.
  return stage === 1 ? 0 : stage === 2 ? 0.45 : 0.9;
}

function buildStage1Candidate(mode: Mode, L: number, maxLeap: number, poolSet: Set<number>, focusPc?: number | null): number[] | null {
  const triad = TONIC_TRIAD[mode].filter((p) => poolSet.has(p));
  const scale = SCALES[mode].filter((p) => poolSet.has(p));
  if (!triad.length || !scale.length) return null;

  let cells = STAGE1_CELLS[mode].filter((c) => {
    let cur = c.startPc;
    if (!poolSet.has(pc(cur))) return false;
    for (const d of c.deltas) {
      cur += d;
      if (!poolSet.has(pc(cur))) return false;
    }
    return true;
  });
  if (!cells.length) return null;
  if (focusPc !== null && focusPc !== undefined) {
    const focused = cells.filter((c) => c.chromaticPcs.includes(focusPc) || c.startPc === focusPc);
    if (focused.length) cells = focused;
  }
  const cell = pick(cells);
  const cellLen = 1 + cell.deltas.length; // 2 or 3

  // We need L total notes (L = 4 or 5), with pos 0 in tonic triad, pos 1 diatonic,
  // and exact 1 chromatic note in the whole sequence.
  const targetLen = Math.max(4, Math.min(5, L));
  // Possible start index `cellPos` for the cell:
  // If cell.startPc is diatonic (3-gram cells like 7->6->7 or 7->8->9), cellPos can be 1 (so pos 0 is triad, pos 1=cell.startPc is diatonic!) or 2.
  // If cell.startPc is chromatic (2-gram cells like 6->7 or 10->9), cellPos must be >= 2 so pos 0..1 are both diatonic!
  const startIsDiatonic = inScale(cell.startPc, mode);
  const minPos = startIsDiatonic ? 1 : 2;
  const maxPos = targetLen - cellLen;
  if (minPos > maxPos) return null;
  const cellPos = minPos === maxPos ? minPos : pick(minPos === 1 && maxPos === 2 ? [1, 2] : [minPos]);

  // Build anchor prefix of length `cellPos`
  const p0 = pick(triad);
  const s0 = pick([p0, p0 + 12].filter((s) => s >= -2 && s <= 14));
  const seq: number[] = [s0];

  while (seq.length < cellPos) {
    // At least two tonic-triad anchors across pos 0..cellPos-1 keeps P(K_home) ~ 1
    const choices = seq.length === 1 && Math.random() < 0.75 ? triad : scale;
    const nextPc = pick(choices);
    const nextSemi = placeNear(seq[seq.length - 1], nextPc, maxLeap);
    if (nextSemi === null) return null;
    seq.push(nextSemi);
  }

  // Place cell starting near seq[last]
  const prev = seq[seq.length - 1];
  const cellStarts = [cell.startPc - 12, cell.startPc, cell.startPc + 12, cell.startPc + 24].filter(
    (s) => s >= -5 && s <= 18 && Math.abs(s - prev) <= maxLeap,
  );
  if (!cellStarts.length) return null;
  cellStarts.sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev));
  const cellSemis = buildCellFromStart(cellStarts[0], cell.deltas);
  if (!cellSemis) return null;
  seq.push(...cellSemis);

  // Fill any remaining suffix (e.g. L=5 when cell ended at index 3) with tonic-triad tones
  while (seq.length < targetLen) {
    const tailPc = pick(triad);
    const tailSemi = placeNear(seq[seq.length - 1], tailPc, maxLeap);
    if (tailSemi === null) return null;
    seq.push(tailSemi);
  }

  // Hard invariant for Stage 1: pos 0..1 diatonic, tonic triad in pos 0..1, exact 1 chromatic note
  if (!inScale(seq[0], mode) || !inScale(seq[1], mode)) return null;
  if (!TONIC_TRIAD[mode].includes(pc(seq[0])) && !TONIC_TRIAD[mode].includes(pc(seq[1]))) return null;
  if (seq.filter((s) => !inScale(s, mode)).length !== 1) return null;
  return seq;
}

function fitTemplateLength(template: number[], L: number, mode: Mode, maxLeap: number): number[] | null {
  // Never slice notes off the end of a template: truncating chops off chromatic resolutions.
  if (template.length > L) return null;
  let seq = [...template];
  const triad = TONIC_TRIAD[mode];
  // Shift into comfortable central register [-5, 19]
  if (Math.random() < 0.35 && seq.every((s) => s + 12 <= 19)) seq = seq.map((s) => s + 12);
  while (seq.length < L) {
    const tailPc = pick(triad);
    const tailSemi = placeNear(seq[seq.length - 1], tailPc, maxLeap);
    if (tailSemi === null) return null;
    seq.push(tailSemi);
  }
  for (let i = 1; i < seq.length; i++) {
    if (Math.abs(seq[i] - seq[i - 1]) > maxLeap) return null;
  }
  if (!inScale(seq[seq.length - 1], mode)) return null;
  return seq;
}

export function generateGrammarMelody(opts: GrammarOptions, maxAttempts = 250): Melody {
  const { mode, stage } = opts;
  const maxLeap = opts.maxLeap ?? 7;
  const pool = opts.pool?.length ? opts.pool.map(pc) : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const poolSet = new Set(pool);
  const L =
    opts.length ??
    (stage === 1 ? 5 : stage === 2 ? 4 : 4);
  const effectiveLen = stage === 1 ? Math.max(4, Math.min(5, L)) : stage === 2 ? Math.max(4, Math.min(5, L)) : Math.max(3, Math.min(4, L));
  const maxKeyRank = opts.maxKeyRank ?? defaultRankForStage(stage);
  const minMargin = opts.minLogLikelihoodMargin ?? 0.05;
  const prior = stagePriorBoost(stage);

  let best: Melody | null = null;
  let bestScore = -Infinity;

  for (let a = 1; a <= maxAttempts; a++) {
    let seq: number[] | null = null;
    if (stage === 1) {
      seq = buildStage1Candidate(mode, effectiveLen, maxLeap, poolSet, opts.focusPc);
    } else if (stage === 2) {
      const templates = STAGE2_TEMPLATES[mode].filter(
        (t) => t.length <= effectiveLen && t.every((s) => poolSet.has(pc(s))),
      );
      const focused =
        opts.focusPc !== null && opts.focusPc !== undefined
          ? templates.filter((t) => t.some((s) => pc(s) === opts.focusPc))
          : [];
      const src = focused.length ? focused : templates;
      if (src.length) seq = fitTemplateLength(pick(src), effectiveLen, mode, maxLeap);
    } else {
      const motifs = STAGE3_MOTIFS[mode].filter(
        (t) => t.length <= effectiveLen && t.every((s) => poolSet.has(pc(s))),
      );
      const focused =
        opts.focusPc !== null && opts.focusPc !== undefined
          ? motifs.filter((t) => t.some((s) => pc(s) === opts.focusPc))
          : [];
      const src = focused.length ? focused : motifs;
      if (src.length) seq = fitTemplateLength(pick(src), effectiveLen, mode, maxLeap);
    }
    if (!seq || !inScale(seq[seq.length - 1], mode)) continue;

    // Enforce maxChromaticNotes ceiling per stage (Stage 1: exact 1; Stage 2 & 3: 1..2)
    const chromCount = seq.filter((s) => !inScale(s, mode)).length;
    if (stage === 1 && chromCount !== 1) continue;
    if (stage >= 2 && (chromCount < 1 || chromCount > 2)) continue;

    const b = bayesianKeyCheck(seq, 0, mode);
    const ks = keyStats(seq, mode);
    const postMargin = b.margin + prior;
    const cand: Melody = {
      semis: seq,
      attempts: a,
      keyRank: ks.aloneRank,
      keyMargin: ks.margin,
      bayesianRank: b.rank,
      logLikelihoodMargin: b.margin,
    };

    if (b.rank <= maxKeyRank && postMargin >= minMargin) {
      return cand;
    }
    const score = -b.rank * 2 + postMargin;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (best) return best;
  return generateMelody({ mode, length: effectiveLen, pool, maxLeap, requireClearKey: true });
}

// ---- Module 2: Dual-Stream Parity Contrast Pairs ----

export interface ParityContrastPair {
  first: number[];
  second: number[];
  tag: string; // e.g. "parity:M:6>5_vs_6>4"
}

const CANONICAL_PARITY_PAIRS: Record<Mode, { a: number[]; b: number[]; pcs: [number, number]; tag: string }[]> = {
  major: [
    // Semitone vs Whole-tone downward from #4/b5: [6, 5] vs [6, 4] anchored by [0, 7] or [7]
    { a: [0, 7, 6, 5], b: [0, 7, 6, 4], pcs: [5, 4], tag: 'parity:M:6>5|6>4' },
    { a: [7, 6, 5], b: [7, 6, 4], pcs: [5, 4], tag: 'parity:M:7-6-5|7-6-4' },
    // Semitone vs Whole-tone upward from b2: [1, 2] vs [1, 3] anchored by [0] or [7, 0]
    { a: [7, 0, 1, 2], b: [7, 0, 1, 3], pcs: [2, 3], tag: 'parity:M:1>2|1>3' },
    { a: [0, 1, 2], b: [0, 1, 3], pcs: [2, 3], tag: 'parity:M:0-1-2|0-1-3' },
    // Upper-leading-tone isomorphism: b6 -> 5 vs b2 -> 1
    { a: [0, 7, 8, 7], b: [7, 12, 13, 12], pcs: [8, 1], tag: 'parity:M:8>7|1>0' },
    { a: [7, 8, 7], b: [0, 1, 0], pcs: [8, 1], tag: 'parity:M:7-8-7|0-1-0' },
    // Lower vs Upper chromatic neighbor to 5: #4 -> 5 vs b6 -> 5
    { a: [0, 4, 6, 7], b: [0, 4, 8, 7], pcs: [6, 8], tag: 'parity:M:6>7|8>7' },
    // Subdominant drift contrast: b7 -> 6 vs 4 -> 3
    { a: [0, 7, 10, 9], b: [0, 7, 5, 4], pcs: [10, 5], tag: 'parity:M:10>9|5>4' },
  ],
  minor: [
    { a: [0, 7, 6, 5], b: [0, 7, 6, 3], pcs: [5, 3], tag: 'parity:m:6>5|6>3' },
    { a: [7, 6, 5], b: [7, 6, 7], pcs: [5, 7], tag: 'parity:m:7-6-5|7-6-7' },
    { a: [0, 7, 8, 7], b: [-5, 0, 1, 0], pcs: [8, 1], tag: 'parity:m:8>7|1>0' },
    { a: [0, 3, 4, 5], b: [0, 3, 2, 0], pcs: [4, 2], tag: 'parity:m:4>5|2>0' },
    { a: [0, 7, 9, 8], b: [0, 7, 6, 7], pcs: [9, 6], tag: 'parity:m:9>8|6>7' },
  ],
};

/** Compute genuine Krumhansl–Schmuckler and normalized Bayesian key statistics for an arbitrary melody sequence. */
export function evaluateSequenceMelody(semis: number[], mode: Mode, attempts = 1): Melody {
  const ks = keyStats(semis, mode);
  const b = bayesianKeyCheck(semis, 0, mode);
  return {
    semis: [...semis],
    attempts,
    keyRank: ks.aloneRank,
    keyMargin: ks.margin,
    bayesianRank: b.rank,
    logLikelihoodMargin: b.margin,
  };
}

function padParityToLength(seq: number[], wantLen: number): number[] {
  if (wantLen <= 4 || seq.length >= wantLen) return [...seq];
  // Prepend smooth tonic-triad anchor (0 or 4/3 depending on distance to seq[0]) so 5-note Stage 1 keeps 5 notes
  const first = seq[0];
  const anchor = Math.abs(0 - first) <= 7 ? 0 : first > 7 ? 12 : 0;
  return [anchor, ...seq];
}

/**
 * Deterministically resolve the exact minimal-contrast partner of `prevTarget` from its `prevTag`
 * (used on `pairPos === 1` so consecutive contrast trials never drift to an unrelated pair).
 */
export function resolveParityPartner(
  mode: Mode,
  prevTag: string,
  prevTarget: number[],
  pool: number[],
): ParityContrastPair | null {
  const poolSet = new Set(pool.map(pc));
  const entry = CANONICAL_PARITY_PAIRS[mode].find(
    (p) => p.tag === prevTag && p.a.every((s) => poolSet.has(pc(s))) && p.b.every((s) => poolSet.has(pc(s))),
  );
  if (!entry) return null;
  const wantLen = prevTarget.length;
  const candA = padParityToLength(entry.a, wantLen);
  const candB = padParityToLength(entry.b, wantLen);
  const prevPcs = prevTarget.map(pc).join(',');
  const aMatches = candA.map(pc).join(',') === prevPcs || entry.a.map(pc).join(',') === prevTarget.slice(-entry.a.length).map(pc).join(',');
  return {
    first: [...prevTarget],
    second: aMatches ? candB : candA,
    tag: entry.tag,
  };
}

/**
 * Sample a canonical Dual-Stream Parity minimal contrast pair targeting confused degrees `(i, j)`.
 */
export function pickParityPair(
  mode: Mode,
  length: number,
  pool: number[],
  confusedPair?: [number, number] | null,
): ParityContrastPair | null {
  const poolSet = new Set(pool.map(pc));
  const baseLen = length <= 3 ? 3 : 4;
  let cands = CANONICAL_PARITY_PAIRS[mode].filter(
    (p) => p.a.length === baseLen && p.a.every((s) => poolSet.has(pc(s))) && p.b.every((s) => poolSet.has(pc(s))),
  );
  if (!cands.length) {
    cands = CANONICAL_PARITY_PAIRS[mode].filter(
      (p) => p.a.every((s) => poolSet.has(pc(s))) && p.b.every((s) => poolSet.has(pc(s))),
    );
  }
  if (!cands.length) return null;

  if (confusedPair) {
    const [x, y] = confusedPair;
    const exact = cands.filter((p) => (p.pcs[0] === x && p.pcs[1] === y) || (p.pcs[0] === y && p.pcs[1] === x));
    if (exact.length) cands = exact;
    else {
      const partial = cands.filter((p) => p.pcs.includes(x) || p.pcs.includes(y));
      if (partial.length) cands = partial;
    }
  }
  const chosen = pick(cands);
  const flip = Math.random() < 0.5;
  const firstRaw = flip ? chosen.b : chosen.a;
  const secondRaw = flip ? chosen.a : chosen.b;
  const targetLen = length >= 5 ? 5 : chosen.a.length;
  return {
    first: padParityToLength(firstRaw, targetLen),
    second: padParityToLength(secondRaw, targetLen),
    tag: chosen.tag,
  };
}
