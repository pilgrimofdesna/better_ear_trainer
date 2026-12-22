import { describe, expect, it } from 'vitest';
import { CHORD_CHIPS, chordChipOn, chordSummary, dictationSummary, progressionSummary, singleSummary, toggleChordChip } from './homeSummary';
import { DEFAULTS, type Settings } from '../settings';
import { QUALITIES, type Quality } from '../music/chords';
import type { DegreePreset, Mode } from '../music/theory';

/** The default settings with a few changes. */
function withSettings(change: (s: Settings) => void = () => {}): Settings {
  const s = structuredClone(DEFAULTS);
  change(s);
  return s;
}

describe('single summary', () => {
  it('reads the defaults', () => {
    expect(singleSummary(withSettings())).toBe('다이아토닉 · 장조 · 드론 끔');
  });

  it('names the preset, both modes and the drone', () => {
    const s = withSettings((x) => {
      x.single.preset = 'chromatic';
      x.single.modes = ['major', 'minor'];
    });
    expect(singleSummary(s)).toBe('크로매틱 · 장조+단조 · 드론 끔');
  });

  it('has a name for every preset, the custom one too', () => {
    const name = (preset: DegreePreset) => singleSummary(withSettings((x) => (x.single.preset = preset))).split(' · ')[0];
    expect((['triad', 'diatonic', 'chromatic', 'custom'] as const).map(name)).toEqual(['1·3·5', '다이아토닉', '크로매틱', '직접 선택']);
  });

  it('puts major first whatever order the modes were switched on in', () => {
    const modes = (m: Mode[]) => singleSummary(withSettings((x) => (x.single.modes = m))).split(' · ')[1];
    expect(modes(['minor', 'major'])).toBe('장조+단조');
    expect(modes(['minor'])).toBe('단조');
  });

  it('says the drone state the way the chips show it', () => {
    const drone = (on: boolean, mix: boolean) =>
      singleSummary(
        withSettings((x) => {
          x.single.drone = on;
          x.single.droneMix = mix;
        }),
      )
        .split(' · ')
        .at(-1);
    expect(drone(false, false)).toBe('드론 끔');
    expect(drone(true, false)).toBe('드론 항상');
    expect(drone(false, true)).toBe('드론 섞기');
    expect(drone(true, true)).toBe('드론 항상'); // the chips light "항상" for this too
  });

  it('puts the piano keyboard in front, and leaves its octave rule out', () => {
    const s = withSettings((x) => {
      x.single.keys = x.dictation.keys = true;
      x.dictation.octave = true;
    });
    expect(singleSummary(s)).toBe('건반 · 다이아토닉 · 장조 · 드론 끔');
    expect(dictationSummary(s)).not.toContain('옥타브까지');
  });

  it('does not read the dictation card', () => {
    const s = withSettings((x) => {
      x.dictation.preset = 'chromatic';
      x.dictation.modes = ['minor'];
      x.dictation.drone = true;
    });
    expect(singleSummary(s)).toBe('다이아토닉 · 장조 · 드론 끔');
  });
});

describe('dictation summary', () => {
  it('adds the note count, and the octave only when it is on', () => {
    const s = withSettings((x) => {
      x.dictation.length = 3;
      x.dictation.octave = true;
    });
    expect(dictationSummary(s)).toBe('다이아토닉 · 장조 · 3음 · 옥타브까지 · 드론 끔');
    s.dictation.octave = false;
    expect(dictationSummary(s)).toBe('다이아토닉 · 장조 · 3음 · 드론 끔');
  });

  it('reads the defaults, and its own card only', () => {
    const s = withSettings((x) => {
      x.single.preset = 'triad';
      x.single.droneMix = true;
    });
    expect(dictationSummary(s)).toBe('다이아토닉 · 장조 · 4음 · 드론 끔');
  });

  it('follows every option of the card', () => {
    const s = withSettings((x) => {
      x.dictation.preset = 'custom';
      x.dictation.modes = ['minor', 'major'];
      x.dictation.length = 8;
      x.dictation.octave = true;
      x.dictation.droneMix = true;
    });
    expect(dictationSummary(s)).toBe('직접 선택 · 장조+단조 · 8음 · 옥타브까지 · 드론 섞기');
  });
});

