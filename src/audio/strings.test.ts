import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { NoteEvent } from '../music/context';
import { midiToHz } from '../music/theory';
import { DEFAULTS, patch } from '../settings';
import { VOICES, type TimbreId } from './timbres';
import { SPREAD, forChords, isLoaded, loadVoices, playable, seated, section, slideTime, slurs, slursFor, type Slur } from './strings';

// Records what the voices schedule. A decoded recording stands in as 3.4 s of nothing.
type Ev = { kind: 'set' | 'lin' | 'target'; v: number; t: number };
class Param {
  value = 0;
  events: Ev[] = [];
  setValueAtTime(v: number, t: number) { this.events.push({ kind: 'set', v, t }); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.events.push({ kind: 'lin', v, t }); return this; }
  setTargetAtTime(v: number, t: number) { this.events.push({ kind: 'target', v, t }); return this; }
}
class Node {
  gain = new Param(); frequency = new Param(); detune = new Param(); playbackRate = new Param(); pan = new Param(); Q = new Param();
  type = ''; buffer: any = null; startAt = NaN; offset = 0; stopAt = NaN; outs: any[] = [];
  connect(n: any) { this.outs.push(n); return n; }
  start(t: number, offset = 0) { this.startAt = t; this.offset = offset; }
  stop(t: number) { this.stopAt = t; }
}
class Ctx {
  sampleRate = 48000;
  srcs: Node[] = []; oscs: Node[] = []; pans: Node[] = [];
  createGain = () => new Node();
  createBiquadFilter = () => new Node();
  createOscillator = () => { const n = new Node(); this.oscs.push(n); return n; };
  createStereoPanner = () => { const n = new Node(); this.pans.push(n); return n; };
  createBufferSource = () => { const n = new Node(); this.srcs.push(n); return n; };
}
class Decoder {
  async decodeAudioData(b: ArrayBuffer) {
    // every recording is a real Ogg Opus file
    expect(String.fromCharCode(...new Uint8Array(b, 0, 4))).toBe('OggS');
    return { duration: 3.4, bytes: b.byteLength };
  }
}
const sound = (id: TimbreId, freq: number, opts: { dur?: number; at?: number; slur?: Slur } = {}) => {
  const ctx = new Ctx();
  VOICES[id]({ ctx: ctx as any, out: new Node() as any, freq, t: 10 + (opts.at ?? 0), dur: opts.dur ?? 1, vel: 0.7, at: opts.at ?? 0, slur: opts.slur });
  return ctx;
};
const BOWED: TimbreId[] = ['violin', 'cello', 'strings'];
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const line = (semis: number[], ioi = 0.6, dur = 0.55): NoteEvent[] => semis.map((semi, i) => ({ semi, t: i * ioi, dur, vel: 0.7 }));
const hz = (e: NoteEvent) => 220 * 2 ** (e.semi / 12);

it('stands in for a recording that is not decoded yet, instead of staying silent', () => {
  expect(isLoaded('cello')).toBe(false);
  expect(sound('cello', 220).oscs.length).toBeGreaterThan(0);
  expect(sound('cello', 220).srcs.length).toBe(0);
});

