// Append-only training log in IndexedDB. Records are never edited or deleted;
// old trials can be packed into gzip archives inside the same database.
import Dexie, { type Table } from 'dexie';
import type { Mode } from '../music/theory';
import type { TimbreId } from '../audio/timbres';
import type { ContextKind } from '../music/context';

export const APP_VERSION = '0.11.0';
export const BACKUP_SCHEMA = 3;

export type ExerciseKind = 'single' | 'dictation' | 'poly2' | 'pad' | 'guidetone';
export type Exercise = ExerciseKind;
export type Selection = 'random' | 'biased';
export type ReportMode = 'full' | 'last' | 'single_index' | 'reverse';

export interface DictationGrammarSettings {
  enabled: boolean; // false = free generator (with clearKeyShare), true = 3-stage operator grammar
  stage: 1 | 2 | 3; // 1: Diatonic Sandwich, 2: Line Cliche, 3: Unanchored
  maxChromaticNotes: 1 | 2; // Stage 1 clamps to 1
  maxKeyRank: number; // Stage 1: 1, Stage 2: 2, Stage 3: 4 (1-based Bayesian rank)
  minLogLikelihoodMargin: number; // minimum posterior log-likelihood margin against rival keys
  adaptiveIoi: boolean; // opt-in 3-Up 1-Down Levitt staircase for noteIoi
  adaptiveIoiMs: number; // current staircase IOI in ms (initial 800, floor 360)
  echoicLockMs: number; // keypad lock after tAudioEnd (0 = off by default; 400 / 700 opt-in)
  partialReportProb: number; // Sperling post-cue share when answer === 'sperling' (default 0.2)
  contextBlockSize: number; // N trials per key block when contextDecayBlock is active (default 6)
  contextDecayBlock: boolean; // Trial 0 plays cadence, Trial 1..N-1 play with no context & no drone
}

export interface Poly2TrialPayload {
  exercise: 'poly2';
  stage?: 1 | 2;
  length: 2 | 3;
  subdivision?: '1:1' | '2:1';
  motionType: 'contrary' | 'oblique' | 'parallel_3_6';
  upperVoice: number[]; // semitone offsets from tonic, e.g. [16, 14, 12]
  lowerVoice: number[]; // semitone offsets from tonic, e.g. [0, -1, 0]
  upperBeats?: number[]; // explicit beat onsets for upperVoice (0-based, in beats)
  lowerBeats?: number[]; // explicit beat onsets for lowerVoice (0-based, in beats)
  upperTimbre: string; // Stage 1 "flute" -> Stage 2 "epiano"
  lowerTimbre: string; // "epiano"
  inputOrder: 'low_first'; // enforce lower voice retrieval before upper voice
  lowerCorrect?: boolean[];
  upperCorrect?: boolean[];
}

export interface PadTrialPayload {
  exercise: 'pad';
  tier?: 1 | 2; // 1: Bass + Function chunk only, 2: + 4-note extractive arpeggio
  voicingSemis: [number, number, number, number]; // strictly ascending [bass, inner1, inner2, top]
  chordFunctionTag: string; // e.g., "IVM7", "V7/vi", "iv6", "bVII7"
  envelope: 'string_pad'; // attack: 180ms, sustain: 1800ms, release: 400ms
  responsePhases: {
    bassDegree: number; // Phase 1: target lowest voice pitch class (0..11)
    functionTag: string; // Phase 1: target harmonic function chunk tag
    arpeggioDegrees: number[]; // Phase 2: target bottom->top 4 chord degrees
  };
  answered?: {
    bassDegree: number;
    functionTag: string;
    arpeggioDegrees: number[];
    bassCorrect: boolean;
    functionCorrect: boolean;
    arpeggioCorrect: boolean[];
    tPhase1Submit?: number;
  };
}

export interface GuideToneTrialPayload {
  exercise: 'guidetone';
  progressionTag: string; // e.g. "I → III7 → vi7 → I7"
  chordLabels: string[]; // per-chord Roman numeral tags
  chords: [number, number, number, number][]; // 4-voice string-pad voicings
  guideVoiceIndex: 1 | 2; // inner voice (tenor = 1 or alto = 2) carrying the thread
  guideSemis: number[]; // actual semitones of the inner guide-tone line
  guideDegrees: number[]; // pitch classes (0..11) of the inner guide-tone line
  envelope: 'string_pad';
}

export interface SessionRec {
  id?: number;
  startedAt: number;
  endedAt?: number;
  exercise: Exercise;
  settings: unknown; // full snapshot of the settings used
  appVersion: string;
  userAgent: string;
  audio?: unknown; // audio path at session start (latencies, context state), since v0.5
}

