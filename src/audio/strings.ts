// Violin, cello, classical guitar and a string section, from recordings (since v0.15).
//
// Why they exist: the user wants to hear these instruments well, and in real music their notes do
// what no other voice here does: the pitch slides from one note into the next, trembles, and in a
// section is several players a few cents apart at once. A degree has to be heard through all that.
// Why recordings: bow noise and the body of the instrument carry these sounds, and formulas for
// them (piano.ts, the harp) come out as an organ. Sources and processing: recordings/README.md.
//
// How it works:
// - one recorded note every two to four semitones, straightened to within a cent or so of its
//   pitch and levelled, played back a little faster or slower for the notes between;
// - a slide is two recordings on one pitch curve: the old note leaves for the new one while the
//   new one, already bowing, arrives from the old, and they crossfade on the way. The slide lies
//   mostly before the beat, so a note is in tune almost from its written start;
// - vibrato swings evenly around the pitch and sets in late, after the note has been placed. The
//   violin's is a second set of recordings, played that way; the cello's is made here, because no
//   free recording of a solo cello with vibrato was found;
// - a section is five players from different recordings, their offsets adding up to nothing, so
//   the middle of the cloud is exactly the asked pitch.
//
// All four are off until switched on: the log is compared across months.
import { settings } from '../settings';
import type { NoteEvent } from '../music/context';
import type { TimbreId, VoiceArgs } from './timbres';

type SetId = 'cello' | 'violin' | 'vibrato' | 'guitar';
interface Zone {
  midi: number;
  data: string; // data: URL of an Ogg Opus file; the app must stay one offline page
  buf?: AudioBuffer;
}

const files = import.meta.glob<string>('./recordings/*.ogg', { query: '?inline', import: 'default', eager: true });
const sets: Record<SetId, Zone[]> = { cello: [], violin: [], vibrato: [], guitar: [] };
for (const [path, data] of Object.entries(files)) {
  const [, set, midi] = /\/([a-z]+)-(\d+)\.ogg$/.exec(path)!;
  sets[set as SetId].push({ midi: +midi, data });
}
for (const zones of Object.values(sets)) zones.sort((a, b) => a.midi - b.midi);

/** The recordings a voice draws on. The violin has the cello under it for notes below its lowest string. */
const NEEDS: Partial<Record<TimbreId, SetId[]>> = {
  cello: ['cello'],
  violin: ['violin', 'vibrato', 'cello'],
  strings: ['violin', 'vibrato', 'cello'],
  guitar: ['guitar'],
};
export const isRecorded = (id: TimbreId) => id in NEEDS;
export const isBowed = (id: TimbreId) => id === 'cello' || id === 'violin' || id === 'strings';

const loading = new Map<SetId, Promise<void>>();
const broken = new Set<SetId>();

function load(id: SetId): Promise<void> {
  let p = loading.get(id);
  if (!p) {
    // decoding needs no sound output, so it can run before the first tap
    p = (async () => {
      const c = new OfflineAudioContext(1, 1, 48000);
      await Promise.all(
        sets[id].map(async (z) => {
          const bytes = Uint8Array.from(atob(z.data.slice(z.data.indexOf(',') + 1)), (ch) => ch.charCodeAt(0));
          z.buf = await c.decodeAudioData(bytes.buffer);
        }),
      );
    })().catch((e) => {
      broken.add(id);
      console.error(`recordings not decoded: ${id}`, e);
    });
    loading.set(id, p);
  }
  return p;
}

/** Decode what these voices play from. Never rejects: see `playable`. */
export const loadVoices = (ids: readonly TimbreId[]): Promise<unknown> => Promise.all([...new Set(ids.flatMap((id) => NEEDS[id] ?? []))].map(load));

/** Without the voices this browser could not decode, so none is asked, and logged, that did not sound. */
export const playable = (ids: readonly TimbreId[]): TimbreId[] => ids.filter((id) => !(NEEDS[id] ?? []).some((s) => broken.has(s)));

export const isLoaded = (id: TimbreId) => (NEEDS[id] ?? []).every((s) => sets[s].length > 0 && sets[s].every((z) => z.buf));

const midiOf = (freq: number) => 69 + 12 * Math.log2(freq / 440);
const VIOLIN_LOWEST = 54.45; // G3, with the half semitone a key may be shifted down
const GUITAR_LOWEST = 35.45;

/**
 * The voice that plays these notes when `id` was drawn. A violin has nothing below its G string,
 * so a cello takes a question that goes there, and is logged as a cello. (One instrument plays
 * the whole question: a change of player inside it would mark a note.)
 */
export const seated = (id: TimbreId, freqs: readonly number[]): TimbreId => (id === 'violin' && freqs.some((f) => midiOf(f) < VIOLIN_LOWEST) ? 'cello' : id);

