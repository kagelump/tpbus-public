import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { fetchPlaceFile } from '../src/app/places-fetch';

const BYTES = new Uint8Array([1, 2, 3, 4, 5]);
const ok = (b: Uint8Array, type = 'application/octet-stream') =>
  new Response(b as BodyInit, { status: 200, headers: { 'content-type': type } });

afterEach(() => vi.unstubAllGlobals());

describe('fetchPlaceFile', () => {
  it('inflates a .gz file', async () => {
    const f = vi.fn(async () => ok(new Uint8Array(gzipSync(BYTES))));
    vi.stubGlobal('fetch', f);
    expect(await fetchPlaceFile('https://x/places/', 'a.tar', 'gzip')).toEqual(BYTES);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith('https://x/places/a.tar.gz');
  });
  // Android's asset merger inflates *.gz and drops the suffix: the .gz path 404s, the plain name holds the bytes.
  it('falls back to the plain name when the .gz is missing', async () => {
    const f = vi.fn(async (url: string) => (url.endsWith('.gz') ? new Response('nope', { status: 404 }) : ok(BYTES)));
    vi.stubGlobal('fetch', f);
    expect(await fetchPlaceFile('https://localhost/walk/', 'osm.walk.bin', 'gzip')).toEqual(BYTES);
    expect(f.mock.calls.map(c => c[0])).toEqual(['https://localhost/walk/osm.walk.bin.gz', 'https://localhost/walk/osm.walk.bin']);
  });
  it("falls back when the .gz path answers with the app's index.html", async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith('.gz') ? ok(new TextEncoder().encode('<!doctype html>'), 'text/html') : ok(BYTES),
    );
    vi.stubGlobal('fetch', f);
    expect(await fetchPlaceFile('https://localhost/places/', 'a.tar', 'gzip')).toEqual(BYTES);
  });
  it('fails, not hands on the page, when both names answer with index.html', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(new TextEncoder().encode('<!doctype html>'), 'text/html')),
    );
    await expect(fetchPlaceFile('https://x/', 'a.tar', 'gzip')).rejects.toThrow('a.tar: not found');
  });
  it('still fails when neither name is there', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    await expect(fetchPlaceFile('https://x/', 'a.tar', 'gzip')).rejects.toThrow('a.tar: HTTP 404');
  });
});
