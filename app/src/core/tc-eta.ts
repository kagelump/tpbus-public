// Taichung's bus site (citybus.taichung.gov.tw, feed `tc`): its GraphQL API (`POST /ebus/graphql`). One `route(xno)` request answers
// both directions (`estimateTimes` per stop and `buses`); the service holds each direction on its own, so a route with both directions
// in view is asked twice per reuse window (services/intercity REUSE_MS). Each answer is read into the same shape as a Keelung eBus
// direction (core/kl-eta) so the intercity service holds, ages and maps it the same way. Rows keep the answer's order (route 300 lists
// each direction's stops in TDX order; `estimateTimes` carries no order field).
//
// The site's route `xno` is the TDX RouteID (395 of its 397 routes, 2026-12-15) and a stop's `sid` is the TDX StopID; `goBack` 1 is
// TDX Direction 0 and 2 is Direction 1. So a live direction is the RouteID and `goback`, and its rows map onto the pattern by stop
// (services/intercity byStop) under the direction's own sub-route. A stop's `etas` list the buses coming, each `etaTime` in minutes
// (0: at or arriving). With none coming the row reads as not departed: with `comeTime` as its time when that is still ahead (the site
// leaves the time of a bus already gone on stops behind it: 20:40 at 21:00 on route 300), else without one, so the timetable says when.
// A day without service reads as not today, and a suspended stop has no time. The site sends no clock: the time the answer arrived stands
// in for one, so a site whose rows stop changing still ages out (KlSnapshots holds the clock of the last change). `buses` give each
// bus's GPS fix and its epoch time.
import type { KlBus, KlDirection, KlRow } from './kl-eta';
import { clockTimeNear } from './intercity-schedule';

/** The GraphQL request for one route's live rows and buses (`xno` is the TDX RouteID, a whole number). */
export const tcQuery = (xno: number) => ({
  query:
    `{route(xno:${Math.trunc(xno)},lang:"zh"){estimateTimes{edges{node{sid goBack comeTime isOperationDay isSuspended ` +
    `etas{etaTime busId}}}}buses{edges{goBack node{id lat lon dataTime}}}}}`,
});
/** A bus whose GPS fix is older than this when the answer arrives is left off. */
export const TC_GPS_MAX_AGE_S = 120;

const CLOCK = /^\d{1,2}:\d{2}$/;

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const edges = (v: unknown): Record<string, unknown>[] => {
  const e = v && typeof v === 'object' ? (v as Record<string, unknown>).edges : null;
  return Array.isArray(e) ? (e as Record<string, unknown>[]) : [];
};

/** A stop row's code and text at `now`: the soonest bus in seconds, else not departed (with its scheduled time while that is ahead),
 *  not today, or no time. */
export function tcCode(n: Record<string, unknown>, now: number): { code: number | null; info: string; plate: string | null } {
  const etas = (Array.isArray(n.etas) ? (n.etas as Record<string, unknown>[]) : [])
    .map(e => ({ min: num(e?.etaTime), bus: typeof e?.busId === 'string' ? e.busId.trim() : '' }))
    .filter((e): e is { min: number; bus: string } => e.min !== null && e.min >= 0)
    .sort((a, b) => a.min - b.min);
  const come = typeof n.comeTime === 'string' ? n.comeTime.trim() : '';
  if (n.isSuspended === true) return { code: null, info: '', plate: null };
  if (etas.length) {
    const e = etas[0]!;
    return { code: e.min * 60, info: '', plate: e.min === 0 && e.bus.includes('-') ? e.bus : null };
  }
  if (n.isOperationDay === false) return { code: -4, info: '', plate: null };
  const at = CLOCK.test(come) ? clockTimeNear(come, now) : null;
  return { code: -1, info: at !== null && at >= now ? come : '', plate: null };
}

/**
 * One `route(xno)` answer (JSON text or parsed) as direction `goback` of route `path`, its rows tagged with `subRoute` and its clock the
 * device time it arrived, or null when it is not a usable answer.
 */
export function parseTcDirection(body: unknown, path: number, goback: 0 | 1, subRoute: string, receivedAt: number): KlDirection | null {
  let b = body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch {
      return null;
    }
  }
  const data = b && typeof b === 'object' ? (b as Record<string, unknown>).data : null;
  const route = data && typeof data === 'object' ? (data as Record<string, unknown>).route : null;
  if (!route || typeof route !== 'object') return null;
  const r = route as Record<string, unknown>;
  const side = goback + 1;
  const rows: KlRow[] = [];
  for (const e of edges(r.estimateTimes)) {
    const n = e?.node as Record<string, unknown> | undefined;
    if (!n || num(n.goBack) !== side || n.sid === undefined || n.sid === null) continue;
    const { code, info, plate } = tcCode(n, receivedAt);
    rows.push({ seq: rows.length, stopId: String(n.sid), code, info, plate, subRoute });
  }
  if (!rows.length) return null;
  const buses: KlBus[] = [];
  for (const e of edges(r.buses)) {
    const n = e?.node as Record<string, unknown> | undefined;
    if (!n || num(e.goBack) !== side) continue;
    const lat = num(n.lat),
      lon = num(n.lon),
      at = num(n.dataTime);
    if (lat === null || lon === null || !lat || !lon || at === null) continue;
    const age = receivedAt / 1000 - (at < 1e12 ? at : at / 1000);
    if (age > TC_GPS_MAX_AGE_S) continue; // a stale fix is hidden
    buses.push({ plate: typeof n.id === 'string' ? n.id.trim() : '', lat, lon, stopId: '', seq: null, subRoute });
  }
  return { path, serverTime: receivedAt, rows, buses };
}
