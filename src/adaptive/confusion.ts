// Exponentially-Decayed 12x12 Confusion Matrix & Transition Confusion Tensor (Spec Section 5.4)
//
// C^(m)_{i,j} <- gamma * C^(m)_{i,j} + I(y = i && y_hat = j), gamma = 0.95
// Symmetric confusion mass: M_{i,j} = C^(m)_{i,j} + C^(m)_{j,i} (i != j)
// Boltzmann softmax active pair sampler: P(i, j) ∝ exp(beta * M_{i,j})

import type { Mode } from '../music/theory';

export const EMA_GAMMA = 0.95;
export const BOLTZMANN_BETA = 3.0;

export class EmaConfusionMatrix {
  private matrices: Record<Mode, Float64Array> = {
    major: new Float64Array(144),
    minor: new Float64Array(144),
  };

  // Transition confusion tensor T^(m)[prevPc * 144 + targetPc * 12 + answerPc]
  private transitions: Record<Mode, Float64Array> = {
    major: new Float64Array(1728),
    minor: new Float64Array(1728),
  };

  constructor(
    private gamma = EMA_GAMMA,
    private beta = BOLTZMANN_BETA,
  ) {}

  /** Update degree confusion matrix C^(m) with one scored observation (targetPc, answerPc). */
  observeDegree(mode: Mode, targetPc: number, answerPc: number) {
    if (targetPc < 0 || targetPc >= 12 || answerPc < 0 || answerPc >= 12) return;
    const mat = this.matrices[mode];
    for (let k = 0; k < 144; k++) mat[k] *= this.gamma;
    mat[targetPc * 12 + answerPc] += 1;
  }

  /** Update 3D transition confusion tensor T^(m) with (prevTargetPc -> targetPc answered as answerPc). */
  observeTransition(mode: Mode, prevTargetPc: number, targetPc: number, answerPc: number) {
    if (prevTargetPc < 0 || prevTargetPc >= 12 || targetPc < 0 || targetPc >= 12 || answerPc < 0 || answerPc >= 12) return;
    const ten = this.transitions[mode];
    for (let k = 0; k < 1728; k++) ten[k] *= this.gamma;
    ten[prevTargetPc * 144 + targetPc * 12 + answerPc] += 1;
  }

  cell(mode: Mode, i: number, j: number): number {
    return this.matrices[mode][i * 12 + j];
  }

  /** Off-diagonal symmetric confusion mass M_{i,j} = C_{i,j} + C_{j,i}. */
  symmetricMass(mode: Mode, i: number, j: number): number {
    if (i === j) return 0;
    const mat = this.matrices[mode];
    return mat[i * 12 + j] + mat[j * 12 + i];
  }

  /** Transition confusion mass between target `i` and `j` after `prevPc`. */
  transitionSymmetricMass(mode: Mode, prevPc: number, i: number, j: number): number {
    if (i === j) return 0;
    const ten = this.transitions[mode];
    const base = prevPc * 144;
    return ten[base + i * 12 + j] + ten[base + j * 12 + i];
  }

  /** Total off-diagonal confusion mass in `mode` over `pool`. */
  totalOffDiagonalMass(mode: Mode, pool: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]): number {
    let sum = 0;
    for (let a = 0; a < pool.length; a++) {
      for (let b = a + 1; b < pool.length; b++) {
        sum += this.symmetricMass(mode, pool[a], pool[b]);
      }
    }
    return sum;
  }

  /**
   * Draw a confused degree pair `[first, second]` from `pool` using Boltzmann softmax
   * P(i, j) ∝ exp(beta * M_{i,j}). Orders the pair so the degree with greater outgoing
   * confusion mass tends to be asked first.
   */
  samplePair(mode: Mode, pool: number[], avoidFirstPc: number | null = null): [number, number] | null {
    const uniq = [...new Set(pool.filter((p) => p >= 0 && p < 12))];
    if (uniq.length < 2) return null;

    const pairs: { i: number; j: number; mass: number }[] = [];
    let maxMass = -Infinity;
    for (let a = 0; a < uniq.length; a++) {
      for (let b = a + 1; b < uniq.length; b++) {
        const i = uniq[a];
        const j = uniq[b];
        const mass = this.symmetricMass(mode, i, j);
        if (mass > maxMass) maxMass = mass;
        pairs.push({ i, j, mass });
      }
    }

    const weights = pairs.map((p) => Math.exp(this.beta * (p.mass - maxMass)));
    const total = weights.reduce((s, w) => s + w, 0);
    let r = Math.random() * total;
    let chosen = pairs[pairs.length - 1];
    for (let k = 0; k < pairs.length; k++) {
      r -= weights[k];
      if (r <= 0) {
        chosen = pairs[k];
        break;
      }
    }

    const { i, j } = chosen;
    const outI = this.cell(mode, i, j);
    const outJ = this.cell(mode, j, i);
    let first: number;
    let second: number;
    if (i === avoidFirstPc) {
      first = j;
      second = i;
    } else if (j === avoidFirstPc) {
      first = i;
      second = j;
    } else if (Math.abs(outI - outJ) < 1e-6) {
      [first, second] = Math.random() < 0.5 ? [i, j] : [j, i];
    } else {
      [first, second] = outI >= outJ ? [i, j] : [j, i];
    }
    return [first, second];
  }

  /** Given `first`, draw its most likely confused partner in `pool` via Boltzmann softmax. */
  samplePartner(mode: Mode, first: number, pool: number[]): number | null {
    const others = [...new Set(pool.filter((p) => p !== first && p >= 0 && p < 12))];
    if (!others.length) return null;
    const masses = others.map((p) => this.symmetricMass(mode, first, p));
    const maxM = Math.max(...masses);
    if (maxM < 0.02) return null;
    const weights = masses.map((m) => Math.exp(this.beta * (m - maxM)));
    const total = weights.reduce((s, w) => s + w, 0);
    let r = Math.random() * total;
    for (let k = 0; k < others.length; k++) {
      r -= weights[k];
      if (r <= 0) return others[k];
    }
    return others[others.length - 1];
  }
}
