// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaceData } from '../src/app/place-data';
import { PlaceSource, PLACES_RETRY_MS, RETRY_SHOWN_MS } from '../src/app/place-source';
import { buildPlaces, packPlaces, unpackPlaces, type WirePlaces } from '../src/core/places/transfer';

const file = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/places', name)));
const wire = async (): Promise<WirePlaces> =>
  packPlaces(
    await buildPlaces({
      addresses: [{ layer: 'osm', region: 'LIE', tar: file('osm.LIE.addresses.tar') }],
      pois: [file('osm.LIE.pois.tar')],
      admin: () => file('osm.admin.tar'),
    }),
  ).wire;

/** The places worker, answering with the fixture's tables once `release` is called. */
let release: () => void;
let workers = 0;
beforeEach(() => {
  workers = 0;
  const gate = new Promise<void>(r => (release = r));
  vi.stubGlobal(
    'Worker',
    class {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      constructor() {
        workers++;
      }
      postMessage() {
        void gate.then(wire).then(w => this.onmessage?.({ data: { wire: w } }));
      }
      terminate() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ files: {} }) })),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const chunk = () => import('../src/app/place-data');

describe('place source', () => {
  it('loads its code and its data together at the first place search, once', async () => {
    const importChunk = vi.fn(chunk);
    const changed = vi.fn();
    const src = new PlaceSource({ base: 'places/', changed }, importChunk);
    expect(src.state).toBe('idle');
    expect(importChunk).not.toHaveBeenCalled();
    expect(src.search('連江', 'zh-Hant', null)).toEqual([]);
    expect(src.district(26.15, 119.93, 'zh-Hant')).toBe('');
    expect(await src.refine('連江')).toBe(false);

    const first = src.ensure();
    // the code does not wait for the data, nor the data for the code
    expect(importChunk).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(src.state).toBe('loading');
    expect(src.ensure()).toBe(first);
    release();
    await first;
    expect(src.state).toBe('ready');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(workers).toBe(1);

    const name = unpackPlaces(await wire())
      .index.pois.name.text.split('\n')
      .find(n => n.length > 2)!;
    const [row] = src.search(name, 'zh-Hant', { lat: 26.15, lon: 119.93 });
    expect(row).toMatchObject({ kind: 'poi', name });
    expect(row!.distM).toBeGreaterThan(0);
    expect(row!.sub).toContain(src.district(row!.lat, row!.lon, 'zh-Hant'));
  });

  it('shows a failed load as failed, then lets a later search try again', async () => {
    let now = 0;
    const importChunk = vi.fn(chunk).mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
    const changed = vi.fn();
    const src = new PlaceSource({ base: 'places/', changed }, importChunk, () => now);
    src.onFailed = vi.fn();
    release();
    await src.ensure();
    expect(src.state).toBe('failed'); // not 'idle': the redraw `changed` asks for must not start another load
    expect(changed).toHaveBeenCalledTimes(1);
    expect(src.onFailed).toHaveBeenCalledTimes(1);

    now = PLACES_RETRY_MS - 1;
    expect(src.state).toBe('failed');
    now = PLACES_RETRY_MS;
    expect(src.state).toBe('idle');
    await src.ensure();
    expect(src.state).toBe('ready');
    expect(importChunk).toHaveBeenCalledTimes(2);
  });

  it('loads again at once when the rider asks, and says it is loading for a moment', async () => {
    vi.useFakeTimers();
    try {
      const importChunk = vi.fn(chunk).mockRejectedValue(new TypeError('offline'));
      const src = new PlaceSource({ base: 'places/', changed: () => {} }, importChunk, () => 5);
      src.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(src.state).toBe('failed');
      src.retry();
      await vi.advanceTimersByTimeAsync(RETRY_SHOWN_MS - 1);
      expect(src.state).toBe('loading');
      await vi.advanceTimersByTimeAsync(1);
      expect(src.state).toBe('failed');
      expect(importChunk).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('house numbers', () => {
  const setup = async () => {
    let now = 0;
    const onFailed = vi.fn();
    const data = new PlaceData(await wire(), 'http://x/places/', onFailed, () => now);
    return { data, onFailed, search: () => data.search(address, 'zh-Hant', null, 8), later: (ms: number) => (now += ms) };
  };
  let address = '';
  beforeEach(async () => {
    const { index } = unpackPlaces(await wire());
    address = `${index.addresses.streets.names.text.split('\n')[0]!}1號`;
  });
  const gzipFile = () => new Response(file('osm.LIE.addresses.tar') as BodyInit);

  it('says nothing of the number while they load', async () => {
    const { data, search } = await setup();
    const [row] = search();
    expect(row).toMatchObject({ pending: true });
    expect(row!.sub).toBe(row!.area);
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>(r => (answer = r)));
    const first = data.refine(address, 8);
    const second = data.refine(address, 8); // typed on while they load: hears of the same load
    answer(gzipFile());
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(search().some(r => r.pending)).toBe(false);
  });

  it('says they failed, does not ask again at each redraw, and asks again when told to or later', async () => {
    const { data, search, onFailed, later } = await setup();
    const fetched = vi.fn(async (): Promise<Response> => Promise.reject(new TypeError('offline')));
    vi.stubGlobal('fetch', fetched);
    search();
    expect(await data.refine(address, 8)).toBe(true); // redraw: the row says so
    expect(search()[0]).toMatchObject({ pending: true, failed: true });
    expect(await data.refine(address, 8)).toBe(false);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(onFailed).toHaveBeenCalledTimes(1);
    later(PLACES_RETRY_MS);
    expect(search()[0]!.failed).toBeUndefined();
    await data.refine(address, 8);
    expect(fetched).toHaveBeenCalledTimes(2);
    data.retry();
    expect(search()[0]!.failed).toBeUndefined();
    fetched.mockImplementation(async () => gzipFile());
    expect(await data.refine(address, 8)).toBe(true);
    expect(search().some(r => r.pending)).toBe(false);
  });
});
