import { afterEach, describe, expect, it, vi } from 'vitest';
import { tlog, enablePerf, perfOn, perfFlag, perfFlagSource, setPerfFlag, PERF_FLAGS, stallJudge } from '../src/perf';

describe('timing log gate', () => {
  afterEach(() => {
    enablePerf(false);
    vi.restoreAllMocks();
  });
  it('is silent by default (the shipping app) and logs once enabled', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(perfOn()).toBe(false);
    tlog('quiet');
    expect(info).not.toHaveBeenCalled();
    enablePerf(true);
    tlog('loud', 0, { a: 1 });
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]![0])).toContain('loud');
    enablePerf(false);
    tlog('quiet again');
    expect(info).toHaveBeenCalledTimes(1);
  });
});

describe('stall watch', () => {
  it('reports a late heartbeat over the threshold, but not a short one', () => {
    const stalled = stallJudge(80);
    expect(stalled(40, false)).toBe(false);
    expect(stalled(250, false)).toBe(true);
  });
  it('ignores a hidden page', () => {
    expect(stallJudge(80)(973, true)).toBe(false);
  });
  it('reports the first ~1 s gap but not the run of them a clamped timer makes', () => {
    const stalled = stallJudge(80);
    expect([970, 979, 974, 972].map(ms => stalled(ms, false))).toEqual([true, false, false, false]);
    expect(stalled(3, false)).toBe(false); // the page wakes up: the run ends
    expect(stalled(975, false)).toBe(true); // a later lone 1 s stall is reported again
  });
});

describe('perf flags', () => {
  const store = new Map<string, string>();
  afterEach(() => {
    store.clear();
    vi.unstubAllGlobals();
  });
  const stub = (search = '') => {
    vi.stubGlobal('location', { search });
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  };
  it('lists each flag once', () => {
    const names = PERF_FLAGS.map(f => f.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('nochevoverlay');
  });
  it('saves a switch, and tells a URL flag (fixed for the page) from a saved one', () => {
    stub('?fixture');
    expect(perfFlag('nomarch')).toBe(false);
    setPerfFlag('nomarch', true);
    expect(perfFlagSource('nomarch')).toBe('saved');
    setPerfFlag('nomarch', false);
    expect(perfFlag('nomarch')).toBe(false);
    stub('?fixture&nochevoverlay');
    expect(perfFlagSource('nochevoverlay')).toBe('url');
    expect(perfFlagSource('nochevoverlayr')).toBe(null);
  });
});