describe('with the recordings decoded', () => {
  beforeAll(async () => {
    vi.stubGlobal('OfflineAudioContext', Decoder);
    await loadVoices([...BOWED, 'guitar']);
  });

  it('has them all, and drops none from the voices in play', () => {
    for (const id of [...BOWED, 'guitar'] as TimbreId[]) expect(isLoaded(id)).toBe(true);
    expect(playable(['harp', ...BOWED, 'guitar'])).toEqual(['harp', ...BOWED, 'guitar']);
  });

  it('plays every note an exercise can ask from a recording at most two semitones away', () => {
    for (const vibrato of [false, true]) {
      patch((s) => (s.strings.vibrato = vibrato));
      for (let m = 35.5; m <= 83.5; m += 0.5) {
        for (const id of ['cello', 'guitar', 'violin'] as TimbreId[]) {
          const [src] = sound(id, midiToHz(m)).srcs;
          expect(Math.abs(cents(src.playbackRate.events[0].v, 1))).toBeLessThanOrEqual(id === 'guitar' && m < 38 ? 451 : 251);
        }
      }
    }
  });

  it('never plays past the end of a recording, and has faded before it stops', () => {
    for (const id of [...BOWED, 'guitar'] as TimbreId[]) {
      for (const dur of [0.1, 1.3, 2.3, 9]) {
        for (const m of [31, 45, 60, 83]) {
          for (const s of sound(id, midiToHz(m), { dur }).srcs) {
            expect(s.offset + (s.stopAt - s.startAt) * s.playbackRate.events[0].v).toBeLessThanOrEqual(3.4);
            const g: Param = s.outs[0].gain;
            const release = g.events.find((e) => e.kind === 'target')!;
            expect(s.stopAt - release.t).toBeGreaterThan(0.4);
          }
        }
      }
    }
  });

  it('slides both notes along one pitch curve', () => {
    patch((s) => { s.strings.slide = 'some'; s.strings.vibrato = false; });
    const events = line([0, 5]);
    const map = slursFor('cello', events, hz);
    const [a, b] = events.map((e) => sound('cello', hz(e), { at: e.t, dur: e.dur, slur: map.get(e) }).srcs[0]);
    const inHz = (s: Node, note: number) => s.playbackRate.events.map((e) => ({ t: e.t, f: (e.v / s.playbackRate.events[note].v) }));
    const leaving = inHz(a, 0).slice(1); // the first event is its own start
    const arriving = inHz(b, b.playbackRate.events.length - 1);
    expect(leaving.length).toBe(arriving.length);
    leaving.forEach((p, i) => {
      expect(p.t).toBeCloseTo(arriving[i].t, 9);
      expect(cents(p.f * hz(events[0]), arriving[i].f * hz(events[1]))).toBeCloseTo(0, 6);
    });
    // in tune soon after its written start
    expect(arriving[arriving.length - 1].t - 10.6).toBeLessThan(0.05);
  });

  it('seats a section evenly around the pitch', () => {
    expect(SPREAD.reduce((x, y) => x + y)).toBe(0);
    for (const vibrato of [false, true]) {
      patch((s) => (s.strings.vibrato = vibrato));
      for (const m of [36, 50, 60, 72, 82]) {
        const who = section(midiToHz(m), vibrato);
        expect(who.length).toBe(SPREAD.length);
        expect(new Set(who.map((p) => JSON.stringify(p))).size).toBe(who.length); // no two alike
        const ctx = sound('strings', midiToHz(m));
        expect(ctx.srcs.length).toBe(5);
        expect(ctx.pans.reduce((x, p) => x + p.pan.value, 0)).toBeCloseTo(0, 9); // the middle seat has no panner
      }
    }
  });
});

describe('slurs', () => {
  it('ties the notes of a line, and no others', () => {
    expect(slurs(line([0, 2, 4]), hz, 'some').size).toBe(3);
    expect(slurs(line([0, 2, 4], 0.25, 0.275), hz, 'some').size).toBe(3); // a scale: notes overlap a little
    expect(slurs(line([0, 2, 4]), hz, 'off').size).toBe(0);
    expect(slurs(line([0, 2, 4], 1, 0.55), hz, 'some').size).toBe(0); // rests between
    expect(slurs(line([0, 0]), hz, 'some').size).toBe(0); // the same note again is a new stroke
    const chord: NoteEvent[] = [0, 4, 7].map((semi) => ({ semi, t: 0.6, dur: 1, vel: 0.5 }));
    expect(slurs([...line([-5]), ...chord], hz, 'more').size).toBe(0);
    const rolled: NoteEvent[] = [0, 4, 7].map((semi, i) => ({ semi, t: i * 0.3, dur: 2 - i * 0.3, vel: 0.5 }));
    expect(slurs(rolled, hz, 'more').size).toBe(0); // held under each other
  });

  it('leaves most of every note still', () => {
    for (const amount of ['some', 'more'] as const)
      for (const ioi of [0.2, 0.3, 0.5, 0.7]) for (const w of [1, 7, 12, -12]) expect(slideTime(w, ioi, amount)).toBeLessThanOrEqual(0.35 * ioi + 1e-9);
    expect(slideTime(7, 1, 'more')).toBeGreaterThan(slideTime(7, 1, 'some'));
  });

  it('is for bowed voices, and never from a cello into a violin', () => {
    patch((s) => (s.strings.slide = 'some'));
    expect(slursFor('harp', line([0, 2]), hz).size).toBe(0);
    expect(slursFor('violin', line([-5, 0]), hz).size).toBe(0); // E3, A3
    expect(slursFor('strings', line([-5, 0]), hz).size).toBe(2);
  });
});

describe('who plays', () => {
  it('gives the cello what the violin does not have', () => {
    expect(seated('violin', [196, 440])).toBe('violin');
    expect(seated('violin', [440, 185])).toBe('cello');
    expect(seated('guitar', [70])).toBe('guitar');
  });

  it('gives chords to a section', () => {
    expect(forChords(['harp', 'violin', 'cello'])).toEqual(['harp', 'strings']);
  });

  it('is off until chosen', () => {
    for (const id of [...BOWED, 'guitar'] as TimbreId[]) expect(DEFAULTS.timbres).not.toContain(id);
    expect(DEFAULTS.progression.sound).toBe('mix');
  });
});
