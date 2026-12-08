// The pack host (step 4.4a, services/static-packs): a manifest and the region packs `scripts/build-packs.mjs` writes, read from a base
// URL. `<base>/manifest.json` lists each region's newest pack (`{ region, version: sha256 of the file, builtAt, path }`); a pack is
// gzip JSON at `<base>/<path>`. The worker uses it only when config.ts `PACKS_BASE` names a host (none publishes packs yet).
import type { PackManifest, PackManifestEntry } from '../core/packs';
import type { PackPublisher } from '../services/static-packs';
import { anySignal } from './gunzip';
import { timeoutSignal } from '../platform/timeout-signal';

export class PackHttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} ${url}`);
    this.name = 'PackHttpError';
  }
}

/** The manifest's timeout; a pack's download has the check's own (data-core's REFRESH_TIMEOUT_MS). */
export const PACK_MANIFEST_TIMEOUT_MS = 20_000;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return gz
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(bytes);
}

export function publishedPacks(base: string, fetchImpl: typeof fetch = (u, i) => fetch(u, i)): PackPublisher {
  const root = base.replace(/\/$/, '');
  const get = async (url: string, signal?: AbortSignal) => {
    const res = await fetchImpl(url, { signal, cache: 'no-cache' });
    if (!res.ok) throw new PackHttpError(res.status, url);
    return new Uint8Array(await res.arrayBuffer());
  };
  return {
    async manifest(signal) {
      const timeout = timeoutSignal(PACK_MANIFEST_TIMEOUT_MS);
      const both = signal ? anySignal([signal, timeout]) : { signal: timeout, dispose: () => {} };
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = await get(`${root}/manifest.json`, both.signal);
      } finally {
        both.dispose();
      }
      const m = JSON.parse(await inflate(bytes)) as PackManifest;
      if (m?.format !== 1 || !Array.isArray(m.packs)) throw new Error('not a pack manifest');
      return m;
    },
    async download(entry: PackManifestEntry, signal) {
      const bytes = await get(`${root}/${entry.path.replace(/^\//, '')}`, signal);
      const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes));
      return { file: JSON.parse(await inflate(bytes)), sha256 };
    },
    // A fetch that never got an answer (offline, DNS, CORS, a timeout) rejects with a TypeError or an abort; an HTTP status is an answer.
    unreachable: e => e instanceof TypeError || (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')),
  };
}
