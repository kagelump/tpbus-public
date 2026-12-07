import { nowMs, tlog } from '../perf';
import type { CrossingFeature } from '../core/street';
import { asset } from './asset';
export interface CrossingBundle {
  license: string;
  snapshot: string;
  stripeWidthM: number;
  features: CrossingFeature[];
}
let bundle: Promise<CrossingBundle | null> | null = null;
/** Lazy, cached; failure means "draw nothing". */
export function loadCrossings(): Promise<CrossingBundle | null> {
  return (bundle ??= (() => {
    const t0 = nowMs();
    return fetch(asset('/geo/crossings.json'), { signal: AbortSignal.timeout(15_000) }).then(async r => {
      const th = nowMs();
      if (!r.ok) return null;
      const tx = await r.text(),
        tb = nowMs(),
        j = JSON.parse(tx);
      tlog('fetch geo/crossings', t0, {
        ttfb: Math.round(th - t0),
        body: Math.round(tb - th),
        parse: Math.round(nowMs() - tb),
        kb: Math.round(tx.length / 1024),
      });
      return j;
    });
  })().catch(() => null));
}
/** Marked crossings whose polyline has a vertex within `radiusDeg` (~130 m) of the place's bounding box. */
export async function crossingsNear(pts: { lon: number; lat: number }[], marginM = 130): Promise<CrossingFeature[]> {
  const b = await loadCrossings();
  if (!b || !pts.length) return [];
  const dLat = marginM / 111195,
    dLon = marginM / (111195 * Math.cos((25.04 * Math.PI) / 180)),
    w = Math.min(...pts.map(p => p.lon)) - dLon,
    e = Math.max(...pts.map(p => p.lon)) + dLon,
    s = Math.min(...pts.map(p => p.lat)) - dLat,
    n = Math.max(...pts.map(p => p.lat)) + dLat;
  return b.features.filter(f => f.coords.some(([x, y]) => x >= w && x <= e && y >= s && y <= n));
}
