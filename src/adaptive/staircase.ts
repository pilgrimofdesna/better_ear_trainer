// Levitt's (1971) Transformed 3-Up 1-Down Staircase for adaptive `noteIoi` pacing
// (theoretical convergence: 0.5^(1/3) ≈ 79.4% pass rate) and Sperling (1960) Post-Cue
// Partial Report selector.

import type { ReportMode } from '../data/db';
import { rand } from '../music/theory';

export const IOI_LADDER_MS = [800, 680, 580, 490, 420, 360] as const;

export interface StaircaseTrialOutcome {
  degreeAllCorrect: boolean;
  octaveMode?: boolean;
  octaveAllCorrect?: boolean;
  aided?: number;
  replays: number;
  contextReplays: number;
  length: number;
  elapsedAfterUnlockMs: number; // tSubmit - (tAudioEnd + echoicLockMs)
}

/**
 * Pure 3-Up 1-Down staircase controller over `IOI_LADDER_MS`.
 * - Pass(1): unaided, zero replays/contextReplays, all required answers right,
 *   and completed within `length * 1500ms` after keypad unlock.
 * - 3 consecutive Passes -> 1 step faster (smaller IOI, e.g. 800 -> 680ms).
 * - 1 Fail -> immediate reset of pass streak and 1 step slower (larger IOI, e.g. 680 -> 800ms).
 */
export class IoiStaircase {
  private stepIdx: number;
  private streak = 0;

  constructor(initialIoiMs = 800) {
    this.stepIdx = IoiStaircase.nearestStep(initialIoiMs);
  }

  static nearestStep(ms: number): number {
    let best = 0;
    let bestDiff = Infinity;
    IOI_LADDER_MS.forEach((v, i) => {
      const d = Math.abs(v - ms);
      if (d < bestDiff) {
        bestDiff = d;
        best = i;
      }
    });
    return best;
  }

  static isPass(o: StaircaseTrialOutcome): boolean {
    const right = o.octaveMode ? !!o.octaveAllCorrect : o.degreeAllCorrect;
    if (!right) return false;
    if (o.aided && o.aided > 0) return false;
    if (o.replays > 0 || o.contextReplays > 0) return false;
    const limitMs = Math.max(1, o.length) * 1500;
    return o.elapsedAfterUnlockMs <= limitMs;
  }

  get currentIoiMs(): number {
    return IOI_LADDER_MS[this.stepIdx];
  }

  get currentIoiSec(): number {
    return IOI_LADDER_MS[this.stepIdx] / 1000;
  }

  get passStreak(): number {
    return this.streak;
  }

  snapshot(): { stepIdx: number; streak: number } {
    return { stepIdx: this.stepIdx, streak: this.streak };
  }

  restore(snap: { stepIdx: number; streak: number }) {
    this.stepIdx = Math.max(0, Math.min(IOI_LADDER_MS.length - 1, snap.stepIdx));
    this.streak = Math.max(0, snap.streak);
  }

  record(outcome: StaircaseTrialOutcome): { passed: boolean; nextIoiMs: number; changed: boolean } {
    const passed = IoiStaircase.isPass(outcome);
    const prevIdx = this.stepIdx;
    if (passed) {
      this.streak++;
      if (this.streak >= 3) {
        this.streak = 0;
        this.stepIdx = Math.min(IOI_LADDER_MS.length - 1, this.stepIdx + 1);
      }
    } else {
      this.streak = 0;
      this.stepIdx = Math.max(0, this.stepIdx - 1);
    }
    return { passed, nextIoiMs: this.currentIoiMs, changed: this.stepIdx !== prevIdx };
  }
}

export interface SperlingPlan {
  reportMode: ReportMode;
  askedOrder: number[];
  unasked: number[];
}

/**
 * Choose full report vs Sperling post-cue partial report (single position or reverse order).
 * The cue is hidden while audio plays and revealed only when input unlocks, forcing holistic
 * echoic capture of the entire sequence.
 */
export function chooseSperlingReport(length: number, prob = 0.2): SperlingPlan {
  const all = Array.from({ length }, (_, i) => i);
  if (length <= 1 || Math.random() >= prob) {
    return { reportMode: 'full', askedOrder: all, unasked: [] };
  }
  // Half single-index post-cue ("N번째 음만 입력"), half reverse retrieval ("끝음부터 역순 입력")
  if (Math.random() < 0.5) {
    // Prefer interior/non-initial positions when length >= 3, but allow any index
    const targetIdx = length >= 3 && Math.random() < 0.75 ? 1 + rand(length - 1) : rand(length);
    return {
      reportMode: 'single_index',
      askedOrder: [targetIdx],
      unasked: all.filter((i) => i !== targetIdx),
    };
  }
  return {
    reportMode: 'reverse',
    askedOrder: [...all].reverse(),
    unasked: [],
  };
}
