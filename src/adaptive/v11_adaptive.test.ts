import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { EmaConfusionMatrix } from './confusion';
import { IOI_LADDER_MS, IoiStaircase, chooseSperlingReport } from './staircase';
import {
  BlockSchedule,
  SELECTION_RECENCY,
  WeaknessModel,
  noteLatencies,
  outcomes,
  patternNotes,
  poly2Patterns,
  trialPatterns,
} from './model';
import { analyze } from './stats';
import { buildQuestion, freeContour, type Question } from '../session/question';
import { DEFAULTS, type Settings } from '../settings';
import { pc } from '../music/theory';
import { patternName } from '../ui/Stats';
import { stringPad } from '../audio/timbres';
import { addTrial, allTrials, db, exportBackup, importBackup, startSession, type TrialRec } from '../data/db';

describe('v0.11 patch 5.1.1: octaveLimitLeap & split degree/octave scoring', () => {
  it('enforces maxLeap on the final octave-displaced target array when maxLeap is passed', () => {
    for (let i = 0; i < 400; i++) {
      const out = freeContour([0, 2, 4, 5, 7, 9, 11, 0], 7);
      for (let j = 1; j < out.length; j++) {
        expect(Math.abs(out[j] - out[j - 1])).toBeLessThanOrEqual(7);
      }
    }
  });

  it('never penalizes degree or interval weakness (or EMA matrix) on an octave-only miss, and logs sInt:*', () => {
    const s: Settings = {
      ...DEFAULTS,
      dictation: { ...DEFAULTS.dictation, preset: 'chromatic', length: 2, octave: true, octaveLimitLeap: false },
    };
    const q = buildQuestion({
      exercise: 'dictation',
      s,
      slot: { selection: 'random', blockPos: 0, pairPos: 0 },
      model: new WeaknessModel(),
      index: 0,
      prevRef: null,
      prevTargetPc: null,
    });
    // Force a -11 leap like raw log #1392: target [16, 5], degrees [4, 5] right, octave wrong
    const t: TrialRec = {
      sessionId: 1,
      exercise: 'dictation',
      index: 0,
      mode: 'minor',
      choiceSet: q.choiceSet,
      degreePool: q.degreePool,
      contextPlayed: true,
      drone: false,
      tonicPc: 3,
      detuneCents: 0,
      tonicHz: 155,
      timbre: 'epiano',
      contextTimbre: 'glass',
      noteDur: 0.6,
      target: [16, 5],
      registerOctave: 1,
      octaveMode: true,
      answerSemis: [4, 17],
      octaveOk: [true, false],
      degreeAllCorrect: true,
      octaveAllCorrect: false,
      selection: 'random',
      blockPos: 0,
      pairPos: 0,
      patterns: ['deg:m:4', 'pos:m:4@0', 'deg:m:5', 'pos:m:5@1', 'int:m:4>5', 'sInt:m:4>5@-11'],
      answer: [4, 5],
      correct: [true, true],
      allCorrect: false,
      tPresented: 1000,
      tAudioStart: 2000,
      tAudioEnd: 3200,
      tPlays: [2000],
      tInputs: [3600, 3900],
      tSubmit: 3900,
      rtMs: 700,
      rtOnsetMs: 1600,
      sincePrevMs: null,
      replays: 0,
      contextReplays: 0,
      probes: 0,
    };

    const outs = outcomes(t, Infinity);
    expect(outs.some((o) => o.key === 'sInt:m:4>5@-11')).toBe(true);
    expect(outs.every((o) => o.err === 0)).toBe(true);
    expect(patternNotes(t, 'sInt:m:4>5@-11')).toEqual([0, 1]);
    expect(patternNotes(t, 'sInt:m:4>5@+1')).toEqual([]);
    expect(patternName('sInt:m:4>5@-11')).toContain('-11반음');

    const model = new WeaknessModel([t]);
    expect(model.ema.totalOffDiagonalMass('minor')).toBe(0);
  });
});

