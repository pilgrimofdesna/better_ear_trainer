import { describe, expect, it } from 'vitest';
import { TONIC_TRIAD, inScale, pc } from './theory';
import { bayesianKeyCheck } from './keyfinder';
import { generateMelody } from './melody';
import { evaluateSequenceMelody, generateGrammarMelody, pickParityPair, resolveParityPartner } from './grammar';
import { generatePoly2, poly2Events } from './poly2';
import { PAD_CHORDS, generatePadQuestion, padArpeggioThenFusedEvents, padChordEvents } from './pad';
import { generateGuideToneQuestion, guideToneEvents } from './guidetone';

describe('Bayesian 24-key normalized log-likelihood evaluator', () => {
  it('ranks Diatonic Sandwich chromatic lines #1 in the home key while rejecting unanchored 2-note traps', () => {
    // Module 1 canonical examples: anchored [0,4,7,10,9], [0,4,7,6,7], [4,2,1,0]
    for (const seq of [
      [0, 4, 7, 10, 9],
      [0, 4, 7, 6, 7],
      [4, 2, 1, 0],
    ]) {
      const b = bayesianKeyCheck(seq, 0, 'major');
      expect(b.rank).toBe(1);
      expect(b.margin).toBeGreaterThan(0.05);
      expect(b.trapMargin).toBeGreaterThan(0.1);
    }
    // Unanchored 2-note chromatic trap [10, 9] (te -> la): C major loses to F/Bb major
    const trap = bayesianKeyCheck([10, 9], 0, 'major');
    expect(trap.rank).toBeGreaterThan(1);
    expect(trap.margin).toBeLessThan(0);

    // Stage 3 appoggiatura motifs: [1, 0, 7] and [6, 7, 4, 0] stay within top 4,
    // while tonic-less [6, 7, 4] (E-F#-G, diatonic in Em/G/D/Bm) is rejected by Stage 1/2
    expect(bayesianKeyCheck([1, 0, 7], 0, 'major').rank).toBeLessThanOrEqual(4);
    expect(bayesianKeyCheck([6, 7, 4, 0], 0, 'major').rank).toBeLessThanOrEqual(4);
    expect(bayesianKeyCheck([6, 7, 4], 0, 'major').rank).toBeGreaterThan(2);
  });
});

describe('3-stage chromatic operator grammar & parity pairs', () => {
  for (const mode of ['major', 'minor'] as const) {
    it(`${mode} Stage 1 (Diatonic Sandwich): pos 0..1 diatonic triad anchor, exact 1 chromatic note, resolved ending, rank 1`, () => {
      for (const length of [4, 5]) {
        for (let i = 0; i < 60; i++) {
          const m = generateGrammarMelody({ mode, stage: 1, length, maxLeap: 7 });
          expect(m.semis).toHaveLength(length);
          expect(inScale(m.semis[0], mode)).toBe(true);
          expect(inScale(m.semis[1], mode)).toBe(true);
          expect(inScale(m.semis[m.semis.length - 1], mode)).toBe(true);
          expect(
            TONIC_TRIAD[mode].includes(pc(m.semis[0])) || TONIC_TRIAD[mode].includes(pc(m.semis[1])),
          ).toBe(true);
          expect(m.semis.filter((s) => !inScale(s, mode))).toHaveLength(1);
          expect(m.bayesianRank).toBe(1);
          for (let j = 1; j < m.semis.length; j++) {
            expect(Math.abs(m.semis[j] - m.semis[j - 1])).toBeLessThanOrEqual(7);
          }
        }
      }
    });

    it(`${mode} Stage 2 (Line Cliché & Dual Operator): 1..2 chromatic notes, default maxLeap=7, always ends on resolved scale tone`, () => {
      for (const length of [4, 5]) {
        for (let i = 0; i < 60; i++) {
          const m = generateGrammarMelody({ mode, stage: 2, length, maxLeap: 7 });
          expect(m.semis).toHaveLength(length);
          const chrom = m.semis.filter((s) => !inScale(s, mode)).length;
          expect(chrom).toBeGreaterThanOrEqual(1);
          expect(chrom).toBeLessThanOrEqual(2);
          expect(inScale(m.semis[m.semis.length - 1], mode)).toBe(true);
          expect(m.bayesianRank!).toBeLessThanOrEqual(2);
          for (let j = 1; j < m.semis.length; j++) {
            expect(Math.abs(m.semis[j] - m.semis[j - 1])).toBeLessThanOrEqual(7);
          }
        }
      }
    });

    it(`${mode} Stage 3 (Unanchored Motif): opens on chromatic appoggiatura, resolves to scale tone, rank <= 4`, () => {
      let chromaticOpenings = 0;
      for (let i = 0; i < 50; i++) {
        const m = generateGrammarMelody({ mode, stage: 3, length: 3, maxLeap: 7 });
        if (!inScale(m.semis[0], mode)) chromaticOpenings++;
        expect(inScale(m.semis[m.semis.length - 1], mode)).toBe(true);
        expect(m.bayesianRank!).toBeLessThanOrEqual(4);
      }
      expect(chromaticOpenings).toBe(50);
    });
  }

  it('picks Dual-Stream Parity minimal contrast pairs targeting confused degrees', () => {
    const p54 = pickParityPair('major', 4, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [5, 4]);
    expect(p54).not.toBeNull();
    expect(p54!.first).toHaveLength(4);
    expect(p54!.second).toHaveLength(4);
    expect(p54!.first.map(pc)).not.toEqual(p54!.second.map(pc));

    const p81 = pickParityPair('major', 4, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1]);
    expect(p81).not.toBeNull();
    expect(p81!.tag).toContain('8>7|1>0');

    // Deterministic pairPos=1 partner lookup & real key evaluation (no hardcoded 0.2 fake margin)
    const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const resolved = resolveParityPartner('major', p54!.tag, p54!.first, pool);
    expect(resolved).not.toBeNull();
    expect(resolved!.second.map(pc)).toEqual(p54!.second.map(pc));
    const roundTrip = resolveParityPartner('major', p54!.tag, resolved!.second, pool);
    expect(roundTrip!.second.map(pc)).toEqual(p54!.first.map(pc));

    const eval3 = evaluateSequenceMelody([7, 6, 5], 'major');
    expect(eval3.logLikelihoodMargin).not.toBe(0.2);
    expect(Number.isFinite(eval3.keyMargin)).toBe(true);
  });

  it('requireClearKey keeps 2-note melodies in top 4 keys without cannibalizing chromaticShare', () => {
    const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let clear = 0;
    let chrom = 0;
    const n = 200;
    for (let i = 0; i < n; i++) {
      const m = generateMelody({ mode: 'major', length: 2, pool, chromaticShare: 0.4, requireClearKey: true });
      if (m.keyRank <= 3) clear++;
      if (m.semis.some((s) => !inScale(s, 'major'))) chrom++;
    }
    expect(clear / n).toBeGreaterThan(0.95);
    expect(chrom / n).toBeGreaterThan(0.28);
    expect(chrom / n).toBeLessThan(0.52);
  });
});