export interface TrialRec {
  id?: number;
  sessionId: number;
  exercise: Exercise;
  index: number; // within session
  // ---- question setup (degrees of freedom) ----
  mode: Mode;
  choiceSet: number[]; // answer buttons offered (pitch classes)
  degreePool: number[]; // pitch classes the question could use
  contextPlayed: boolean;
  contextKind?: ContextKind;
  contextLabel?: string;
  contextTopNote?: number;
  drone: boolean; // a tonic drone sounded under the target
  droneLevel?: number; // dictation session drone: its level for this question (0..1)
  tonicPc: number; // 0 = C
  detuneCents: number; // real-valued offset of the whole reference
  tonicHz: number;
  timbre: TimbreId;
  contextTimbre: TimbreId;
  noteDur: number; // seconds per note
  // ---- question ----
  target: number[]; // semitones from the tonic, with octave
  targetHz?: number[]; // exact frequency of each target note (since v0.2; derivable from tonicHz + target)
  registerOctave: number; // octave of the (first) target relative to the tonic
  hinted?: number[]; // indices of target notes whose answer was shown as a hint (not scored)
  octaveMode?: boolean; // the octave was asked too (each move up or down with equal chance)
  answerSemis?: (number | null)[]; // octave mode: answers as semitones, first note's octave = 0..11 (null = not asked)
  octaveOk?: boolean[]; // octave mode: degree and octave both right
  unasked?: number[]; // indices of target notes the question did not ask for (answer -1, not scored)
  noteIoi?: number; // seconds from one note's onset to the next (noteDur when absent)
  noteGap?: 'none' | 'rest' | 'tonic' | 'pause'; // what sat between the melody notes
  // ---- selection (hidden from the user) ----
  selection: Selection;
  blockPos: number; // 0..3 inside the 4-question block
  pairPos: number; // 0 = first of its same-mode pair, 1 = second ("clean")
  biasPattern?: string;
  biasLevel?: 'easy' | 'mid' | 'hard'; // conditions chosen for a weak-spot question
  patterns: string[]; // pattern keys this trial exercises
  // ---- response ----
  answer: number[]; // pitch classes, one per target note
  correct: boolean[];
  allCorrect: boolean;
  degreeAllCorrect?: boolean; // every asked pitch-class degree right (independent of octave)
  octaveAllCorrect?: boolean; // octave mode: every asked degree and octave right
  // ---- timing (epoch ms, Date.now()) ----
  tPresented: number;
  tAudioStart: number; // first presentation of the target
  tAudioEnd: number;
  tPlays?: number[]; // target onset of every playback, the first one included
  tInputs: number[];
  tSubmit: number;
  rtMs: number; // submit - end of the question audio (negative if answered while it played)
  rtOnsetMs?: number; // first input - first target audio start (tInputs[0] - tAudioStart)
  sincePrevMs: number | null; // since the previous trial's submit in this session
  replays: number;
  contextReplays: number;
  probes: number; // buttons auditioned after answering
  aided?: number; // times the hint button was used before answering (then it is not a clean hit)
  autoCompared?: boolean; // the app played "your answer, then the right one" after a miss
  melodyKeyRank?: number;
  bayesianKeyRank?: number; // 1..24 normalized K-K/Temperley log-likelihood rank (1 = best)
  logLikelihoodMargin?: number; // posterior log-likelihood margin (nats) over best rival key
  melodyAttempts?: number;
  // ---- v0.11 experimental & curriculum telemetry (schema 3) ----
  contextBlockPos?: number; // 0 = context played at block start, 1..N-1 = unanchored trials in same key
  grammarStage?: 0 | 1 | 2 | 3; // 0 = free generator, 1..3 = chromatic operator grammar stage
  clearKeyTarget?: boolean; // free generator: whether this trial enforced melodyKeyRank <= 3
  reportMode?: ReportMode; // Sperling partial report cue ('full' | 'last' | 'single_index' | 'reverse')
  askedOrder?: number[]; // target indices in the exact order asked of the user
  echoicLockMs?: number; // keypad lock duration applied after tAudioEnd (0 when off)
  adaptiveIoi?: boolean; // whether 3-Up 1-Down IOI staircase set noteIoi
  pairOrthogonal?: boolean; // whether contrast pair scrambled octave & timbre
  poly2?: Poly2TrialPayload;
  pad?: PadTrialPayload;
  guidetone?: GuideToneTrialPayload;
  glitch?: boolean; // the user reported distorted or crackling sound while this question played
  glitchInfo?: unknown; // audio path and what was playing when reported
}