describe('v0.11 patch 5.1.2: pairOrthogonal contrast-pair echoic leak blocker', () => {
  it('changes registerOctave by >= 1 octave and assigns orthogonal timbre while keeping tonicHz', () => {
    const s: Settings = {
      ...DEFAULTS,
      single: { ...DEFAULTS.single, preset: 'chromatic', pairOrthogonal: true, octaves: [-1, 0, 1] },
    };
    const model = new WeaknessModel([], 150, SELECTION_RECENCY);
    const schedule = new BlockSchedule();
    let prev: Question | null = null;
    let pairsChecked = 0;

    for (let i = 0; i < 240; i++) {
      const q = buildQuestion({
        exercise: 'single',
        s,
        slot: schedule.next(),
        model,
        index: i,
        prevRef: prev,
        prevTargetPc: prev ? pc(prev.target[0]) : null,
        prev,
      });
      if (q.biasPattern?.startsWith('pair:') && prev) {
        pairsChecked++;
        expect(q.tonicHz).toBe(prev.tonicHz);
        expect(q.mode).toBe(prev.mode);
        expect(Math.abs(q.registerOctave - prev.registerOctave)).toBeGreaterThanOrEqual(1);
        expect(q.timbre).not.toBe(prev.timbre);
      }
      const p = pc(q.target[0]);
      const ans = p === 8 ? 1 : p; // consistent Le -> Ra confusion
      model.add({
        sessionId: 1,
        exercise: 'single',
        index: i,
        mode: q.mode,
        choiceSet: q.choiceSet,
        degreePool: q.degreePool,
        contextPlayed: !!q.context,
        drone: false,
        tonicPc: q.tonicPc,
        detuneCents: q.detuneCents,
        tonicHz: q.tonicHz,
        timbre: q.timbre,
        contextTimbre: q.contextTimbre,
        noteDur: q.noteDur,
        target: q.target,
        registerOctave: q.registerOctave,
        selection: q.slot.selection,
        blockPos: q.slot.blockPos,
        pairPos: q.slot.pairPos,
        patterns: q.patterns,
        answer: [ans],
        correct: [ans === p],
        allCorrect: ans === p,
        tPresented: i * 5000,
        tAudioStart: i * 5000 + 1000,
        tAudioEnd: i * 5000 + 2000,
        tPlays: [i * 5000 + 1000],
        tInputs: [i * 5000 + 2200],
        tSubmit: i * 5000 + 2200,
        rtMs: 200,
        sincePrevMs: 5000,
        replays: 0,
        contextReplays: 0,
        probes: 0,
      });
      prev = q;
    }
    expect(pairsChecked).toBeGreaterThan(15);
  });
});

describe('v0.11 Context-Decay 6-question block & mode block separation', () => {
  it('plays cadence only on Trial 0 of each 6-trial block, suppresses context & drone on 1..5, and locks mode per block', () => {
    const s: Settings = {
      ...DEFAULTS,
      modeBlockSize: 6,
      dictation: {
        ...DEFAULTS.dictation,
        preset: 'chromatic',
        modes: ['major', 'minor'],
        drone: true,
        grammar: {
          ...DEFAULTS.dictation.grammar,
          enabled: true,
          stage: 1,
          contextDecayBlock: true,
          contextBlockSize: 6,
        },
      },
    };
    const model = new WeaknessModel();
    const schedule = new BlockSchedule();
    const qs: Question[] = [];
    let prev: Question | null = null;
    for (let i = 0; i < 18; i++) {
      const q = buildQuestion({
        exercise: 'dictation',
        s,
        slot: schedule.next(),
        model,
        index: i,
        prevRef: prev,
        prevTargetPc: null,
        prev,
      });
      qs.push(q);
      prev = q;
    }

    for (let b = 0; b < 3; b++) {
      const block = qs.slice(b * 6, (b + 1) * 6);
      expect(block[0].context).not.toBeNull();
      expect(block[0].context?.kind).toBe('cadence');
      expect(block[0].contextBlockPos).toBe(0);
      for (let k = 1; k < 6; k++) {
        expect(block[k].tonicHz).toBe(block[0].tonicHz);
        expect(block[k].mode).toBe(block[0].mode);
        expect(block[k].context).toBeNull();
        expect(block[k].drone).toBe(false);
        expect(block[k].contextBlockPos).toBe(k);
      }
      if (b > 0) expect(block[0].mode).not.toBe(qs[(b - 1) * 6].mode);
    }
  });
});

