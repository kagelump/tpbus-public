import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadCityShapes, RoadShapeSet } from '../src/data/routeshapes';
import type { RoadBundle } from '../src/core/geometry/roadshapes';

const bundle = (k: string): RoadBundle => ({ v: 1, patterns: { [k]: { h: 1, p: [0, 0], s: [0] } } });
const ok = (b: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) }) as any;
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadCityShapes', () => {
  it('does not remember a failure: an HTTP error, a bad body and a network error are all retried on the next call', async () => {
    const answers: any[] = [{ ok: false, status: 503, text: async () => '' }, ok({ nope: 1 }), 'throw', ok(bundle('c1'))];
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      const a = answers[calls++];
      if (a === 'throw') throw new Error('offline');
      return a;
    });
    expect(await loadCityShapes('x1')).toBeNull();
    expect(await loadCityShapes('x1')).toBeNull();
    expect(await loadCityShapes('x1')).toBeNull();
    expect(await loadCityShapes('x1')).toMatchObject({ v: 1 });
    expect(calls).toBe(4);
  });
  it('caches a success (one request however many stops are opened)', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls++;
      return ok(bundle('c2'));
    });
    await Promise.all([loadCityShapes('x2'), loadCityShapes('x2')]);
    await loadCityShapes('x2');
    expect(calls).toBe(1);
  });
  it('asks for the right file per city', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(u);
      return ok(bundle('c3'));
    });
    await loadCityShapes('tpe_probe');
    expect(urls[0]).toBe('/geo/route-shapes-tpe_probe.json');
  });
});

describe('RoadShapeSet', () => {
  const flush = () => new Promise(r => setTimeout(r, 0));
  it('installs a city that failed at first as soon as it recovers, keeping the city that already worked', async () => {
    let ntpcUp = false;
    const calls: string[] = [],
      seen: { loaded: string[]; patterns: string[] }[] = [];
    const set = new RoadShapeSet(
      async s => {
        calls.push(s);
        return s === 'tpe' ? bundle('tpe:R1:0') : ntpcUp ? bundle('ntpc:R2:0') : null;
      },
      (b, loaded) => seen.push({ loaded, patterns: Object.keys(b.patterns).sort() }),
    );
    set.need(['tpe', 'ntpc']);
    await flush();
    expect(seen).toEqual([{ loaded: ['tpe'], patterns: ['tpe:R1:0'] }]); // Taipei installed; New Taipei failed and is NOT marked done
    set.need(['tpe', 'ntpc']);
    await flush();
    expect(seen).toHaveLength(1); // still down: retried, nothing changes
    ntpcUp = true;
    set.need(['tpe', 'ntpc']);
    await flush();
    expect(seen.at(-1)).toEqual({ loaded: ['tpe', 'ntpc'], patterns: ['ntpc:R2:0', 'tpe:R1:0'] });
    expect(calls.filter(c => c === 'tpe')).toHaveLength(1); // Taipei never reloaded
  });
  it('does not start the same city twice while its load is in flight, and ignores cities it was not asked for', async () => {
    let calls = 0,
      release!: (b: RoadBundle) => void;
    const set = new RoadShapeSet(
      () => {
        calls++;
        return new Promise(r => {
          release = r;
        });
      },
      () => {},
    );
    set.need(['tpe']);
    set.need(['tpe']);
    expect(calls).toBe(1);
    release(bundle('a'));
    await flush();
    expect(set.loaded).toEqual(['tpe']);
    set.need(['tpe']);
    expect(calls).toBe(1);
  });
});

describe('GPS-refined overlay (#102)', () => {
  const e = (h: number, n = 1) => ({ h, p: [0, 0], s: Array(n).fill(0) });
  const flush = () => new Promise(r => setTimeout(r, 0));
  it('mergeLearned replaces a base pattern only when the stop hash and stop count still match', async () => {
    const { mergeLearned } = await import('../src/data/routeshapes');
    const base: RoadBundle = { v: 1, patterns: { a: e(1), b: e(2), c: e(3) } };
    const ov: RoadBundle = {
      v: 1,
      patterns: { a: { ...e(1), g: { gv: 1, learned_frac: 0.5, runs: [] } }, b: e(999), c: e(3, 2), z: e(4) },
    };
    const m = mergeLearned(base, ov);
    expect(m.patterns.a!.g?.gv).toBe(1);
    expect(m.patterns.b).toBe(base.patterns.b);
    expect(m.patterns.c).toBe(base.patterns.c);
    expect(m.patterns.z).toBeUndefined();
    expect(mergeLearned(base, null)).toBe(base);
  });
  it('publishes the OSM bundle immediately and upgrades when the overlay arrives; a slow overlay never delays the base', async () => {
    let release!: (b: RoadBundle | null) => void;
    const seen: string[][] = [];
    const set = new RoadShapeSet(
      async () => ({ v: 1, patterns: { a: e(1) } }),
      b => seen.push(Object.values(b.patterns).map(p => (p.g ? 'learned' : 'osm'))),
      () =>
        new Promise(r => {
          release = r;
        }),
    );
    set.need(['tpe']);
    await flush();
    expect(seen).toEqual([['osm']]); // base out while the overlay is still pending
    release({ v: 1, patterns: { a: { ...e(1), g: { gv: 1, learned_frac: 1, runs: [] } } } });
    await flush();
    expect(seen.at(-1)).toEqual(['learned']);
  });
  it('can prepare the OSM bundle without starting the optional GPS overlay', async () => {
    const load = vi.fn(async () => bundle('a'));
    const overlay = vi.fn(async () => null);
    const set = new RoadShapeSet(load, () => {}, overlay);
    set.need(['tpe'], false);
    await flush();
    expect(set.loaded).toEqual(['tpe']);
    expect(overlay).not.toHaveBeenCalled();
    set.need(['tpe']);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(overlay).toHaveBeenCalledTimes(1);
  });
  it('a failed overlay is retried on the next need(), and never disturbs the base', async () => {
    let calls = 0,
      up = false;
    const seen: string[][] = [];
    const set = new RoadShapeSet(
      async () => ({ v: 1, patterns: { a: e(1) } }),
      b => seen.push(Object.values(b.patterns).map(p => (p.g ? 'learned' : 'osm'))),
      async () => {
        calls++;
        return up ? { v: 1, patterns: { a: { ...e(1), g: { gv: 1, learned_frac: 1, runs: [] } } } } : null;
      },
    );
    set.need(['tpe']);
    await flush();
    set.need(['tpe']);
    await flush();
    expect(calls).toBe(2);
    expect(seen).toEqual([['osm']]);
    up = true;
    set.need(['tpe']);
    await flush();
    expect(seen.at(-1)).toEqual(['learned']);
    set.need(['tpe']);
    await flush();
    expect(calls).toBe(3); // success is remembered
  });
  it('loadLearnedOverlay is null (not an error) when missing', async () => {
    const { loadLearnedOverlay } = await import('../src/data/routeshapes');
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, text: async () => '' }));
    expect(await loadLearnedOverlay('tpe')).toBeNull();
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    expect(await loadLearnedOverlay('tpe')).toBeNull();
  });
});
