// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findStation, otherStation, PlaceData } from '../src/app/place-data';
import { PlaceSource, PLACES_RETRY_MS, RETRY_SHOWN_MS } from '../src/app/place-source';
import type { PlaceHit } from '../src/core/places/place-search';
import { buildPlaces, packPlaces, unpackPlaces, type WirePlaces } from '../src/core/places/transfer';

const file = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/places', name)));
const LIE = { layer: 'osm', region: 'LIE', tar: file('osm.LIE.addresses.tar') } as const;
const wire = async (addresses: Parameters<typeof buildPlaces>[0]['addresses'] = [LIE]): Promise<WirePlaces> =>
  packPlaces(
    await buildPlaces({
      addresses,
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
        void gate.then(() => wire()).then(w => this.onmessage?.({ data: { wire: w } }));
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
    expect(search()[0]).toMatchObject({ pending: true, numbers: 'failed' });
    expect(await data.refine(address, 8)).toBe(false);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(onFailed).toHaveBeenCalledTimes(1);
    later(PLACES_RETRY_MS);
    expect(search()[0]!.numbers).toBe('loading');
    await data.refine(address, 8);
    expect(fetched).toHaveBeenCalledTimes(2);
    data.retry();
    expect(search()[0]!.numbers).toBe('loading');
    fetched.mockImplementation(async () => gzipFile());
    expect(await data.refine(address, 8)).toBe(true);
    expect(search().some(r => r.pending)).toBe(false);
  });

  it('still loads another county\u2019s after one county\u2019s failed', async () => {
    const TPE = { layer: 'gov', region: 'TPE', tar: file('synthetic-gov.addresses.tar') } as const;
    const data = new PlaceData(
      await wire([LIE, TPE]),
      'http://x/places/',
      () => {},
      () => 0,
    );
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).includes('LIE')) throw new TypeError('offline');
      return new Response(TPE.tar as BodyInit);
    });
    data.search(address, 'zh-Hant', null, 8);
    await data.refine(address, 8);
    const other = '重慶南路一段122號';
    const before = data.search(other, 'zh-Hant', null, 8)[0]!;
    expect(before.pending).toBe(true);
    expect(before.numbers).toBe('loading');
    expect(await data.refine(other, 8)).toBe(true);
    expect(data.search(other, 'zh-Hant', null, 8).some(r => r.pending)).toBe(false);
    expect(data.search(address, 'zh-Hant', null, 8)[0]!.numbers).toBe('failed');
  });

  it('stops after one round when several counties fail slowly', async () => {
    let now = 0;
    const amb = (layer: 'osm' | 'gov', region: string) => ({ layer, region, tar: file(`ambiguous.${layer}.${region}.addresses.tar`) });
    const data = new PlaceData(
      await wire([amb('osm', 'CHA'), amb('osm', 'NWT'), amb('gov', 'NWT')]),
      'http://x/places/',
      () => {},
      () => now,
    );
    const fetched = vi.fn(async (): Promise<Response> => {
      now += PLACES_RETRY_MS; // each takes as long to fail as the wait before the next try
      throw new TypeError('timed out');
    });
    vi.stubGlobal('fetch', fetched);
    const q = '中正路100號';
    data.search(q, 'zh-Hant', null, 8);
    expect(await data.refine(q, 8)).toBe(true);
    const asked = fetched.mock.calls.length;
    expect(asked).toBeGreaterThan(1);
    expect(data.search(q, 'zh-Hant', null, 8).every(r => r.numbers === 'failed')).toBe(true);
    expect(await data.refine(q, 8)).toBe(false);
    expect(fetched).toHaveBeenCalledTimes(asked);
  });

  it('says so when a nearer county failed, though every row shown is another county\u2019s, and brings it back on a retry', async () => {
    const amb = (region: string) => ({ layer: 'osm' as const, region, tar: file(`ambiguous.osm.${region}.addresses.tar`) });
    const [cha, nwt] = [amb('CHA'), amb('NWT')];
    const data = new PlaceData(
      await wire([cha, nwt]),
      'http://x/places/',
      () => {},
      () => 0,
    );
    let offline = true;
    vi.stubGlobal('fetch', async (url: string) => {
      if (offline && String(url).includes('NWT')) throw new TypeError('offline');
      return new Response((String(url).includes('NWT') ? nwt : cha).tar as BodyInit);
    });
    const q = '中正路100號';
    const rows = () => data.search(q, 'zh-Hant', { lat: 25.0143, lon: 121.4672 }, 1); // in 板橋
    rows();
    await data.refine(q, 1);
    expect(rows()).toMatchObject([{ pending: false, numbers: 'failed' }]);
    expect(rows()[0]!.sub).toContain('員林');
    data.retry();
    expect(rows()).toMatchObject([{ pending: false, numbers: 'loading' }]);
    offline = false;
    expect(await data.refine(q, 1)).toBe(true);
    expect(rows()[0]!.sub).not.toContain('員林');
    expect(rows()[0]!.numbers).toBeUndefined();
  });

  it('neither loads nor complains about a source that could not place an exact address better', async () => {
    const tpe = (layer: 'osm' | 'gov', tar: string) => ({ layer, region: 'TPE', tar: file(tar) });
    const [gov, osm] = [tpe('gov', 'synthetic-gov.addresses.tar'), tpe('osm', 'synthetic.addresses.tar')];
    const data = new PlaceData(
      await wire([gov, osm]),
      'http://x/places/',
      () => {},
      () => 0,
    );
    const fetched = vi.fn(async (url: string) => {
      if (String(url).includes('osm')) throw new TypeError('offline');
      return new Response(gov.tar as BodyInit);
    });
    vi.stubGlobal('fetch', fetched);
    const q = '重慶南路一段122號';
    data.search(q, 'zh-Hant', null, 8);
    await data.refine(q, 8);
    const [row] = data.search(q, 'zh-Hant', null, 8);
    expect(row).toMatchObject({ pending: false, approx: false });
    expect(row!.numbers).toBeUndefined();
    const asked = fetched.mock.calls.length;
    data.retry();
    expect(await data.refine(q, 8)).toBe(false);
    expect(fetched).toHaveBeenCalledTimes(asked);
  });
});