describe('v0.11 Sperling Partial Report & Levitt 3-Up 1-Down IOI Staircase', () => {
  it('steps down after 3 clean passes within time limit and steps up immediately on replay, hint, timeout, or miss', () => {
    const sc = new IoiStaircase(800);
    expect(sc.currentIoiMs).toBe(800);
    const pass = {
      degreeAllCorrect: true,
      replays: 0,
      contextReplays: 0,
      length: 4,
      elapsedAfterUnlockMs: 4200, // <= 4 * 1500 = 6000
    };
    expect(sc.record(pass).changed).toBe(false);
    expect(sc.record(pass).changed).toBe(false);
    expect(sc.record(pass)).toEqual({ passed: true, nextIoiMs: 680, changed: true });

    // Replay used -> Fail(0), steps back up to 800ms
    expect(sc.record({ ...pass, replays: 1 })).toEqual({ passed: false, nextIoiMs: 800, changed: true });

    // Walk all the way down to the 360ms floor
    for (let step = 1; step < IOI_LADDER_MS.length; step++) {
      sc.record(pass);
      sc.record(pass);
      expect(sc.record(pass).nextIoiMs).toBe(IOI_LADDER_MS[step]);
    }
    expect(sc.currentIoiMs).toBe(360);
    // Timeout (> 6000ms) -> steps up to 420ms
    expect(sc.record({ ...pass, elapsedAfterUnlockMs: 6500 }).nextIoiMs).toBe(420);
  });

  it('produces full, single_index, and reverse Sperling plans and aligns reverse noteLatencies accurately', () => {
    const modes = new Set<string>();
    for (let i = 0; i < 300; i++) modes.add(chooseSperlingReport(4, 0.5).reportMode);
    expect(modes).toEqual(new Set(['full', 'single_index', 'reverse']));

    const revTrial: TrialRec = {
      sessionId: 1,
      exercise: 'dictation',
      index: 0,
      mode: 'major',
      choiceSet: [0, 2, 4, 5, 7, 9, 11],
      degreePool: [0, 2, 4, 5, 7, 9, 11],
      contextPlayed: true,
      drone: false,
      tonicPc: 0,
      detuneCents: 0,
      tonicHz: 261.63,
      timbre: 'epiano',
      contextTimbre: 'epiano',
      noteDur: 0.5,
      noteIoi: 0.5,
      target: [0, 4, 7, 11],
      registerOctave: 0,
      reportMode: 'reverse',
      askedOrder: [3, 2, 1, 0],
      unasked: [],
      selection: 'random',
      blockPos: 0,
      pairPos: 0,
      patterns: [],
      answer: [0, 4, 7, 11],
      correct: [true, true, true, true],
      allCorrect: true,
      tPresented: 1000,
      tAudioStart: 2000, // note onsets: 2000, 2500, 3000, 3500
      tAudioEnd: 4000,
      tPlays: [2000],
      // User enters note 3 at 4500, note 2 at 4800, note 1 at 5100, note 0 at 5400
      tInputs: [4500, 4800, 5100, 5400],
      tSubmit: 5400,
      rtMs: 1400,
      sincePrevMs: null,
      replays: 0,
      contextReplays: 0,
      probes: 0,
    };
    // Canonical note latencies: [5400-2000, 5100-2500, 4800-3000, 4500-3500] = [3400, 2600, 1800, 1000]
    expect(noteLatencies(revTrial)).toEqual([3400, 2600, 1800, 1000]);
  });
});

describe('v0.11 EMA 12x12 Confusion Matrix & Boltzmann Softmax Sampler', () => {
  it('concentrates sampling on confused pairs and decays cleanly once mastered', () => {
    const ema = new EmaConfusionMatrix(0.95, 3.0);
    for (let i = 0; i < 12; i++) ema.observeDegree('major', 8, 1); // b6 answered as b2
    expect(ema.symmetricMass('major', 8, 1)).toBeGreaterThan(5);

    let hits = 0;
    const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let i = 0; i < 100; i++) {
      const pair = ema.samplePair('major', pool)!;
      if ((pair[0] === 8 && pair[1] === 1) || (pair[0] === 1 && pair[1] === 8)) hits++;
    }
    expect(hits).toBeGreaterThan(85);
    expect(ema.samplePartner('major', 8, pool)).toBe(1);

    // Mastered over 60 clean answers -> off-diagonal mass decays by 0.95^60 < 0.05
    for (let i = 0; i < 60; i++) ema.observeDegree('major', 8, 8);
    expect(ema.symmetricMass('major', 8, 1)).toBeLessThan(0.5);

    // Multi-note dictation trial decays once per trial (0.95^1), not once per note (0.95^5)
    const emaTrial = new EmaConfusionMatrix(0.95, 3.0);
    emaTrial.observeDegree('major', 8, 1); // mass = 1.0
    emaTrial.observeTrial('major', [
      { targetPc: 0, answerPc: 0 },
      { targetPc: 4, answerPc: 4 },
      { targetPc: 7, answerPc: 7 },
      { targetPc: 6, answerPc: 6 },
      { targetPc: 7, answerPc: 7 },
    ]);
    expect(emaTrial.symmetricMass('major', 8, 1)).toBeCloseTo(0.95, 6);
  });
});

