// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { otherStation } from '../src/app/place-data';
import { PlaceSource, PLACES_RETRY_MS } from '../src/app/place-source';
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
});

it('the other word for a train station, only when the query names one', () => {
  expect(otherStation('台北火車站')).toBe('台北車站');
  expect(otherStation('桃園車站')).toBe('桃園火車站');
  expect(otherStation('taipei train station')).toBe('taipei station');
  expect(otherStation('Banqiao Railway Station')).toBe('Banqiao Station');
  for (const q of ['火車站', '車站', 'train station', 'taipei main station', '市政府站', '停車場', '板橋公車站'])
    expect(otherStation(q), q).toBe('');
});
