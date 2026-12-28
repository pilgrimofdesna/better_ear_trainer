// Append-only training log in IndexedDB. Records are never edited or deleted;
// old trials can be packed into gzip archives inside the same database.
import Dexie, { type Table } from 'dexie';
import type { Mode } from '../music/theory';
import type { TimbreId } from '../audio/timbres';
import type { ContextKind } from '../music/context';
import type { ChordAnswer, ChordPlay, ChordReply, Quality } from '../music/chords';
import type { Texture } from '../music/unfold';

export const APP_VERSION = '0.17.0';

/** The degree exercises: a key context, then notes to place in that key. */
export type DegreeExercise = 'single' | 'dictation';
export type Exercise = DegreeExercise | 'chord' | 'progression';
export type Selection = 'random' | 'biased';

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

/** One answered question of a degree exercise. */
export interface TrialRec {
  id?: number;
  sessionId: number;
  exercise: DegreeExercise;
  index: number; // within session
  // ---- question setup (degrees of freedom) ----
  mode: Mode;
  choiceSet: number[]; // answer buttons offered (pitch classes): all twelve on the keyboard, and since v0.17 on the pad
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
  keyboard?: boolean; // answered on the piano keyboard (since v0.13, session/keyboard.ts); analyse apart from the degree pad
  keyRun?: number; // keyboard: questions asked in this key before this one (the key changes every 10)
  octaveMode?: boolean; // the octave was asked too (dictation: each move up or down with equal chance)
  // Octave mode: answers as semitones, first note's octave = 0..11 (null = not asked, or 모르겠음). Always there for
  // keyboard trials, where they are not aligned to the first answer: 0 is the do at or under the first
  // target note, so add 12 * floor(target[0] / 12) to get semitones from the tonic.
  answerSemis?: (number | null)[];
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
  answer: number[]; // pitch classes, one per target note; -1 = not asked, -2 = 모르겠음 (UNSURE, since v0.17, session/heard.ts)
  correct: boolean[];
  allCorrect: boolean;
  // ---- timing (epoch ms, Date.now()) ----
  tPresented: number;
  tAudioStart: number; // first presentation of the target
  tAudioEnd: number;
  tPlays?: number[]; // target onset of every playback, the first one included
  tInputs: number[];
  tSubmit: number;
  rtMs: number; // submit - end of the question audio (negative if answered while it played)
  sincePrevMs: number | null; // since the previous trial's submit in this session
  replays: number;
  contextReplays: number;
  probes: number; // buttons auditioned after answering
  aided?: number; // times the hint button was used before answering (then it is not a clean hit)
  autoCompared?: boolean; // the app played "your answer, then the right one" after a miss
  rescue?: boolean; // the held key's context was played again with this question after two misses in a row (since v0.14, session/rescue.ts)
  exam?: boolean; // asked in 시험 모드 (since v0.12): a random question, nothing shown or played after the answer; the unaided measurement, so analyse apart from practice
  melodyKeyRank?: number;
  melodyAttempts?: number;
  glitch?: boolean; // the user reported distorted or crackling sound while this question played (button removed in v0.13)
  glitchInfo?: unknown; // audio path and what was playing when reported
  // Not in the stored record: the last report in its followups (FollowupRec.felt), filled in when the log is read.
  felt?: number;
}

/**
 * One answered chord question (since v0.11). It lives in the same table as the degree
 * trials and is told apart by its exercise field; the fields every trial shares (session, index,
 * tPresented, tSubmit) are what backup, import and archiving rely on.
 */