describe('chord summary', () => {
  it('reads the defaults', () => {
    expect(chordSummary(withSettings())).toBe('Maj min dim aug sus · 기본 위치만 · 동시에');
  });

  it('says inversions and the way of playing', () => {
    const s = withSettings((x) => {
      x.chord.inversions = true;
      x.chord.play = 'arp';
    });
    expect(chordSummary(s)).toBe('Maj min dim aug sus · 자리바꿈 포함 · 펼쳐서');
    s.chord.play = 'mix';
    expect(chordSummary(s)).toBe('Maj min dim aug sus · 자리바꿈 포함 · 섞기');
  });

  it('lists only the chords in play, in button order', () => {
    expect(chordSummary(withSettings((x) => (x.chord.qualities = ['sus2', 'sus4', 'min', 'maj'])))).toBe('Maj min sus · 기본 위치만 · 동시에');
    expect(chordSummary(withSettings((x) => (x.chord.qualities = ['dim', 'aug'])))).toBe('dim aug · 기본 위치만 · 동시에');
  });

  it('names sus4 and sus2 when they are answered apart', () => {
    expect(chordSummary(withSettings((x) => (x.chord.splitSus = true)))).toBe('Maj min dim aug sus4 sus2 · 기본 위치만 · 동시에');
  });
});

// home.css was laid out against measured widths of the longest lines (about 301 px for the
// dictation one in Noto Sans KR at 13 px, before its tighter tracking). A longer wording has
// to be measured again: these tests only notice that a line grew.
describe('longest summary lines', () => {
  const presets = ['triad', 'diatonic', 'chromatic', 'custom'] as const;
  const modeSets: Mode[][] = [['major'], ['minor'], ['major', 'minor']];
  const drones = [
    [false, false],
    [true, false],
    [false, true],
  ] as const;
  // a Hangul syllable is about twice as wide as a digit or a Latin letter at this size
  const width = (line: string) => [...line].reduce((w, ch) => w + (/[가-힣]/.test(ch) ? 2 : 1), 0);
  const longest = (lines: string[]) => lines.reduce((a, b) => (width(b) > width(a) ? b : a));

  it('single and dictation', () => {
    const single: string[] = [];
    const dictation: string[] = [];
    for (const preset of presets)
      for (const modes of modeSets)
        for (const [drone, droneMix] of drones)
          for (const length of [2, 3, 4, 5, 6, 8])
            for (const octave of [false, true]) {
              const s = withSettings((x) => {
                x.single = { ...x.single, preset, modes, drone, droneMix };
                x.dictation = { ...x.dictation, preset, modes, drone, droneMix, length, octave };
              });
              single.push(singleSummary(s));
              dictation.push(dictationSummary(s));
            }
    expect(longest(single)).toBe('다이아토닉 · 장조+단조 · 드론 항상');
    expect(longest(dictation)).toBe('다이아토닉 · 장조+단조 · 2음 · 옥타브까지 · 드론 항상');
  });

  it('chord', () => {
    const lines: string[] = [];
    for (const splitSus of [false, true])
      for (const inversions of [false, true])
        for (const play of ['block', 'arp', 'mix'] as const) lines.push(chordSummary(withSettings((x) => (x.chord = { ...x.chord, splitSus, inversions, play }))));
    expect(longest(lines)).toBe('Maj min dim aug sus4 sus2 · 자리바꿈 포함 · 동시에');
    expect(longest(lines.filter((l) => !l.includes('sus4')))).toBe('Maj min dim aug sus · 자리바꿈 포함 · 동시에');
  });
});

