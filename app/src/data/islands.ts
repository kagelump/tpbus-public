import { nowMs, tlog } from '../perf';
import type { PlatformFeature } from '../core/islands';
import { asset } from './asset';
export interface Bundle {
  license: string;
  snapshot: string;
  source?: string;
  sha256?: string;
  drawWidthM: number;
  features: PlatformFeature[];
  stats?: { matchedLocations: number; boardingLocations: number; matchedPct: number };
}
let bundle: Promise<Bundle | null> | null = null;
/** Lazy, cached; failure means "draw nothing", never an error for the user. */
export function loadPlatforms(): Promise<Bundle | null> {
  return (bundle ??= (() => {
    const t0 = nowMs();
    return fetch(asset('/geo/bus-platforms.json'), { signal: AbortSignal.timeout(15_000) }).then(async r => {
      const th = nowMs();
      if (!r.ok) return null;
      const tx = await r.text(),
        tb = nowMs(),
        j = JSON.parse(tx);
      tlog('fetch geo/bus-platforms', t0, {
        ttfb: Math.round(th - t0),
        body: Math.round(tb - th),
        parse: Math.round(nowMs() - tb),
        kb: Math.round(tx.length / 1024),
      });
      return j;
    });
  })().catch(() => null));
}
export async function platformsFor(locationIds: string[]): Promise<PlatformFeature[]> {
  const b = await loadPlatforms();
  if (!b) return [];
  const want = new Set(locationIds);
  return b.features.filter(f => f.locs.some(l => want.has(l)));
}