/** Listening after the answer, written when the user leaves the question. */
export interface FollowupRec {
  id?: number;
  trialId: number;
  sessionId: number;
  probes: number; // buttons auditioned after answering
  aided?: number; // times the hint button was used before answering (then it is not a clean hit)
  autoCompared?: boolean; // the app played "your answer, then the right one" after a miss
  postReplays: number;
  postContextReplays: number;
  tLeave: number;
  // the user withdrew this trial ("방금 기록 지우기"): kept in the log and backups,
  // left out of every analysis
  voided?: boolean;
  glitch?: boolean; // sound problem reported after answering (resolution, replays, auditions)
  glitchInfo?: unknown;
}

export interface ArchiveRec {
  id?: number;
  fromTrialId: number;
  toTrialId: number;
  count: number;
  createdAt: number;
  data: Blob; // gzip(JSONL of TrialRec)
}

class StellarDB extends Dexie {
  sessions!: Table<SessionRec, number>;
  trials!: Table<TrialRec, number>;
  archives!: Table<ArchiveRec, number>;
  followups!: Table<FollowupRec, number>;
  constructor() {
    super('stellar-ear');
    this.version(1).stores({
      sessions: '++id, startedAt, exercise',
      trials: '++id, sessionId, exercise, tSubmit',
      archives: '++id, fromTrialId',
    });
    this.version(2).stores({
      followups: '++id, trialId',
    });
  }
}

export const db = new StellarDB();

export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export async function startSession(exercise: Exercise, settings: unknown): Promise<number> {
  return db.sessions.add({
    startedAt: Date.now(),
    exercise,
    settings: JSON.parse(JSON.stringify(settings)),
    appVersion: APP_VERSION,
    userAgent: navigator.userAgent,
  });
}

export async function endSession(id: number) {
  await db.sessions.update(id, { endedAt: Date.now() });
}

/** Resolves to the new trial's id. */
export const addTrial = (t: TrialRec) => db.trials.add(t);

/** Resolves to the new follow-up's id. */
export const addFollowup = (f: FollowupRec) => db.followups.add(f);

/** Withdraw a trial without erasing it: an append-only marker that analyses honour. */
export const voidTrial = (trialId: number, sessionId: number) =>
  addFollowup({ trialId, sessionId, probes: 0, postReplays: 0, postContextReplays: 0, tLeave: Date.now(), voided: true });

// Archive and import both read, work outside IndexedDB (gzip), then write.
// Running them one at a time keeps two overlapping calls (a double tap, the
// startup archive racing a tap) from acting on the same stale read.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

// ---------- compression ----------

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

