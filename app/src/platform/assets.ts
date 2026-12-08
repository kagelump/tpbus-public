// Live Assets: files under public/, at the base path the app is served from (data/asset.ts).
import type { Assets } from '../ports';
import { asset } from '../data/asset';
import { timeoutSignal } from './timeout-signal';

export const liveAssets: Assets = {
  async json<T>(path: string, o: { signal?: AbortSignal } = {}) {
    try {
      const res = await fetch(asset(path), { signal: o.signal });
      return res.ok ? ((await res.json()) as T) : null;
    } catch {
      return null;
    }
  },
};

/** The geo bundles' fetch (services/geo-bundles `GeoBundlesDeps.fetch`): a file under public/, given up on after `timeoutMs`. */
export const liveGeoFetch = (path: string, { timeoutMs }: { timeoutMs: number }): Promise<Response> =>
  fetch(asset(path), { signal: timeoutSignal(timeoutMs) });
