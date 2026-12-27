import { describe, expect, it } from 'vitest';
import { padSlots } from './DegreePad';
import { presetDegrees } from '../music/theory';

describe('answer buttons', () => {
  const all = Array.from({ length: 12 }, (_, p) => p);

  it('stand side by side up to seven', () => {
    for (const mode of ['major', 'minor'] as const) {
      const scale = presetDegrees('diatonic', mode, []);
      expect(padSlots(scale)).toEqual({ cols: 7, slots: scale });
    }
    expect(padSlots([0, 6, 11])).toEqual({ cols: 3, slots: [0, 6, 11] });
  });

  it('are two even rows of six beyond that, nothing like a piano', () => {
    expect(padSlots(all)).toEqual({ cols: 6, slots: all });
  });

  it('keep their places when a tone is not in play, as do under a drone', () => {
    const { cols, slots } = padSlots(all.slice(1));
    expect(cols).toBe(6);
    expect(slots).toEqual([null, ...all.slice(1)]);
  });
});

import { labelFor } from '../music/theory';
describe('naming systems', () => {
  it('names minor degrees in each system', () => {
    // C minor (tonicPc 0): 1, ♭3 and the raised 7th
    const names = (kind: Parameters<typeof labelFor>[0]) => [0, 3, 11].map((p) => labelFor(kind, p, 'minor', 0));
    expect(names('degree')).toEqual(['1', '3', '♯7']);
    expect(names('do')).toEqual(['do', 'me', 'ti']);
    expect(names('la')).toEqual(['la', 'do', 'si']);
    expect(names('movable0')).toEqual(['0', '3', '11']);
    expect([0, 3, 11].map((p) => labelFor('note', p, 'minor', 9))).toEqual(['A', 'C', 'G♯']); // A minor
    expect(labelFor('fixed0', 3, 'minor', 9)).toBe('0');
  });
});

describe('note spelling', () => {
  it('spells from the key', () => {
    const scale = (mode: 'major' | 'minor', t: number, pcs: number[]) => pcs.map((p) => labelFor('note', p, mode, t)).join(' ');
    expect(scale('major', 6, [0, 2, 4, 5, 7, 9, 11])).toBe('F♯ G♯ A♯ B C♯ D♯ E♯');
    expect(scale('major', 3, [0, 2, 4, 5, 7, 9, 11])).toBe('E♭ F G A♭ B♭ C D');
    expect(scale('minor', 2, [0, 2, 3, 5, 7, 8, 10, 11])).toBe('D E F G A B♭ C C♯');
  });
});