/** Voices for whole chords: one bow cannot play one, a section can. */
export const forChords = (ids: readonly TimbreId[]): TimbreId[] => [...new Set(ids.map((id) => (id === 'violin' || id === 'cello' ? 'strings' : id)))];

// ---- slides ----

export interface Slur {
  from?: { freq: number; time: number }; // the note before, and how long the slide takes
  to?: { freq: number; time: number; at: number }; // the note after, and when it starts
}

/** Seconds a slide of `semis` takes. A wider one takes longer, as the hand has further to go. */
export function slideTime(semis: number, ioi: number, amount: 'some' | 'more'): number {
  const wide = Math.abs(semis);
  const time = amount === 'some' ? Math.min(0.13, 0.05 + 0.008 * wide) : Math.min(0.3, 0.14 + 0.015 * wide);
  return Math.min(time, 0.35 * ioi); // most of every note stays still, however fast the line
}

/** Which notes are bowed in one stroke: neighbours of a single line with no rest between them. */
export function slurs(events: readonly NoteEvent[], freq: (e: NoteEvent) => number, amount: 'off' | 'some' | 'more', joined: (a: number, b: number) => boolean = () => true): Map<NoteEvent, Slur> {
  const out = new Map<NoteEvent, Slur>();
  if (amount === 'off') return out;
  const line = events.filter((e) => !e.sustain).sort((a, b) => a.t - b.t);
  const alone = (i: number) => (i === 0 || line[i].t - line[i - 1].t > 0.05) && (i === line.length - 1 || line[i + 1].t - line[i].t > 0.05);
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const ioi = b.t - a.t;
    if (!alone(i - 1) || !alone(i) || a.semi === b.semi) continue;
    if (Math.abs(a.t + a.dur - b.t) > 0.25 * ioi) continue; // a rest, or a note held under the next
    if (line.some((e, k) => k < i - 1 && e.t + e.dur > b.t)) continue; // something older still sounds
    const [fa, fb] = [freq(a), freq(b)];
    if (!joined(fa, fb)) continue;
    const time = slideTime(b.semi - a.semi, ioi, amount);
    out.set(a, { ...out.get(a), to: { freq: fb, time, at: b.t } });
    out.set(b, { from: { freq: fa, time } });
  }
  return out;
}

/** Slurs for a phrase in this voice. Violin and cello never slide into each other. */
export const slursFor = (id: TimbreId, events: readonly NoteEvent[], freq: (e: NoteEvent) => number): Map<NoteEvent, Slur> =>
  isBowed(id) ? slurs(events, freq, settings.value.strings.slide, (a, b) => id !== 'violin' || midiOf(a) < VIOLIN_LOWEST === midiOf(b) < VIOLIN_LOWEST) : new Map();

const EARLY = 0.7; // share of a slide that lies before the new note's written start
const BOWING = 0.35; // seconds into a recording where the bow is well under way
const STEPS = 8;
const smooth = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * x);

/** `f(0..1)` as short straight lines from `t`; curves may not touch other automation, lines may. */
function sweep(p: AudioParam, t: number, time: number, f: (x: number) => number) {
  p.setValueAtTime(f(0), t);
  for (let k = 1; k <= STEPS; k++) p.linearRampToValueAtTime(f(k / STEPS), t + (time * k) / STEPS);
}

// ---- playing one recording ----

interface Player {
  set: SetId;
  level: number;
  other?: number; // 0 the recording nearest in pitch (default), 1 the next nearest, ...
  again?: boolean; // a second player on this recording: a later stretch of it
  cents?: number;
  late?: number; // seconds after the others
  pan?: number;
  swing?: number; // cents of vibrato to either side
  release: number;
}

function zoneFor(set: SetId, freq: number, other = 0): Zone | undefined {
  const m = midiOf(freq);
  return [...sets[set]].sort((a, b) => Math.abs(a.midi - m) - Math.abs(b.midi - m))[other];
}