export interface ChordTrialRec {
  id?: number;
  sessionId: number;
  exercise: 'chord';
  task: 'quality'; // which chord question this is
  index: number; // within session
  // ---- question setup (degrees of freedom) ----
  qualityPool: Quality[]; // qualities the question could use
  choices: ChordAnswer[]; // answer buttons offered
  splitSus: boolean; // sus2 and sus4 were separate answers
  rootPc: number; // 0 = C
  detuneCents: number; // real-valued offset of the whole chord
  refHz: number; // the root in register 0; notes are semitones above it
  registerOctave: number; // octave of the root above refHz
  timbre: TimbreId;
  play: ChordPlay; // struck together or rolled from the bottom
  rollStep?: number; // rolled: seconds between note onsets
  dur: number; // seconds the full chord sounds
  // ---- question ----
  quality: Quality;
  inversion: number; // 0 = root position
  notes: number[]; // sounding notes, lowest first, semitones above refHz
  notesHz: number[];
  // ---- selection (hidden from the user) ----
  selection: Selection;
  blockPos: number;
  pairPos: number;
  biasPattern?: string;
  biasLevel?: 'easy' | 'mid' | 'hard';
  patterns: string[];
  // ---- response ----
  answerKey: ChordAnswer; // the right button
  answer: ChordReply; // 'unsure' = 모르겠음 (since v0.17)
  correct: boolean;
  // ---- timing (epoch ms, Date.now()) ----
  tPresented: number;
  tAudioStart: number; // first note of the first presentation
  tAudioEnd: number;
  tPlays: number[]; // chord onset of every playback, the first one included
  tSubmit: number;
  rtMs: number; // submit - end of the chord (negative if answered while it sounded)
  sincePrevMs: number | null;
  replays: number;
  aided?: number; // times the rolled-chord hint was used before answering (then it is not a clean hit)
  autoCompared?: boolean; // the app played "your answer, then the right one" after a miss
  exam?: boolean; // asked in 시험 모드 (since v0.12): a random question, nothing shown or played after the answer; the unaided measurement, so analyse apart from practice
  glitch?: boolean;
  glitchInfo?: unknown;
}

/**
 * One answered 화음 진행 question (since v0.14): chords in a held key, each answered by its
 * function. Told apart by the exercise field, like the chord questions.
 */
export interface ProgressionTrialRec {
  id?: number;
  sessionId: number;
  exercise: 'progression';
  task: 'function'; // which question this is
  index: number; // within session
  // ---- question setup (degrees of freedom) ----
  mode: Mode;
  pool: number[]; // roots of the chords in play (semitones above do) = the answer buttons
  contextPlayed: boolean;
  contextKind?: ContextKind;
  contextLabel?: string;
  keyRun: number; // questions asked in this key before this one
  tonicPc: number; // 0 = C
  detuneCents: number;
  tonicHz: number;
  timbre: TimbreId; // one for the whole key
  contextTimbre: TimbreId; // the same, except that a pad's context is struck: a pad smears a scale
  step: number; // seconds from one chord to the next
  // ---- question ----
  roots: number[]; // the chords, by their root in semitones above do (music/progression.ts, FUNCTIONS)
  qualities: Quality[];
  voiced: number[][]; // sounding notes of each chord, bass first, semitones from the tonic
  // ---- selection (hidden from the user) ----
  selection: Selection;
  blockPos: number;
  pairPos: number;
  biasPattern?: string;
  biasLevel?: 'easy' | 'mid' | 'hard';
  patterns: string[];
  // ---- response ----
  answer: number[]; // roots, one per chord; -2 = 모르겠음 (UNSURE, since v0.17)
  correct: boolean[];
  allCorrect: boolean;
  // ---- timing (epoch ms, Date.now()) ----
  tPresented: number;
  tAudioStart: number; // first chord of the first presentation
  tAudioEnd: number;
  tPlays: number[]; // onset of every playback, the first one included
  tInputs: number[];
  tSubmit: number;
  rtMs: number; // submit - end of the chords (negative if answered while they sounded)
  sincePrevMs: number | null;
  replays: number;
  contextReplays: number;
  aided?: number; // times the bass-line hint was used before answering (then no chord is a clean hit)
  autoCompared?: boolean; // the app played the chords as answered, then as they were, after a miss
  autoUnfolded?: Texture; // the app played them unpacked after a right answer (music/unfold.ts)
  rescue?: boolean; // the key's context was played again with this question after two misses in a row (session/rescue.ts)
  exam?: boolean; // asked in 시험 모드: a random question, nothing shown or played after the answer
}

