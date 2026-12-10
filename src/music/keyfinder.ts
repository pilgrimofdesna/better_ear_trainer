// Krumhansl–Schmuckler key finding with Krumhansl–Kessler profiles,
// plus Temperley (2007) normalized Bayesian 24-key log-likelihood ranking.
import type { Mode } from './theory';

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const SUM_MAJOR = MAJOR.reduce((s, x) => s + x, 0);
const SUM_MINOR = MINOR.reduce((s, x) => s + x, 0);
const LOG_MAJOR = MAJOR.map((x) => Math.log(x / SUM_MAJOR));
const LOG_MINOR = MINOR.map((x) => Math.log(x / SUM_MINOR));

export interface KeyScore {
  tonic: number; // pitch class relative to the same reference as the input
  mode: Mode;
  r: number;
}

export interface BayesianKeyScore {
  tonic: number;
  mode: Mode;
  logLikelihood: number;
}

export interface BayesianKeyResult {
  rank: number; // 1-based rank across 24 major/minor keys (1 = best)
  rank0: number; // 0-based rank (0 = best)
  logLikelihood: number; // target key log P(x | K_target)
  margin: number; // pure melody log-likelihood margin over best competing key (nats)
  trapMargin: number; // margin specifically against +5 (subdominant) and +1 (Neapolitan) traps
  rival: BayesianKeyScore;
  ranked: BayesianKeyScore[];
}

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0,
    da = 0,
    db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** `weights[pc]` = total duration (or count) of each pitch class. Returns keys sorted best first. */
export function rankKeys(weights: number[]): KeyScore[] {
  const out: KeyScore[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - t + 12) % 12]);
    out.push({ tonic: t, mode: 'major', r: corr(weights, rot(MAJOR)) });
    out.push({ tonic: t, mode: 'minor', r: corr(weights, rot(MINOR)) });
  }
  return out.sort((x, y) => y.r - x.r);
}

export function pcWeights(notes: { semi: number; dur: number }[]): number[] {
  const w = new Array(12).fill(0);
  for (const n of notes) w[((n.semi % 12) + 12) % 12] += n.dur;
  return w;
}

/** Rank (0 = best) of the intended key, and the margin to the best competing key. */
export function keyCheck(weights: number[], tonic: number, mode: Mode) {
  const ranked = rankKeys(weights);
  const rank = ranked.findIndex((k) => k.tonic === tonic && k.mode === mode);
  const mine = ranked[rank].r;
  const rival = ranked.find((k) => !(k.tonic === tonic && k.mode === mode))!;
  return { rank, margin: mine - rival.r, rival, ranked };
}

/**
 * Temperley-style Bayesian key evaluation over all 24 major/minor keys using normalized
 * pitch-class probability distributions (so sum_d P(d | K) = 1 for both major and minor)
 * and mild boundary structural salience on the opening and cadential notes.
 */
export function bayesianKeyCheck(semis: number[], tonic = 0, mode: Mode = 'major'): BayesianKeyResult {
  const L = semis.length;
  // Boundary salience on opening anchor and cadential landing (Temperley, 2007; Deutsch, 1980)
  const rawWeights = semis.map((_, i) => (L >= 2 && (i === 0 || i === L - 1) ? 1.25 : 1.0));
  const meanW = L ? rawWeights.reduce((a, b) => a + b, 0) / L : 1;
  const alpha = rawWeights.map((w) => w / meanW); // sum(alpha) === L

  const ranked: BayesianKeyScore[] = [];
  for (let t = 0; t < 12; t++) {
    let llMaj = 0;
    let llMin = 0;
    for (let i = 0; i < L; i++) {
      const deg = (((semis[i] - t) % 12) + 12) % 12;
      llMaj += alpha[i] * LOG_MAJOR[deg];
      llMin += alpha[i] * LOG_MINOR[deg];
    }
    ranked.push({ tonic: t, mode: 'major', logLikelihood: llMaj });
    ranked.push({ tonic: t, mode: 'minor', logLikelihood: llMin });
  }
  ranked.sort((a, b) => b.logLikelihood - a.logLikelihood);

  const targetPc = ((tonic % 12) + 12) % 12;
  const rank0 = ranked.findIndex((k) => k.tonic === targetPc && k.mode === mode);
  const mine = ranked[rank0].logLikelihood;
  const rival = ranked.find((k) => !(k.tonic === targetPc && k.mode === mode))!;

  // Common tonicization drift targets: +5 (IV / subdominant), +1 (bII / Neapolitan), +7 (V), +10 (bVII)
  const trapTonics = new Set([1, 5, 7, 10].map((d) => (targetPc + d) % 12));
  const bestTrap = ranked.find((k) => trapTonics.has(k.tonic)) ?? rival;

  return {
    rank: rank0 + 1,
    rank0,
    logLikelihood: mine,
    margin: mine - rival.logLikelihood,
    trapMargin: mine - bestTrap.logLikelihood,
    rival,
    ranked,
  };
}
