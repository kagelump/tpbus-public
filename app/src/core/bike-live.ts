// Live YouBike counts (contract §20 `bikeCounts`): the proxy's compact answer or Taipei's own feed, read into one table, and the slice
// of it the map is sent (the stations near the camera, fresh ones only). Pure: features/bikes/live.ts fetches and polls.
import { tr, type Lang } from './i18n';
import type { BikeCountsState } from '../renderer-api';
import type { BikeStation } from './bike-stations';

/** A station's live state: bikes to rent, free docks, out of service, and when the station itself reported (ms since epoch). */
export interface BikeLiveCount {
  bikes: number;
  docks: number;
  off: boolean;
  at: number;
}
/** Live counts by catalog id (`TPE500101001`). */
export type BikeLiveTable = ReadonlyMap<string, BikeLiveCount>;

/** renderer-api `BikeTone` (a type-only import keeps the contract module out of this one). */
const TONE = { normal: 0, empty: 1, off: 2 } as const;

/**
 * A count older than this is not shown: the badge goes back to plain, which never means live. Longer than the direct feed's fallback
 * interval (5 min) plus the feed's own lag (1-2 min), so counts do not blink out while the proxy is down; the label says how old.
 */
export const BIKE_LIVE_MAX_AGE_MS = 8 * 60_000;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(999, Math.round(v))) : 0);

/** The proxy's `{t, tpe: {ids, b, d, off, age}}` (private proxy/src/youbike.ts); null when it is not that. */
export function readProxyCounts(v: unknown): BikeLiveTable | null {
  const o = v as { t?: unknown; tpe?: { ids?: unknown; b?: unknown; d?: unknown; off?: unknown; age?: unknown } } | null;
  const c = o?.tpe;
  if (!o || typeof o.t !== 'number' || !c || !Array.isArray(c.ids) || !Array.isArray(c.b) || !Array.isArray(c.d)) return null;
  const b = c.b as unknown[],
    d = c.d as unknown[],
    off = Array.isArray(c.off) ? c.off : [],
    age = Array.isArray(c.age) ? c.age : [];
  const out = new Map<string, BikeLiveCount>();
  c.ids.forEach((sno, i) => {
    if (typeof sno !== 'string') return;
    out.set(`TPE${sno}`, { bikes: num(b[i]), docks: num(d[i]), off: off[i] === 1, at: (o.t as number) - num(age[i]) * 60_000 });
  });
  return out.size ? out : null;
}

/** Taipei's own feed (`youbike_immediate.json`, an array of stations); null when it is not that. */
export function readTaipeiFeed(v: unknown): BikeLiveTable | null {
  if (!Array.isArray(v)) return null;
  const out = new Map<string, BikeLiveCount>();
  for (const r of v as {
    sno?: unknown;
    act?: unknown;
    mday?: unknown;
    available_rent_bikes?: unknown;
    available_return_bikes?: unknown;
  }[]) {
    if (!r || typeof r.sno !== 'string') continue;
    const at = typeof r.mday === 'string' ? Date.parse(r.mday.replace(' ', 'T') + '+08:00') : NaN;
    out.set(`TPE${r.sno}`, {
      bikes: num(r.available_rent_bikes),
      docks: num(r.available_return_bikes),
      off: String(r.act) !== '1',
      at: Number.isFinite(at) ? at : 0,
    });
  }
  return out.size ? out : null;
}

/** A station's live count if it is fresh enough to show. */
export function freshCount(live: BikeLiveTable | null, id: string, now: number): BikeLiveCount | null {
  const c = live?.get(id);
  return c && now - c.at <= BIKE_LIVE_MAX_AGE_MS ? c : null;
}

/** Metres between two points (equirectangular; fine at a few kilometres). */
function metres(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const k = Math.PI / 180,
    x = (bLon - aLon) * k * Math.cos(((aLat + bLat) / 2) * k),
    y = (bLat - aLat) * k;
  return Math.hypot(x, y) * 6_371_000;
}

/**
 * The counts the map is sent: fresh ones for the stations within `radiusM` of `center`, in a tone (out of service, empty, normal). A
 * station left out keeps the plain badge.
 */
export function countsNear(
  stations: readonly BikeStation[],
  live: BikeLiveTable | null,
  center: readonly [number, number],
  radiusM: number,
  now: number,
): BikeCountsState {
  const ids: string[] = [],
    n: number[] = [],
    tone: number[] = [];
  if (!live) return { ids, n, tone };
  for (const s of stations) {
    if (metres(center[0], center[1], s.lon, s.lat) > radiusM) continue;
    const c = freshCount(live, s.id, now);
    if (!c) continue;
    ids.push(s.id);
    n.push(c.bikes);
    tone.push(c.off ? TONE.off : c.bikes === 0 ? TONE.empty : TONE.normal);
  }
  return { ids, n, tone };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The label's second line with a live count: bikes to rent and free docks (or out of service), and how old once that is 2 min or
 *  more (a fresher count needs no age: it is the normal case, and the label stays short). `spoken`: for a screen reader, with commas and
 *  whole words instead of the "·" separators, and always the age. */
export function liveLine(c: BikeLiveCount, lang: Lang, now: number, spoken = false): string {
  const mins = Math.max(0, Math.floor((now - c.at) / 60_000));
  const sep = spoken ? tr(lang, '，', ', ') : ' · ';
  const age =
    mins < 1
      ? tr(lang, '剛剛', 'just now')
      : tr(lang, `${mins} 分鐘前`, spoken ? `${plural(mins, 'minute', 'minutes')} ago` : `${mins} min ago`);
  const parts = c.off
    ? [tr(lang, '暫停營運', 'Out of service')]
    : [
        tr(lang, `${c.bikes} 輛可借`, plural(c.bikes, 'bike', 'bikes')),
        tr(lang, `${c.docks} 個空位`, plural(c.docks, 'free dock', 'free docks')),
      ];
  if (spoken || mins >= 2) parts.push(age);
  return parts.join(sep);
}