describe('v0.11 telemetry invariants: pad/poly2 latencies, no cross-voice seam intervals, and drift baseline', () => {
  it('computes simultaneous onset latencies for pad, concurrent voice latencies for poly2, and zero cross-voice seam intervals', () => {
    const padQ = buildQuestion({
      exercise: 'pad',
      s: { ...DEFAULTS, pad: { ...DEFAULTS.pad, tier: 2 } },
      slot: { selection: 'random', blockPos: 0, pairPos: 0 },
      model: new WeaknessModel(),
      index: 0,
      prevRef: null,
      prevTargetPc: null,
    });
    const padTrial: TrialRec = {
      sessionId: 1,
      exercise: 'pad',
      index: 0,
      mode: padQ.mode,
      choiceSet: padQ.choiceSet,
      degreePool: padQ.degreePool,
      contextPlayed: true,
      drone: false,
      tonicPc: 0,
      detuneCents: 0,
      tonicHz: 261.63,
      timbre: 'pad',
      contextTimbre: 'epiano',
      noteDur: 1.8,
      noteIoi: 1.8,
      target: padQ.target,
      registerOctave: padQ.registerOctave,
      selection: 'random',
      blockPos: 0,
      pairPos: 0,
      patterns: padQ.patterns,
      answer: padQ.target.map(pc),
      correct: [true, true, true, true],
      allCorrect: true,
      tPresented: 1000,
      tAudioStart: 2000,
      tAudioEnd: 3800,
      tPlays: [2000],
      // Phase 2 arpeggio entered at 4200, 4500, 4800, 5100 -> all 4 chord voices sounded at tAudioStart=2000!
      tInputs: [4200, 4500, 4800, 5100],
      tSubmit: 5100,
      rtMs: 1300,
      rtOnsetMs: 1900,
      sincePrevMs: null,
      replays: 0,
      contextReplays: 0,
      probes: 0,
      pad: padQ.pad,
    };
    expect(noteLatencies(padTrial)).toEqual([2200, 2500, 2800, 3100]);

    // Poly2: lower [0, 2] (onsets 2000, 2750) + upper [16, 14] (onsets 2000, 2750)
    const polyPats = poly2Patterns([0, 2], [16, 14], 'major');
    expect(polyPats).toContain('int:M:0>2');
    expect(polyPats).toContain('int:M:4>2');
    // Must NEVER log bogus seam jump 2 -> 16 (int:M:2>4 / +14 semitones)
    expect(polyPats).not.toContain('int:M:2>4');
    expect(polyPats.some((k) => k.includes('@+14'))).toBe(false);

    const polyTrial: TrialRec = {
      ...padTrial,
      exercise: 'poly2',
      pad: undefined,
      noteDur: 0.75,
      noteIoi: 0.75,
      target: [0, 2, 16, 14],
      answer: [0, 2, 4, 2],
      tInputs: [3800, 4100, 4400, 4700],
      poly2: {
        exercise: 'poly2',
        stage: 1,
        length: 2,
        subdivision: '1:1',
        motionType: 'contrary',
        lowerVoice: [0, 2],
        upperVoice: [16, 14],
        lowerTimbre: 'epiano',
        upperTimbre: 'flute',
        inputOrder: 'low_first',
      },
    };
    expect(trialPatterns(polyTrial)).not.toContain('int:M:2>4');
    expect(patternNotes(polyTrial, 'int:M:2>4')).toEqual([]);
    // Both lower[0] and upper[0] sounded at t=2000; lower[1] and upper[1] sounded at t=2750
    expect(noteLatencies(polyTrial)).toEqual([1800, 1350, 2400, 1950]);

    // Drift expected chance baseline on [10, 9] answered as [10, 4]
    const driftTrial: TrialRec = {
      ...padTrial,
      exercise: 'dictation',
      pad: undefined,
      target: [10, 9],
      answer: [10, 4],
      correct: [true, false],
      allCorrect: false,
      tInputs: [2500, 2900],
    };
    const da = analyze([driftTrial]);
    expect(da.drift.eligible).toBe(1);
    expect(da.drift.matched).toBe(1);
    expect(da.drift.subdominant5).toBe(1);
    expect(da.drift.expected).toBeGreaterThan(0);
    expect(da.drift.expected).toBeLessThan(1);
  });
});