export type AnyTrial = TrialRec | ChordTrialRec | ProgressionTrialRec;
export const isChordTrial = (t: AnyTrial): t is ChordTrialRec => t.exercise === 'chord';
export const isProgressionTrial = (t: AnyTrial): t is ProgressionTrialRec => t.exercise === 'progression';
// named one by one: "anything but a chord" would have taken in every exercise added later
export const isDegreeTrial = (t: AnyTrial): t is TrialRec => t.exercise === 'single' || t.exercise === 'dictation';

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
  postSpreads?: number; // chord questions: times the chord was heard spread out after answering; progressions: times they were unpacked (풀어 듣기)
  postBass?: number; // progressions: times the bass line alone was heard after answering
  postResolves?: number; // chord questions: times the chord was heard letting go (풀림 듣기) after answering
  // Single notes, since v0.17: what the note was heard as, told after the answer (다르게 들렸어요, 확신이
  // 없었어요; session/heard.ts). A pitch class above do, UNSURE (-2), or null for a report taken back.
  // The last row of a trial that has it counts.
  felt?: number | null;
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
  data: Blob; // gzip(JSONL of trials)
}

class StellarDB extends Dexie {
  sessions!: Table<SessionRec, number>;
  trials!: Table<AnyTrial, number>;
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
export const addTrial = (t: AnyTrial) => db.trials.add(t);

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
    const old = await db.transaction('r', db.trials, async (): Promise<AnyTrial[]> => {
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
  trials: AnyTrial[]; // archived and live, oldest first, every exercise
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
  const trials: AnyTrial[] = [];
  const seen = new Set<number>();
  const keep = (t: AnyTrial) => {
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
function chronological(trials: AnyTrial[], sessions: SessionRec[]): AnyTrial[] {
  const start = new Map(sessions.map((s) => [s.id!, s.startedAt]));
  const at = (t: AnyTrial) => start.get(t.sessionId) ?? t.tPresented;
  return trials.sort(
    (a, b) => at(a) - at(b) || a.sessionId - b.sessionId || a.index - b.index || a.tPresented - b.tPresented || a.id! - b.id!,
  );
}

/** Every trial of every exercise, archived ones included, oldest first, each with what was reported about it afterwards. */
export async function everyTrial(includeVoided?: boolean): Promise<AnyTrial[]> {
  const { trials, followups } = await snapshot();
  const felt = new Map<number, { at: number; tone: number | null }>();
  for (const f of followups) {
    if (f.felt !== undefined && f.tLeave >= (felt.get(f.trialId)?.at ?? 0)) felt.set(f.trialId, { at: f.tLeave, tone: f.felt });
  }
  const told = trials.map((t) => {
    const tone = felt.get(t.id!)?.tone;
    return typeof tone === 'number' && isDegreeTrial(t) ? { ...t, felt: tone } : t;
  });
  if (includeVoided) return told;
  const voided = new Set(followups.filter((f) => f.voided).map((f) => f.trialId));
  return told.filter((t) => !voided.has(t.id!));
}

/** Every degree-exercise trial the user has not withdrawn, archived ones included, oldest first. */
export async function allTrials(opts: { includeVoided?: boolean } = {}): Promise<TrialRec[]> {
  return (await everyTrial(opts.includeVoided)).filter(isDegreeTrial);
}

/** The same for the chord exercise. */
export async function allChordTrials(opts: { includeVoided?: boolean } = {}): Promise<ChordTrialRec[]> {
  return (await everyTrial(opts.includeVoided)).filter(isChordTrial);
}

/** The same for the chord progressions. */
export async function allProgressionTrials(opts: { includeVoided?: boolean } = {}): Promise<ProgressionTrialRec[]> {
  return (await everyTrial(opts.includeVoided)).filter(isProgressionTrial);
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
    JSON.stringify({ type: 'meta', app: 'stellar-ear', version: APP_VERSION, schema: 2, exportedAt: Date.now() }),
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
const trialKey = (sKey: string, t: AnyTrial) => `${sKey}#${t.index}#${t.tPresented}`;
const followupKey = (tKey: string, f: FollowupRec) => `${tKey}@${f.tLeave}`;
// Session-independent fingerprint. The id-based import of v0.1 attached some trials to
// the wrong session, so their trial key differs from the original's; this still matches.
const contentKey = (t: AnyTrial) => `${t.exercise}|${t.tPresented}|${t.tSubmit}`;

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
    const fileT: AnyTrial[] = [];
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
    const newT: { key: string; sKey: string; rec: AnyTrial }[] = [];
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
