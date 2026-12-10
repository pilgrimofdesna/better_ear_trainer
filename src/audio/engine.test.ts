import { afterEach, describe, expect, it, vi } from 'vitest';

// Just enough of an AudioContext for audio() and wallClock().
class FakeNode {
  gain = { value: 1, setTargetAtTime() {} };
  threshold = { value: 0 };
  ratio = { value: 1 };
  knee = { value: 0 };
  attack = { value: 0 };
  release = { value: 0 };
  frequency = { value: 0 };
  Q = { value: 0 };
  type = '';
  buffer: unknown = null;
  connect<T>(n: T) {
    return n;
  }
  disconnect() {}
}
class FakeOsc extends FakeNode {
  started = false;
  stopped = false;
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}
const clock = { currentTime: 10, out: { contextTime: 10, performanceTime: 0 } };
let lastGain: FakeNode | null = null;
let lastOsc: FakeOsc | null = null;
class FakeContext {
  state = 'running';
  sampleRate = 100;
  destination = new FakeNode();
  get currentTime() {
    return clock.currentTime;
  }
  createGain = () => (lastGain = new FakeNode());
  createOscillator = () => (lastOsc = new FakeOsc());
  createDynamicsCompressor = () => new FakeNode();
  createConvolver = () => new FakeNode();
  createBiquadFilter = () => new FakeNode();
  createBuffer = (_ch: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
  getOutputTimestamp = () => ({ ...clock.out });
  resume = async () => {};
}
vi.stubGlobal('AudioContext', FakeContext);

const { KEEP_ALIVE_GAIN, isKeepAliveActive, setKeepAlive, wallClock } = await import('./engine');

afterEach(() => vi.restoreAllMocks());

describe('wallClock', () => {
  it('stays on the Date.now() clock when the performance clock fell behind (phone slept)', () => {
    const epoch = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(epoch);
    // performance.now() did not advance during a 19 h suspend, so timeOrigin + now() lags
    vi.spyOn(performance, 'now').mockReturnValue(5_000);
    clock.out = { contextTime: 10, performanceTime: 4_990 }; // context time 10 s reached the speaker 10 ms ago
    expect(wallClock(10.5)).toBe(epoch - 10 + 500);
  });

  it('falls back to Date.now() and the context time when there is no output timestamp', () => {
    const epoch = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(epoch);
    clock.out = { contextTime: 10, performanceTime: 0 };
    clock.currentTime = 12;
    expect(wallClock(13)).toBe(epoch + 1000);
  });

  it('starts and stops the 0.0001 silent keep-alive node cleanly', () => {
    expect(isKeepAliveActive()).toBe(false);
    setKeepAlive(true);
    expect(isKeepAliveActive()).toBe(true);
    expect(lastOsc?.started).toBe(true);
    expect(lastGain?.gain.value).toBe(KEEP_ALIVE_GAIN);
    const osc = lastOsc!;
    setKeepAlive(false);
    expect(isKeepAliveActive()).toBe(false);
    expect(osc.stopped).toBe(true);
  });
});