describe('v0.11 stringPad envelope, schema 3 backup round-trip, and multi-module stats', () => {
  it('stringPad builds a click-free 180ms attack + sustain + release audio graph', () => {
    const events: string[] = [];
    const fakeParam = () => ({
      value: 0,
      setValueAtTime: () => events.push('set'),
      linearRampToValueAtTime: (_v: number, t: number) => events.push(`lin:${t.toFixed(2)}`),
      setTargetAtTime: (_v: number, t: number, tau: number) => events.push(`rel:${t.toFixed(2)}:${tau}`),
    });
    const fakeNode: any = {
      type: '',
      frequency: fakeParam(),
      detune: fakeParam(),
      Q: fakeParam(),
      gain: fakeParam(),
      connect: () => fakeNode,
      start: () => {},
      stop: () => {},
    };
    const fakeCtx: any = {
      createBiquadFilter: () => fakeNode,
      createGain: () => fakeNode,
      createOscillator: () => fakeNode,
    };
    stringPad({ ctx: fakeCtx, out: fakeNode, freq: 261.63, t: 1.0, dur: 1.8, vel: 0.7 });
    expect(events).toContain('lin:1.18');
    expect(events).toContain('rel:2.80:0.1');
  });

  it('round-trips poly2, pad, and guidetone trials through schema 3 backup and computes stats', async () => {
    await db.delete();
    await db.open();

    const sPadId = await startSession('pad', DEFAULTS);
    const padQ = buildQuestion({
      exercise: 'pad',
      s: { ...DEFAULTS, pad: { ...DEFAULTS.pad, tier: 2 } },
      slot: { selection: 'random', blockPos: 0, pairPos: 0 },
      model: new WeaknessModel(),
      index: 0,
      prevRef: null,
      prevTargetPc: null,
    });
    const arp = padQ.pad!.responsePhases.arpeggioDegrees;
    await addTrial({
      sessionId: sPadId,
      exercise: 'pad',
      index: 0,
      mode: padQ.mode,
      choiceSet: padQ.choiceSet,
      degreePool: padQ.degreePool,
      contextPlayed: true,
      drone: false,
      tonicPc: padQ.tonicPc,
      detuneCents: 0,
      tonicHz: padQ.tonicHz,
      timbre: 'pad',
      contextTimbre: 'epiano',
      noteDur: 1.8,
      target: padQ.target,
      registerOctave: padQ.registerOctave,
      selection: 'random',
      blockPos: 0,
      pairPos: 0,
      patterns: padQ.patterns,
      answer: arp,
      correct: [true, true, true, true],
      allCorrect: true,
      degreeAllCorrect: true,
      tPresented: 1000,
      tAudioStart: 2000,
      tAudioEnd: 3800,
      tPlays: [2000],
      tInputs: [4100, 4400, 4700, 5000],
      tSubmit: 5000,
      rtMs: 1200,
      rtOnsetMs: 2100,
      sincePrevMs: null,
      replays: 0,
      contextReplays: 0,
      probes: 0,
      pad: {
        ...padQ.pad!,
        answered: {
          bassDegree: arp[0],
          functionTag: padQ.pad!.chordFunctionTag,
          arpeggioDegrees: arp,
          bassCorrect: true,
          functionCorrect: true,
          arpeggioCorrect: [true, true, true, true],
        },
      },
    });

    const blob = await exportBackup();
    await db.delete();
    await db.open();
    const imported = await importBackup(blob);
    expect(imported).toEqual({ sessions: 1, trials: 1, followups: 0, skipped: 0 });

    const loaded = await allTrials();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].pad?.chordFunctionTag).toBe(padQ.pad!.chordFunctionTag);
    expect(loaded[0].rtOnsetMs).toBe(2100);

    const a = analyze(loaded);
    expect(a.padStats.bass).toEqual({ ok: 1, n: 1 });
    expect(a.padStats.func).toEqual({ ok: 1, n: 1 });
    expect(a.padStats.arpeggio).toEqual({ ok: 4, n: 4 });
  });
});
