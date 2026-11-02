// Builds one question: continuous reference pitch, random register/timbre/context,
// and the target chosen randomly or toward a weak pattern.
import { type Mode, pc, pick, presetDegrees, uniform, midiToHz, rand } from '../music/theory';
import { makeContext, type ContextPhrase } from '../music/context';
import { generateMelody, generateMelodyBiased } from '../music/melody';
import { type Slot, type WeaknessModel, singlePatterns, dictationPatterns } from '../adaptive/model';
import type { TimbreId } from '../audio/timbres';
import type { Exercise } from '../data/db';
import type { Settings } from '../settings';

export interface Reference {
  mode: Mode;
  tonicPc: number;
  detuneCents: number;
  tonicHz: number;
}

export interface Question extends Reference {
  exercise: Exercise;
  slot: Slot;
  context: ContextPhrase | null;
  contextTimbre: TimbreId;
  timbre: TimbreId;
  drone: boolean;
  droneLevel?: number; // dictation: level of the sustained tonic for this question
  target: number[];
  registerOctave: number;
  noteDur: number;
  choiceSet: number[];
  degreePool: number[];
  biasPattern?: string;
  patterns: string[];
  melodyKeyRank?: number;
  melodyAttempts?: number;
}

export function newReference(modes: Mode[], detune: boolean): Reference {
  const tonicPc = rand(12);
  const detuneCents = detune ? uniform(-50, 50) : 0;
  // tonic lives between about B2 and C4; the target register is randomized separately
  const tonicHz = midiToHz(48 + tonicPc + detuneCents / 100);
  return { mode: pick(modes.length ? modes : (['major'] as Mode[])), tonicPc, detuneCents, tonicHz };
}

/** Share of questions with a drone in "섞기" mode: half gives the best with/without comparison. */
export const DRONE_MIX_SHARE = 0.5;

/** Questions over which a fading drone goes from its set level to silence. */
export const DRONE_FADE_QUESTIONS = 30;

export function droneLevelAt(level: number, fade: boolean, index: number): number {
  if (!fade) return level;
  return level * Math.max(0, 1 - index / DRONE_FADE_QUESTIONS);
}

export interface BuildArgs {
  exercise: Exercise;
  s: Settings;
  slot: Slot;
  model: WeaknessModel;
  index: number; // question index in the session
  prevRef: Reference | null;
  prevTargetPc: number | null;
}