describe('Module 3 (poly2), Module 4 (pad), and Module 5 (guidetone)', () => {
  it('poly2 maintains strict register separation, low_first ordering, and stage-appropriate timbres', () => {
    for (const mode of ['major', 'minor'] as const) {
      for (const stage of [1, 2] as const) {
        for (const length of [2, 3] as const) {
          for (let i = 0; i < 25; i++) {
            const g = generatePoly2({ mode, stage, length });
            expect(g.payload.inputOrder).toBe('low_first');
            expect(g.payload.lowerTimbre).toBe('epiano');
            expect(g.payload.upperTimbre).toBe(stage === 1 ? 'flute' : 'epiano');
            expect(g.target).toEqual([...g.payload.lowerVoice, ...g.payload.upperVoice]);
            expect(Math.max(...g.payload.lowerVoice)).toBeLessThan(Math.min(...g.payload.upperVoice));
            const both = poly2Events(g.payload, g.beatDur, 'both');
            const low = poly2Events(g.payload, g.beatDur, 'lower');
            const up = poly2Events(g.payload, g.beatDur, 'upper');
            expect(both.events).toHaveLength(low.events.length + up.events.length);
          }
        }
      }
    }
  });

  it('pad voicings are strictly ascending with 4 distinct pitch classes and valid string_pad events', () => {
    for (const mode of ['major', 'minor'] as const) {
      for (const chord of PAD_CHORDS[mode]) {
        for (const v of chord.voicings) {
          expect(v).toHaveLength(4);
          expect(v[0]).toBeLessThan(v[1]);
          expect(v[1]).toBeLessThan(v[2]);
          expect(v[2]).toBeLessThan(v[3]);
          expect(new Set(v.map(pc)).size).toBe(4);
          expect(v[0]).toBeLessThan(0);
        }
      }
      const q1 = generatePadQuestion({ mode, tier: 1, includeSecondary: false });
      expect(q1.functionChoices).toHaveLength(6);
      const q2 = generatePadQuestion({ mode, tier: 2, includeSecondary: true });
      expect(q2.functionChoices.length).toBeGreaterThan(6);
      expect(q2.payload.responsePhases.bassDegree).toBe(pc(q2.payload.voicingSemis[0]));
      expect(q2.payload.responsePhases.arpeggioDegrees).toEqual(q2.payload.voicingSemis.map(pc));
      expect(padChordEvents(q2.payload.voicingSemis).events.every((e) => e.envelope === 'string_pad')).toBe(true);
      expect(padArpeggioThenFusedEvents(q2.payload.voicingSemis).events).toHaveLength(8);
    }
  });

  it('guidetone progressions frame a strictly stepwise inner chromatic thread between bass and soprano', () => {
    for (const mode of ['major', 'minor'] as const) {
      for (const length of [3, 4] as const) {
        for (let i = 0; i < 25; i++) {
          const { payload, chordDur } = generateGuideToneQuestion({ mode, length });
          expect(payload.chords).toHaveLength(length);
          expect(payload.guideSemis).toHaveLength(length);
          expect([1, 2]).toContain(payload.guideVoiceIndex);
          payload.chords.forEach((c, ci) => {
            expect(c[0]).toBeLessThan(c[1]);
            expect(c[1]).toBeLessThan(c[2]);
            expect(c[2]).toBeLessThan(c[3]);
            expect(c[payload.guideVoiceIndex]).toBe(payload.guideSemis[ci]);
          });
          for (let j = 1; j < payload.guideSemis.length; j++) {
            expect(Math.abs(payload.guideSemis[j] - payload.guideSemis[j - 1])).toBeLessThanOrEqual(2);
          }
          const plain = guideToneEvents(payload, chordDur, false);
          const spot = guideToneEvents(payload, chordDur, true);
          expect(plain.events).toHaveLength(length * 4);
          expect(spot.events).toHaveLength(length * 5); // adds flute spotlight on the guide voice
        }
      }
    }
  });
});