async function gunzip(blob: Blob): Promise<string> {
  const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** Pack all but the most recent `keep` trials into one gzip archive. Nothing is lost. */
export function archiveOldTrials(keep = 5000): Promise<number> {
  return serial(async () => {
    const old = await db.transaction('r', db.trials, async (): Promise<TrialRec[]> => {
      const count = await db.trials.count();
      return count <= keep ? [] : db.trials.orderBy('id').limit(count - keep).toArray();
    });
    if (!old.length) return 0;
    const ids = old.map((t) => t.id!);
    const data = await gzip(old.map((t) => JSON.stringify(t)).join('\n'));
    return db.transaction('rw', db.trials, db.archives, async () => {
      // another tab may have archived some of these rows since we read them
      if ((await db.trials.bulkGet(ids)).some((t) => !t)) return 0;
      await db.archives.add({
        fromTrialId: ids[0],
        toTrialId: ids[ids.length - 1],
        count: old.length,
        createdAt: Date.now(),
        data,
      });
      await db.trials.bulkDelete(ids);
      return old.length;
    });
  });
}

interface Snapshot {
  sessions: SessionRec[];
  trials: TrialRec[]; // archived and live, oldest first
  followups: FollowupRec[];
}

/** One consistent read of every store. Archives are unpacked after the read
 *  transaction ends, since a Dexie transaction must not await non-Dexie work;
 *  an archive committing meanwhile then cannot hide rows from us. */
async function snapshot(): Promise<Snapshot> {
  const { arcs, live, sessions, followups } = await db.transaction(
    'r',
    [db.archives, db.trials, db.sessions, db.followups],
    async () => ({
      arcs: await db.archives.orderBy('fromTrialId').toArray(),
      live: await db.trials.toArray(),
      sessions: await db.sessions.toArray(),
      followups: await db.followups.toArray(),
    }),
  );
  // the same id twice only comes from an old double archive; count it once
  const trials: TrialRec[] = [];
  const seen = new Set<number>();
  const keep = (t: TrialRec) => {
    if (seen.has(t.id!)) return;
    seen.add(t.id!);
    trials.push(t);
  };
  for (const a of arcs) {
    const text = await gunzip(a.data);
    for (const line of text.split('\n')) if (line) keep(JSON.parse(line));
  }
  live.forEach(keep);
  return { sessions, trials: chronological(trials, sessions), followups };
}

/** Oldest first: by session start, then position in the session. Ids are not
 *  time order once a backup from another device has been merged in. */
function chronological(trials: TrialRec[], sessions: SessionRec[]): TrialRec[] {
  const start = new Map(sessions.map((s) => [s.id!, s.startedAt]));
  const at = (t: TrialRec) => start.get(t.sessionId) ?? t.tPresented;
  return trials.sort(
    (a, b) => at(a) - at(b) || a.sessionId - b.sessionId || a.index - b.index || a.tPresented - b.tPresented || a.id! - b.id!,
  );
}

/** Every trial ever recorded, archived ones included, oldest first. */
/** Every trial the user has not withdrawn, archived ones included, oldest first. */
export async function allTrials(opts: { includeVoided?: boolean } = {}): Promise<TrialRec[]> {
  const { trials, followups } = await snapshot();
  if (opts.includeVoided) return trials;
  const voided = new Set(followups.filter((f) => f.voided).map((f) => f.trialId));
  return trials.filter((t) => !voided.has(t.id!));
}

export async function allFollowups(): Promise<FollowupRec[]> {
  return db.followups.toArray();
}

/** Full backup as gzip JSONL: one line per session, trial and follow-up. */
export async function exportBackup(): Promise<Blob> {
  return gzip(await exportBackupText());
}

/** The same backup as plain JSONL text (import accepts both). */
export async function exportBackupText(): Promise<string> {
  const { sessions, trials, followups } = await snapshot();
  const lines = [
    JSON.stringify({ type: 'meta', app: 'stellar-ear', version: APP_VERSION, schema: BACKUP_SCHEMA, exportedAt: Date.now() }),
    ...sessions.map((s) => JSON.stringify({ type: 'session', ...s })),
    ...trials.map((t) => JSON.stringify({ type: 'trial', ...t })),
    ...followups.map((f) => JSON.stringify({ type: 'followup', ...f })),
  ];
  return lines.join('\n');
}

// Every device numbers its records from 1, so ids say nothing about identity
// across backups. A session is identified by its start time and device, a
// trial by its session and position in it, a follow-up by its trial and time.
const sessionKey = (s: SessionRec) => `${s.startedAt}|${s.userAgent}|${s.exercise}`;
const trialKey = (sKey: string, t: TrialRec) => `${sKey}#${t.index}#${t.tPresented}`;
const followupKey = (tKey: string, f: FollowupRec) => `${tKey}@${f.tLeave}`;
// Session-independent fingerprint. The id-based import of v0.1 attached some trials to
// the wrong session, so their trial key differs from the original's; this still matches.
const contentKey = (t: TrialRec) => `${t.exercise}|${t.tPresented}|${t.tSubmit}`;

function withoutId<T extends { id?: number }>(rec: T): T {
  const copy = { ...rec };
  delete copy.id;
  return copy;
}

export interface ImportResult {
  sessions: number;
  trials: number;
  followups: number;
  skipped: number; // trials or follow-ups whose session or trial is missing from the file
}

/** Merge a backup in. Records already here (from any device) are skipped; new
 *  ones get fresh ids with their session and trial links rewritten, all in one
 *  transaction so a failure leaves nothing half-imported. */
export function importBackup(file: Blob): Promise<ImportResult> {
  return serial(async () => {
    // gzip (.jsonl.gz) or the plain-text backup saved from the claude.ai link
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const text = head[0] === 0x1f && head[1] === 0x8b ? await gunzip(file) : await file.text();
    const fileS: SessionRec[] = [];
    const fileT: TrialRec[] = [];
    const fileF: FollowupRec[] = [];
    let isBackup = false;
    for (const line of text.split('\n')) {
      if (!line) continue;
      const { type, ...rec } = JSON.parse(line);
      if (type === 'meta') isBackup = rec.app === 'stellar-ear';
      else if (type === 'session') fileS.push(rec);
      else if (type === 'trial') fileT.push(rec);
      else if (type === 'followup') fileF.push(rec);
    }
    if (!isBackup) throw new Error('not a Stellar Ear backup');

    // what is already here, keyed by content
    const local = await snapshot();
    const sessionIds = new Map<string, number>(); // session key -> local id
    const openSessions = new Set<number>(); // local sessions with no end time
    for (const s of local.sessions) {
      const k = sessionKey(s);
      if (!sessionIds.has(k)) sessionIds.set(k, s.id!);
      if (s.endedAt === undefined) openSessions.add(s.id!);
    }
    const localSKey = new Map(local.sessions.map((s) => [s.id!, sessionKey(s)]));
    const trialIds = new Map<string, number>(); // trial key -> local id
    const localTKey = new Map<number, string>();
    const localByContent = new Map<string, { key: string; sKey: string }>();
    for (const t of local.trials) {
      const sKey = localSKey.get(t.sessionId) ?? `?${t.sessionId}`;
      const k = trialKey(sKey, t);
      trialIds.set(k, t.id!);
      localTKey.set(t.id!, k);
      localByContent.set(contentKey(t), { key: k, sKey });
    }
    const haveF = new Set(local.followups.map((f) => followupKey(localTKey.get(f.trialId) ?? `?${f.trialId}`, f)));

    // what the file adds
    const fileSKey = new Map(fileS.map((s) => [s.id!, sessionKey(s)]));
    const newS = new Map<string, SessionRec>();
    const ended: [number, number][] = []; // local sessions the file knows the end of
    for (const s of fileS) {
      const k = sessionKey(s);
      const id = sessionIds.get(k);
      if (id === undefined) {
        if (!newS.has(k)) newS.set(k, withoutId(s));
      } else if (s.endedAt !== undefined && openSessions.has(id)) {
        ended.push([id, s.endedAt]);
        openSessions.delete(id);
      }
    }
    let skipped = 0;
    const fileTrial = new Map<number, { key: string; sKey: string }>(); // file id -> keys
    const newT: { key: string; sKey: string; rec: TrialRec }[] = [];
    const queued = new Set<string>();
    const queuedContent = new Set<string>();
    for (const t of fileT) {
      const sKey = fileSKey.get(t.sessionId);
      if (sKey === undefined) {
        skipped++;
        continue;
      }
      const key = trialKey(sKey, t);
      const same = trialIds.has(key) ? undefined : localByContent.get(contentKey(t));
      if (same) {
        // already here under another session key: link the file's follow-ups to that copy
        fileTrial.set(t.id!, same);
        continue;
      }
      fileTrial.set(t.id!, { key, sKey });
      if (trialIds.has(key) || queued.has(key) || queuedContent.has(contentKey(t))) continue; // also drops duplicates inside the file
      queued.add(key);
      queuedContent.add(contentKey(t));
      newT.push({ key, sKey, rec: withoutId(t) });
    }
    newT.sort((a, b) => a.rec.tSubmit - b.rec.tSubmit);
    const newF: { tKey: string; sKey: string; rec: FollowupRec }[] = [];
    for (const f of fileF) {
      const trial = fileTrial.get(f.trialId);
      if (!trial) {
        skipped++;
        continue;
      }
      const key = followupKey(trial.key, f);
      if (haveF.has(key)) continue;
      haveF.add(key);
      newF.push({ tKey: trial.key, sKey: trial.sKey, rec: withoutId(f) });
    }

    await db.transaction('rw', db.sessions, db.trials, db.followups, async () => {
      const sIds = await db.sessions.bulkAdd([...newS.values()], { allKeys: true });
      [...newS.keys()].forEach((k, i) => sessionIds.set(k, sIds[i]));
      for (const [id, endedAt] of ended) await db.sessions.update(id, { endedAt });
      const tIds = await db.trials.bulkAdd(
        newT.map(({ sKey, rec }) => ({ ...rec, sessionId: sessionIds.get(sKey)! })),
        { allKeys: true },
      );
      newT.forEach(({ key }, i) => trialIds.set(key, tIds[i]));
      await db.followups.bulkAdd(
        newF.map(({ tKey, sKey, rec }) => ({ ...rec, trialId: trialIds.get(tKey)!, sessionId: sessionIds.get(sKey)! })),
      );
    });
    return { sessions: newS.size, trials: newT.length, followups: newF.length, skipped };
  });
}

export async function storageInfo() {
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const counts = await db.transaction('r', [db.trials, db.archives, db.sessions, db.followups], async () => {
    let archivedTrials = 0;
    await db.archives.each((a) => void (archivedTrials += a.count));
    return {
      trials: await db.trials.count(),
      archives: await db.archives.count(),
      archivedTrials,
      sessions: await db.sessions.count(),
      followups: await db.followups.count(),
    };
  });
  return {
    ...counts,
    usage: est?.usage,
    persisted: (await navigator.storage?.persisted?.().catch(() => false)) ?? false,
  };
}
