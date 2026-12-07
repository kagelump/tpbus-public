// Live Assets: files under public/, at the base path the app is served from (data/asset.ts).
import type { Assets } from '../ports';
import { asset } from '../data/asset';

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