describe('a train station asked for by either word', () => {
  it('gives the other words, only when the query names one', () => {
    expect(otherStation('台北火車站')).toEqual(['台北車站']);
    expect(otherStation('桃園車站')).toEqual(['桃園火車站']);
    expect(otherStation('taipei train station')).toEqual(['taipei Station', 'taipei Railway Station']);
    expect(otherStation('banqiao rail sta.')).toEqual(['banqiao Station', 'banqiao Railway Station', 'banqiao Train Station']);
    expect(otherStation('wudu station')).toEqual(['wudu Railway Station', 'wudu Train Station']);
    for (const q of ['火車站', '車站', 'train station', 'station', '市政府站', '停車場', '板橋公車站', 'costa'])
      expect(otherStation(q), q).toEqual([]);
  });

  it('puts places wholly named by either word first, then those of the words typed', () => {
    const hit = (id: string, match: number) => ({ kind: 'poi', id, match }) as unknown as PlaceHit;
    const by: Record<string, PlaceHit[]> = {
      台北車站: [hit('station', 0), hit('mall', 2)],
      台北火車站: [hit('station-2', 0), hit('locker', 1), hit('mall', 2)],
    };
    const find = (q: string) => by[q] ?? [];
    expect(findStation('台北車站', 8, find).map(h => (h as { id: string }).id)).toEqual(['station', 'station-2', 'mall', 'locker']);
    expect(findStation('台北車站', 2, find)).toHaveLength(2);
    expect(findStation('市政府', 8, () => [hit('x', 1)])).toHaveLength(1);
  });

  it('is how the place data is searched', async () => {
    const data = new PlaceData(await wire(), 'places/', () => {});
    const pois = (data as unknown as { places: { index: { pois: { name: { text: string } } } } }).places.index.pois.name;
    expect(pois.text.length).toBeGreaterThan(0);
    const seen: string[] = [];
    const spy = vi.spyOn(await import('../src/core/places/place-search'), 'searchPlaces').mockImplementation((_, q) => (seen.push(q), []));
    data.search('台北車站', 'zh-Hant', null, 8);
    spy.mockRestore();
    expect(seen).toEqual(['台北車站', '台北火車站']);
  });
});