function play(a: VoiceArgs, p: Player) {
  const { ctx, freq, dur } = a;
  const zone = zoneFor(p.set, freq, p.other);
  if (!zone?.buf) return;
  const late = p.late ?? 0;
  const t = a.t + late;
  const from = a.slur?.from;
  const to = a.slur?.to;
  const src = ctx.createBufferSource();
  src.buffer = zone.buf;
  const rate = (freq / (440 * Math.pow(2, (zone.midi - 69) / 12))) * Math.pow(2, (p.cents ?? 0) / 1200);
  const g = ctx.createGain();
  const start = from ? t - EARLY * from.time : t;
  const skip = (from ? BOWING : 0) + (p.again ? 0.5 : 0);
  if (from) {
    sweep(src.playbackRate, start, from.time, (x) => rate * Math.pow(from.freq / freq, 1 - smooth(x)));
    sweep(g.gain, start, from.time, (x) => p.level * Math.sin((Math.PI / 2) * x));
  } else {
    src.playbackRate.setValueAtTime(rate, start);
    g.gain.setValueAtTime(p.again ? 0 : p.level, start);
    if (p.again) g.gain.linearRampToValueAtTime(p.level, start + 0.08); // its bow stroke is not in this stretch
  }
  // never past the end of the recording, at any speed
  const last = start + (zone.buf.duration - skip) / Math.max(rate, from ? (rate * from.freq) / freq : 0, to ? (rate * to.freq) / freq : 0) - 0.05;
  let end: number;
  if (to) {
    const go = a.t + late + (to.at - (a.at ?? 0)) - EARLY * to.time;
    sweep(src.playbackRate, go, to.time, (x) => rate * Math.pow(to.freq / freq, smooth(x)));
    sweep(g.gain, go, to.time, (x) => p.level * Math.cos((Math.PI / 2) * x));
    end = go + to.time + 0.02;
  } else {
    const rel = Math.min(t + Math.max(dur, 0.12), last - 8 * p.release);
    g.gain.setValueAtTime(p.level, rel);
    g.gain.setTargetAtTime(0, rel, p.release);
    end = rel + 8 * p.release;
  }
  if (p.swing) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5 + 0.8 * Math.random(); // no two notes, and no two players, alike
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, t);
    depth.gain.setValueAtTime(0, t + 0.22);
    depth.gain.linearRampToValueAtTime(p.swing, t + 0.55);
    lfo.connect(depth).connect(src.detune);
    lfo.start(t);
    lfo.stop(end);
  }
  src.connect(g);
  if (p.pan) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = p.pan;
    g.connect(pan).connect(a.out);
  } else g.connect(a.out);
  src.start(start, skip);
  src.stop(end);
}

// ---- the four voices ----

const BOW_RELEASE = 0.055;
// Recordings are levelled to the same strength; high notes still pierce and low ones hide.
const loudness = (freq: number) => Math.min(1.15, Math.max(0.6, Math.pow(262 / freq, 0.25)));

export function cello(a: VoiceArgs) {
  play(a, { set: 'cello', level: 0.95 * a.vel * loudness(a.freq), swing: settings.value.strings.vibrato ? 9 : 0, release: BOW_RELEASE });
}

export function violin(a: VoiceArgs) {
  if (midiOf(a.freq) < VIOLIN_LOWEST) return cello(a);
  play(a, { set: settings.value.strings.vibrato ? 'vibrato' : 'violin', level: 0.95 * a.vel * loudness(a.freq), release: BOW_RELEASE });
}

export function guitar(a: VoiceArgs) {
  // a guitarist without the low note plays it an octave higher (only the bass of a context goes there)
  let freq = a.freq;
  while (midiOf(freq) < GUITAR_LOWEST) freq *= 2;
  play({ ...a, freq }, { set: 'guitar', level: 1.15 * a.vel * loudness(freq), release: 0.07 });
}

/** Cents each player of a section lies from the pitch. They add up to nothing. */
export const SPREAD = [-9, -4.5, 0, 4.5, 9];
const SEATS = [-0.5, -0.25, 0, 0.25, 0.5]; // left to right
const ENTRIES = [0, 0.007, 0.014, 0.022, 0.03]; // seconds: nobody starts quite together

const shuffled = <T>(xs: readonly T[]): T[] => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** Who plays a note of the section: cellos low, violins high, both where they meet. */
export function section(freq: number, vibrato: boolean): Pick<Player, 'set' | 'other' | 'again'>[] {
  const m = midiOf(freq);
  const from = (set: SetId, ...others: number[]) => others.map((other) => ({ set, other }));
  // Five sounds as unlike each other as can be: copies of one a few cents apart would cancel and
  // swell in turn. Low cellos have too few recordings near enough, so two share, at other moments.
  if (m < VIOLIN_LOWEST) return [...from('cello', 0, 1, 2), ...from('cello', 0, 1).map((p) => ({ ...p, again: true }))];
  if (m < 66) return [...from('cello', 0, 1), ...from('violin', 0, 1), ...from(vibrato ? 'vibrato' : 'cello', vibrato ? 0 : 2)];
  return [...from('violin', 0, 1, 2), ...from(vibrato ? 'vibrato' : 'cello', 0, 1)];
}

export function strings(a: VoiceArgs) {
  const vibrato = settings.value.strings.vibrato;
  const level = (1.2 * a.vel * loudness(a.freq)) / Math.sqrt(SPREAD.length);
  const cents = shuffled(SPREAD);
  const seats = shuffled(SEATS);
  // everyone slides together: the crossfade would smear if they did not
  const entries = a.slur?.from ? ENTRIES.map(() => 0) : shuffled(ENTRIES);
  section(a.freq, vibrato).forEach((who, i) =>
    play(a, { ...who, level, cents: cents[i], pan: seats[i], late: entries[i], swing: vibrato && who.set !== 'vibrato' ? 7 : 0, release: 0.09 }),
  );
}