export function buildQuestion(a: BuildArgs): Question {
  const { s, slot, model } = a;
  const ex = a.exercise === 'single' ? s.single : s.dictation;
  const withContext = !a.prevRef || a.index % Math.max(1, s.contextEvery) === 0;
  const ref = withContext ? newReference(ex.modes, s.detune) : a.prevRef!;
  // Drone: always, or drawn per question (independent of the random/biased slot, so the
  // with/without comparison stays fair). The drone is do, so do isn't asked over it.
  const wantDrone = ex.drone || (ex.droneMix && Math.random() < DRONE_MIX_SHARE);
  const droneLevel =
    a.exercise === 'dictation' && wantDrone ? droneLevelAt(s.dictation.droneLevel, s.dictation.droneFade, a.index) : 0;
  const droneOn = a.exercise === 'single' ? wantDrone : droneLevel > 0;
  const degrees = presetDegrees(ex.preset, ref.mode, ex.custom);
  const withoutDo = degrees.filter((p) => p !== 0);
  const pool = droneOn && withoutDo.length ? withoutDo : degrees;
  const timbres: TimbreId[] = s.timbres.length ? s.timbres : ['glass'];
  let timbre = pick(timbres);
  const contextTimbre = pick(timbres);
  const context = withContext ? makeContext(ref.mode, s.contextKinds) : null;

  if (a.exercise === 'single') {
    const octaves = s.single.octaves.length ? s.single.octaves : [0];
    let targetPc = pick(pool);
    let oct = pick(octaves);
    let biasPattern: string | undefined;
    if (slot.selection === 'biased') {
      // Degree first, then the register and timbre it is weakest in. Picking the single
      // weakest pattern of any kind let one early miss (which marks a degree's register,
      // timbre and transition patterns all at once) pin the biased half on that degree
      // until every one of those patterns had been cleared separately.
      // Never the degree just asked, so the biased pair can't be the same note twice.
      const fresh = pool.filter((p) => p !== a.prevTargetPc);
      const degs = fresh.length ? fresh : pool;
      biasPattern = model.pick(degs.map((p) => `deg:${p}`));
      targetPc = +biasPattern.split(':')[1];
      oct = +model.pick(octaves.map((o) => `reg:${targetPc}@${o}`)).split('@')[1];
      timbre = model.pick(timbres.map((t) => `tim:${targetPc}@${t}`)).split('@')[1] as TimbreId;
    }
    const target = [targetPc + 12 * oct];
    const q: Question = {
      ...ref,
      exercise: 'single',
      slot,
      context,
      contextTimbre,
      timbre,
      drone: droneOn,
      target,
      registerOctave: oct,
      noteDur: uniform(0.9, 1.3),
      choiceSet: pool,
      degreePool: pool,
      biasPattern,
      patterns: [],
    };
    q.patterns = singlePatterns(q, a.prevTargetPc);
    return q;
  }

  const length = s.dictation.length;
  const opts = { mode: ref.mode, length, pool, maxLeap: s.dictation.maxLeap };
  let melody;
  let biasPattern: string | undefined;
  if (slot.selection === 'biased') {
    // one Thompson draw per pattern, then the candidate melody that covers the weakest ones
    const draws = new Map<string, number>();
    const draw = (k: string) => {
      if (!draws.has(k)) draws.set(k, model.evidence(k) > 0.5 ? model.sample(k) : 0.2);
      return draws.get(k)!;
    };
    melody = generateMelodyBiased(opts, (semis) => {
      const ks = dictationPatterns(semis);
      const v = ks.map(draw);
      return Math.max(...v) + v.reduce((x, y) => x + y, 0) / v.length;
    });
    const ks = dictationPatterns(melody.semis);
    biasPattern = ks.reduce((b, k) => (draw(k) > draw(b) ? k : b), ks[0]);
  } else {
    melody = generateMelody(opts);
  }
  return {
    ...ref,
    exercise: 'dictation',
    slot,
    context,
    contextTimbre,
    timbre,
    drone: droneOn,
    droneLevel,
    target: melody.semis,
    registerOctave: Math.floor(melody.semis[0] / 12),
    noteDur: uniform(0.45, 0.7),
    choiceSet: pool,
    degreePool: pool,
    biasPattern,
    patterns: dictationPatterns(melody.semis),
    melodyKeyRank: melody.keyRank,
    melodyAttempts: melody.attempts,
  };
}

export const firstPc = (q: Question) => pc(q.target[0]);

/** Target timing across the playbacks of one question (epoch ms). */
export interface Presentation {
  tPlays: number[]; // target onset of every playback whose target was reached
  tAudioStart: number; // first presentation: latencies are measured from here
  tAudioEnd: number;
}

export const noPresentation = (): Presentation => ({ tPlays: [], tAudioStart: 0, tAudioEnd: 0 });

/**
 * Log a new playback whose target sounds from `start` to `end`, scheduled at `now`.
 * A previous playback cut off before its target began never presented it, so its onset
 * is dropped. Only the first presentation sets tAudioStart/tAudioEnd; replays are only logged.
 */
export function notePlayback(p: Presentation, now: number, start: number, end: number): Presentation {
  const tPlays = p.tPlays.filter((t) => t <= now);
  const first = tPlays.length === 0;
  tPlays.push(start);
  return first ? { tPlays, tAudioStart: start, tAudioEnd: end } : { ...p, tPlays };
}