describe('chord chips', () => {
  const ALL: Quality[] = [...QUALITIES];

  it('are five: sus4 and sus2 share one', () => {
    expect(CHORD_CHIPS).toEqual(['maj', 'min', 'dim', 'aug', 'sus']);
    expect(CHORD_CHIPS.every((c) => chordChipOn(ALL, c))).toBe(true);
  });

  it('light for what is in play; sus for either sus chord', () => {
    expect(CHORD_CHIPS.filter((c) => chordChipOn(['maj', 'dim'], c))).toEqual(['maj', 'dim']);
    expect(chordChipOn(['maj', 'sus4'], 'sus')).toBe(true);
    expect(chordChipOn(['maj', 'sus2'], 'sus')).toBe(true);
    expect(chordChipOn(['maj', 'min'], 'sus')).toBe(false);
  });

  it('a tap takes a chord out and another puts it back in its place', () => {
    const without = toggleChordChip(ALL, 'min');
    expect(without).toEqual(['maj', 'dim', 'aug', 'sus4', 'sus2']);
    expect(toggleChordChip(without, 'min')).toEqual(ALL);
  });

  it('the sus chip moves sus4 and sus2 together', () => {
    const without = toggleChordChip(ALL, 'sus');
    expect(without).toEqual(['maj', 'min', 'dim', 'aug']);
    expect(toggleChordChip(without, 'sus')).toEqual(ALL);
    // one sus chord alone (not something the chips produce) still counts as the chip being on
    expect(toggleChordChip(['maj', 'min', 'sus2'], 'sus')).toEqual(['maj', 'min']);
  });

  it('keeps the canonical order whatever order it was given', () => {
    expect(toggleChordChip(['sus2', 'aug', 'sus4'], 'maj')).toEqual(['maj', 'aug', 'sus4', 'sus2']);
    expect(toggleChordChip(['aug', 'min', 'maj'], 'sus')).toEqual(['maj', 'min', 'aug', 'sus4', 'sus2']);
  });

  it('leaves the other chords as they were', () => {
    expect(toggleChordChip(['maj', 'min', 'sus4'], 'dim')).toEqual(['maj', 'min', 'dim', 'sus4']);
  });

  it('ignores a tap that would leave one chip on', () => {
    expect(toggleChordChip(['maj', 'min'], 'min')).toEqual(['maj', 'min']);
    expect(toggleChordChip(['maj', 'min'], 'maj')).toEqual(['maj', 'min']);
    // two chips, three qualities: the count is over chips
    expect(toggleChordChip(['maj', 'sus4', 'sus2'], 'maj')).toEqual(['maj', 'sus4', 'sus2']);
    expect(toggleChordChip(['maj', 'sus4', 'sus2'], 'sus')).toEqual(['maj', 'sus4', 'sus2']);
    // three chips can still go down to two
    expect(toggleChordChip(['maj', 'min', 'sus4', 'sus2'], 'sus')).toEqual(['maj', 'min']);
  });

  it('never gets under two chips, tapping every chip off in turn', () => {
    let q = ALL;
    for (const chip of CHORD_CHIPS) q = toggleChordChip(q, chip);
    expect(q).toEqual(['aug', 'sus4', 'sus2']);
    expect(CHORD_CHIPS.filter((c) => chordChipOn(q, c))).toHaveLength(2);
  });

  it('does not change the list it is given', () => {
    const before: Quality[] = ['maj', 'min', 'dim'];
    toggleChordChip(before, 'dim');
    toggleChordChip(before, 'sus');
    expect(before).toEqual(['maj', 'min', 'dim']);
  });
});

describe('progression summary', () => {
  const of = (p: Partial<Settings['progression']>) => progressionSummary(withSettings((x) => (x.progression = { ...x.progression, ...p }))).replace(/\u2002/g, ' ');

  it('reads the defaults', () => {
    expect(of({})).toBe('I IV V vi · 장조 · 화음 3개 · 소리 섞기');
  });

  it('names the chords as the mode in play does', () => {
    expect(of({ set: 'three', modes: ['minor'], length: 2, sound: 'pad' })).toBe('i iv V · 단조 · 화음 2개 · 패드');
    expect(of({ set: 'four', modes: ['minor', 'major'], sound: 'piano' })).toBe('I IV V vi · 장조+단조 · 화음 3개 · 피아노');
    expect(of({ set: 'six', length: 4 })).toBe('여섯 화음 · 장조 · 화음 4개 · 소리 섞기');
  });
});
