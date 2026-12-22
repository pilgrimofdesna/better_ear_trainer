import { afterEach, describe, expect, it, vi } from 'vitest';

/** The settings module as it starts with `saved` in the browser's storage. */
async function startWith(saved: object | null) {
  const store = new Map<string, string>(saved ? [['stellar-ear.settings.v1', JSON.stringify(saved)]] : []);
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.resetModules();
  const m = await import('./settings');
  return { ...m, store };
}

afterEach(() => vi.unstubAllGlobals());

describe('saved settings', () => {
  it('of an older version keep every choice and get the new ones at their defaults', async () => {
    const old = {
      single: { preset: 'chromatic', custom: [], modes: ['major', 'minor'], keys: true, octaves: [-1, 0, 1], drone: true },
      dictation: { preset: 'triad', length: 6 },
      keyboard: { octave: false, keySet: 'near', shift: 'half' },
      contextEvery: 12,
      timbres: ['epiano', 'harp'],
      autoCompare: false,
    };
    const { settings, DEFAULTS } = await startWith(old);
    const s = settings.value;
    expect(s).toMatchObject(old);
    expect(s.keyboard.piano).toBe(false);
    expect(s.progression).toEqual(DEFAULTS.progression);
    expect(s.chord).toEqual(DEFAULTS.chord);
    // what changes the questions stays off until it is asked for
    expect([s.rescue, s.exam]).toEqual([false, false]);
    expect(s.vibrate).toBe(true);
  });

  it('are the defaults on a first start, and each change is saved', async () => {
    const { settings, patch, DEFAULTS, store } = await startWith(null);
    expect(settings.value).toEqual(DEFAULTS);
    patch((s) => (s.rescue = true));
    expect(JSON.parse(store.get('stellar-ear.settings.v1')!).rescue).toBe(true);
    expect(DEFAULTS.rescue).toBe(false);
  });
});
