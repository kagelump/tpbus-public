// Hsinchu's and Yunlin's bus sites (feeds `hz`, Hsinchu City, hisatisfy.hccg.gov.tw; `hq`, Hsinchu County, ibus.hsinchu.gov.tw; `yl`,
// Yunlin County, ebus.yunlin.gov.tw): an older build of
// the system behind Taoyuan's site (core/ty-eta), with its own API. One direction per request: `POST /ibusWeb/ibus_gis/getRouteDetails/`
// with `{"routeIds":"HSQ006101_1"}`, the site's id being the county prefix (HSZ, HSQ, YUN), the TDX SubRouteID and `_` + the TDX Direction + 1. The
// answer lists stops under `go` and `back` (each row naming its `routeId`) plus the route's line; its stop rows are the same shape as
// Taoyuan's (`idx`, `stop_id`, a `time` pair, the plate in `bus_here`), so they are read with Taoyuan's codes (tyCode). Each row's stop
// id is TDX's StopID (checked on 2026-12-15 on routes of all three sites), so the service maps rows onto the pattern by stop
// (services/intercity byStop), under the direction's own sub-route. The site gives no bus positions and no clock: the time the answer
// arrived stands in for one (`receivedAt`), so a site whose rows stop changing still ages out (core/kl-eta KlSnapshots holds the clock
// of the last change).
//
// The live direction's `path` is its SubRouteID read as a base-36 number (SubRouteIDs carry letters: `0008A1`), so it keeps the numeric
// `path` every live direction has; `hcRouteId` turns it back into the site's id.
import type { KlDirection, KlRow } from './kl-eta';
import type { LiveFeed } from './intercity';
import { tyCode } from './ty-eta';

/** The site's id prefix of each Hsinchu feed. */
const PREFIX: Partial<Record<LiveFeed, string>> = { hz: 'HSZ', hq: 'HSQ', yl: 'YUN' };
/** A feed on this system (`hz`, `hq`, `yl`). */
export const isHcFeed = (feed: LiveFeed | undefined): boolean => !!feed && feed in PREFIX;
/** A TDX SubRouteID (`006101`, `0008A1`: these sites' SubRouteIDs are 6 characters of 0-9 and A-Z, which the bundle build checks) as a
 *  live direction's `path`. */
export const hcPath = (subRoute: string): number => parseInt(subRoute, 36);
/** The site's route id of a live direction: feed `hq`, path of `006101`, goback 0 → `HSQ006101_1`; path of `0008A2`, goback 1 → `…0008A2_2`. */
export const hcRouteId = (feed: LiveFeed, path: number, goback: 0 | 1): string =>
  `${PREFIX[feed] ?? ''}${path.toString(36).toUpperCase().padStart(6, '0')}_${goback + 1}`;

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * One `getRouteDetails` answer (JSON text or parsed) for the site route `routeId`, as direction `path`, its rows tagged with `subRoute`
 * and its clock the device time it arrived, or null when it is not a usable answer. The stops are the side whose rows name `routeId`;
 * where no row names any route, the first side with any.
 */
export function parseHcDirection(body: unknown, path: number, routeId: string, subRoute: string, receivedAt: number): KlDirection | null {
  let b = body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch {
      return null;
    }
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  const sides = (['go', 'back'] as const).map(k => (Array.isArray(o[k]) ? (o[k] as Record<string, unknown>[]) : []));
  // Rows that name another route are never read as this one: the first side with any stands in only where no row names a route.
  const named = sides.some(s => s.some(r => typeof r?.routeId === 'string'));
  const stops = sides.find(s => s.some(r => r?.routeId === routeId)) ?? (named ? undefined : sides.find(s => s.length > 0));
  if (!stops) return null;
  const rows: KlRow[] = [];
  for (const s of stops) {
    const idx = num(s?.idx);
    if (idx === null || idx < 1 || s.stop_id === undefined || s.stop_id === null) continue;
    if (typeof s.routeId === 'string' && s.routeId !== routeId && stops.some(r => r?.routeId === routeId)) continue;
    const { code, info } = tyCode(s.time);
    const here = Array.isArray(s.bus_here) ? (s.bus_here as Record<string, unknown>[]) : [];
    const plate = typeof here[0]?.car_no === 'string' && here[0].car_no.includes('-') ? here[0].car_no.trim() : null;
    rows.push({ seq: idx - 1, stopId: String(s.stop_id), code, info, plate, subRoute });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.seq - b.seq);
  return { path, serverTime: receivedAt, rows, buses: [] };
}
