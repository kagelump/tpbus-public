// Static data packs (step 4.4a): core/packs (when a check is due, R4; what may be staged, R7), services/static-packs (loading with the
// last-good fallback, R8; one check at a time, R4) and data/pack-publisher (the manifest and a pack's hash). DataCore's use of them is in
// data-core.test.ts.
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PACK_CHECK_MS, PACK_UNREACHABLE_RETRY_MS, packCheckIn, packProblem, type PackManifestEntry } from '../src/core/packs';
import type { StaticIndex } from '../src/core/types';
import { migrateStaticIndex } from '../src/data/cache';
import { PackHttpError, publishedPacks } from '../src/data/pack-publisher';
import { PACK_RECORDS_KEY, StaticPacks, type PackPublisher } from '../src/services/static-packs';
import { MemoryKv, MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';

const idx = (builtAt: number, extra: Partial<StaticIndex> = {}): StaticIndex =>
  ({
    version: 1,
    i18nVersion: 1,
    sources: ['tpe', 'ntpc'],
    builtAt,
    sourceUpdatedAt: '',
    locations: { L1: { id: 'L1', name: 'a', address: '', lat: 25, lon: 121.5, bearing: '' } },
    routes: { R1: { id: 'R1', name: '307' }, 'ntpc:R2': { id: 'ntpc:R2', name: '99' } },
    routeIdByPath: { 'tpe:P1': 'R1', 'ntpc:P2': 'ntpc:R2' },
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
    ...extra,
  }) as unknown as StaticIndex;
const entry = (version = 'v1'): PackManifestEntry => ({ region: 'taipei', version, builtAt: '', path: `taipei/${version}.json.gz` });

describe('core/packs', () => {
  it('a check is due once a day, an hour after an unreachable attempt, and at once when never tried or the clock went back', () => {
    const now = 10 * PACK_CHECK_MS;
    expect(packCheckIn(undefined, now)).toBe(0);
    expect(packCheckIn({ lastAttemptAt: now - 1000, lastOutcome: 'unchanged' }, now)).toBe(PACK_CHECK_MS - 1000);
    expect(packCheckIn({ lastAttemptAt: now - 1000, lastOutcome: 'failed' }, now)).toBe(PACK_CHECK_MS - 1000); // reached: uses the window
    expect(packCheckIn({ lastAttemptAt: now - 1000, lastOutcome: 'unreachable' }, now)).toBe(PACK_UNREACHABLE_RETRY_MS - 1000);
    expect(packCheckIn({ lastAttemptAt: now - PACK_CHECK_MS, lastOutcome: 'unchanged' }, now)).toBe(0);
    expect(packCheckIn({ lastAttemptAt: now + 1000, lastOutcome: 'unchanged' }, now)).toBe(0);
    expect(packCheckIn({ lastAttemptAt: now, lastOutcome: null }, now)).toBe(PACK_CHECK_MS); // a crash mid-attempt still counts
  });

  it('a downloaded pack is staged only with the version as its hash, the right region and format, and its ids intact', () => {
    const file = { format: 1, region: 'taipei', index: idx(1) };
    expect(packProblem(entry('v1'), file, 'v1')).toBeNull();
    expect(packProblem(entry('v1'), file, 'v2')).toMatch(/hash/);
    expect(packProblem(entry('v1'), { ...file, region: 'tainan' }, 'v1')).toMatch(/region/);
    expect(packProblem(entry('v1'), { ...file, index: { ...idx(1), version: 2 } }, 'v1')).toMatch(/static index/);
    const moved = idx(1, { locations: { L1: { id: 'L9' } } as unknown as StaticIndex['locations'] });
    expect(packProblem(entry('v1'), { ...file, index: moved }, 'v1')).toMatch(/another id/);
    const bare = idx(1, { routes: { R1: { id: 'R1' }, R2: { id: 'R2' } } as unknown as StaticIndex['routes'] });
    expect(packProblem(entry('v1'), { ...file, index: bare }, 'v1')).toMatch(/ntpc:/);
  });
});

function packs(o: { baseline?: StaticIndex | null; publisher?: PackPublisher | null } = {}) {
  const clock = new VirtualClock(Date.UTC(2026, 11, 8));
  const kv = new MemoryKv();
  let baselineReads = 0;
  const p = new StaticPacks({
    clock,
    kv,
    log: new MemoryLog(clock),
    baseline: async () => {
      baselineReads++;
      if (o.baseline === undefined) throw new Error('no seed');
      return o.baseline;
    },
    migrate: migrateStaticIndex,
    judge: () => null,
    publisher: o.publisher ?? null,
  });
  return { p, kv, clock, baselineReads: () => baselineReads };
}

describe('StaticPacks', () => {
  it('loads the active pack, else the previous one, else the baseline; none reads as not loaded', async () => {
    const s = packs({ baseline: idx(1) });
    expect((await s.p.ensure(['taipei']))[0]).toMatchObject({ origin: 'baseline', ref: { version: 'local-1' } });
    await s.p.activate('taipei', idx(2), idx(1));
    expect((await s.p.ensure(['taipei']))[0]).toMatchObject({ origin: 'active', ref: { version: 'local-2' } });
    s.kv.data.set('static-v1', 'corrupt');
    expect((await s.p.ensure(['taipei']))[0]).toMatchObject({ origin: 'previous', ref: { version: 'local-1' } });
    expect(s.p.loaded.get()).toEqual([{ region: 'taipei', version: 'local-1', builtAt: new Date(1).toISOString() }]);
    const none = packs();
    expect(await none.p.ensure(['taipei'])).toEqual([]);
    expect(none.p.loaded.get()).toEqual([]);
  });

  it('names a published pack by its hash only while the device still holds that body', async () => {
    const s = packs();
    await s.p.activate('taipei', idx(5), undefined, 'abc');
    expect((await s.p.ensure(['taipei']))[0]?.ref.version).toBe('abc');
    s.kv.data.set('static-v1', idx(6)); // an older bundle (an OTA rollback) refreshed the cache since
    expect((await s.p.ensure(['taipei']))[0]?.ref.version).toBe('local-6');
  });

  it('runs one check at a time, records the attempt before asking, and needs a publisher', async () => {
    let answer: (m: unknown) => void = () => {};
    const publisher: PackPublisher = {
      manifest: () => new Promise(r => (answer = r as typeof answer)),
      download: async () => ({ file: null, sha256: '' }),
      unreachable: () => false,
    };
    const s = packs({ baseline: idx(1), publisher });
    await s.p.ensure(['taipei']);
    expect(await s.p.refreshDue(s.clock.now())).toEqual(['taipei']);
    const a = s.p.check('taipei', idx(1)),
      b = s.p.check('taipei', idx(1));
    expect(a).toBe(b);
    await flushMicrotasks();
    expect(await s.kv.get(PACK_RECORDS_KEY)).toMatchObject({ taipei: { lastAttemptAt: s.clock.now() } });
    answer({ format: 1, packs: [] });
    expect(await a).toMatchObject({ outcome: 'failed', reason: 'not published' });
    expect(await s.p.refreshDue(s.clock.now())).toEqual([]);
    expect(await packs({ baseline: idx(1) }).p.check('taipei', idx(1))).toMatchObject({ reason: 'no publisher' });
  });
});

describe('data/pack-publisher', () => {
  const served = (files: Record<string, Uint8Array | number>) =>
    (async (url: string) => {
      const f = files[url];
      if (f === undefined) throw new TypeError('Failed to fetch');
      if (typeof f === 'number') return new Response(null, { status: f });
      return new Response(new Uint8Array(f));
    }) as unknown as typeof fetch;

  it('reads the manifest and a gzip pack, with the sha256 of its bytes', async () => {
    const file = { format: 1, region: 'taipei', index: idx(1) };
    const bytes = gzipSync(JSON.stringify(file));
    const version = createHash('sha256').update(bytes).digest('hex');
    const manifest = { format: 1, packs: [{ ...entry(version), builtAt: new Date(1).toISOString() }] };
    const pub = publishedPacks(
      'https://packs.test/p/',
      served({
        'https://packs.test/p/manifest.json': new TextEncoder().encode(JSON.stringify(manifest)),
        [`https://packs.test/p/taipei/${version}.json.gz`]: bytes,
      }),
    );
    const m = await pub.manifest();
    const got = await pub.download(m.packs[0]!);
    expect(got.sha256).toBe(version);
    expect(packProblem(m.packs[0]!, got.file, got.sha256)).toBeNull();
  });

  it('tells an answer (an HTTP status) from a host it could not reach', async () => {
    const pub = publishedPacks('https://packs.test', served({ 'https://packs.test/manifest.json': 404 }));
    const notFound = await pub.manifest().catch(e => e);
    expect(notFound).toBeInstanceOf(PackHttpError);
    expect(pub.unreachable(notFound)).toBe(false);
    const offline = await publishedPacks('https://elsewhere.test', served({}))
      .manifest()
      .catch(e => e);
    expect(pub.unreachable(offline)).toBe(true);
  });

  it('bad bytes from a host that answered are a failure, not an unreachable host', async () => {
    const pub = publishedPacks(
      'https://packs.test',
      served({ 'https://packs.test/taipei/v1.json.gz': new Uint8Array([0x1f, 0x8b, 1, 2, 3]) }),
    );
    const e = await pub.download(entry('v1')).catch(err => err);
    expect(e).toBeInstanceOf(Error);
    expect(pub.unreachable(e)).toBe(false);
  });
});
