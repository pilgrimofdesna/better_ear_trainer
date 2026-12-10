import { describe, expect, it } from 'vitest';
import { DRONE_FADE_QUESTIONS, buildQuestion, droneLevelAt, freeContour, noPresentation, notePlayback } from './question';
import { WeaknessModel } from '../adaptive/model';
import { DEFAULTS } from '../settings';
import { pc } from '../music/theory';

const T = 1_700_000_000_000;

describe('notePlayback', () => {
  it('sets the first presentation and only logs replays', () => {
    let p = notePlayback(noPresentation(), T, T + 3000, T + 4000); // context, then target
    expect(p).toEqual({ tPlays: [T + 3000], tAudioStart: T + 3000, tAudioEnd: T + 4000 });
    p = notePlayback(p, T + 6000, T + 6120, T + 7120); // 다시 듣기 after the target sounded
    expect(p).toEqual({ tPlays: [T + 3000, T + 6120], tAudioStart: T + 3000, tAudioEnd: T + 4000 });
    p = notePlayback(p, T + 9000, T + 12000, T + 13000); // 맥락부터
    expect(p.tPlays).toEqual([T + 3000, T + 6120, T + 12000]);
    expect(p.tAudioStart).toBe(T + 3000);
  });

  it('latencies of inputs before and after a replay stay positive', () => {
    // the dictation case from the review: two notes, replay, two more notes
    let p = notePlayback(noPresentation(), T, T, T + 3000);
    p = notePlayback(p, T + 6000, T + 6120, T + 9120);
    const noteDur = 0.6;
    const tInputs = [T + 3000, T + 3500, T + 9000, T + 9400];
    const lat = tInputs.map((ti, i) => ti - (p.tAudioStart + i * noteDur * 1000));
    expect(lat.every((x) => x > 0)).toBe(true);
  });

  it('a playback cut off before its target sounded does not count as presented', () => {
    // replay pressed during the first context: the first target never played
    let p = notePlayback(noPresentation(), T, T + 3000, T + 4000);
    p = notePlayback(p, T + 1500, T + 1620, T + 2620);
    expect(p).toEqual({ tPlays: [T + 1620], tAudioStart: T + 1620, tAudioEnd: T + 2620 });
    // a replay cut off mid-context after the target had sounded keeps the first one
    p = notePlayback(p, T + 5000, T + 8000, T + 9000);
    p = notePlayback(p, T + 6000, T + 6120, T + 7120);
    expect(p).toEqual({ tPlays: [T + 1620, T + 6120], tAudioStart: T + 1620, tAudioEnd: T + 2620 });
  });

  it('does not mutate its input', () => {
    const p0 = notePlayback(noPresentation(), T, T + 100, T + 200);
    const copy = structuredClone(p0);
    notePlayback(p0, T + 500, T + 600, T + 700);
    expect(p0).toEqual(copy);
  });
});

describe('session drone level', () => {
  it('stays put, or fades to silence over the session', () => {
    expect(droneLevelAt(0.5, false, 100)).toBe(0.5);
    expect(droneLevelAt(0.5, true, 0)).toBe(0.5);
    expect(droneLevelAt(0.5, true, DRONE_FADE_QUESTIONS / 2)).toBeCloseTo(0.25);
    expect(droneLevelAt(0.5, true, DRONE_FADE_QUESTIONS)).toBe(0);
    expect(droneLevelAt(0.5, true, DRONE_FADE_QUESTIONS + 5)).toBe(0);
  });
});

describe('drone questions', () => {
  const build = (
    exercise: 'single' | 'dictation',
    drone: boolean,
    droneMix: boolean,
    preset: 'diatonic' | 'chromatic' = 'diatonic',
    allowDoWithDrone = true,
  ) =>
    buildQuestion({
      exercise,
      s: {
        ...DEFAULTS,
        single: { ...DEFAULTS.single, drone, droneMix, preset },
        dictation: { ...DEFAULTS.dictation, drone, droneMix, preset, allowDoWithDrone },
      },
      slot: { selection: 'random', blockPos: 0, pairPos: 0 },
      model: new WeaknessModel(),
      index: 0,
      prevRef: null,
      prevTargetPc: null,
    });

  it('single: never asks or offers do over a drone', () => {
    for (const preset of ['diatonic', 'chromatic'] as const) {
      for (let i = 0; i < 150; i++) {
        const q = build('single', true, false, preset);
        expect(q.drone).toBe(true);
        expect(q.choiceSet).not.toContain(0);
        expect(q.target.map(pc)).not.toContain(0);
      }
    }
  });

  it('single: random mix gives both kinds, and do only without the drone', () => {
    let on = 0;
    let doWithoutDrone = 0;
    for (let i = 0; i < 400; i++) {
      const q = build('single', false, true);
      if (q.drone) {
        on++;
        expect(q.target.map(pc)).not.toContain(0);
      } else if (q.target.map(pc).includes(0)) doWithoutDrone++;
    }
    expect(on).toBeGreaterThan(140);
    expect(on).toBeLessThan(260);
    expect(doWithoutDrone).toBeGreaterThan(0);
  });

  it('dictation: keeps do (0) over a drone by default (v0.11 allowDoWithDrone), and omits it when disabled', () => {
    let withDo = 0;
    for (let i = 0; i < 120; i++) {
      const q = build('dictation', true, false, 'chromatic', true);
      expect(q.drone).toBe(true);
      expect(q.choiceSet).toContain(0);
      if (q.target.map(pc).includes(0)) withDo++;
    }
    expect(withDo).toBeGreaterThan(10);

    for (let i = 0; i < 80; i++) {
      const q = build('dictation', true, false, 'chromatic', false);
      expect(q.drone).toBe(true);
      expect(q.choiceSet).not.toContain(0);
      expect(q.target.map(pc)).not.toContain(0);
    }
  });

  it('off means no drone and do stays in', () => {
    const q = build('single', false, false);
    expect(q.drone).toBe(false);
    expect(q.choiceSet).toContain(0);
  });
});

describe('free contour (octave mode)', () => {
  it('sends each move up or down about equally, within an octave of the first note', () => {
    let up = 0;
    let down = 0;
    for (let i = 0; i < 2000; i++) {
      const out = freeContour([7, 2]); // sol → re
      expect(out.map(pc)).toEqual([7, 2]);
      expect(Math.abs(out[1] - out[0])).toBeLessThanOrEqual(12);
      expect(Math.min(...out)).toBeGreaterThanOrEqual(-5);
      if (out[1] > out[0]) up++;
      else down++;
    }
    expect(up / 2000).toBeGreaterThan(0.44);
    expect(down / 2000).toBeGreaterThan(0.44);
    // longer lines never drift more than an octave from the first note
    for (let i = 0; i < 300; i++) {
      const out = freeContour([0, 4, 7, 11, 2, 9, 5, 0]);
      for (const x of out) expect(Math.abs(x - out[0])).toBeLessThanOrEqual(12);
      expect(out.map(pc)).toEqual([0, 4, 7, 11, 2, 9, 5, 0]);
    }
    expect(freeContour([4, 4])).toEqual([4, 4]);
  });

  it('octave questions are flagged and keep their degrees', () => {
    const q = buildQuestion({
      exercise: 'dictation',
      s: { ...DEFAULTS, dictation: { ...DEFAULTS.dictation, length: 3, octave: true } },
      slot: { selection: 'random', blockPos: 0, pairPos: 0 },
      model: new WeaknessModel(),
      index: 0,
      prevRef: null,
      prevTargetPc: null,
    });
    expect(q.octave).toBe(true);
    expect(q.patterns.length).toBeGreaterThan(0);
  });
});
