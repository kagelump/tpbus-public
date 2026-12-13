// Taoyuan's bus site (tao.ibus.lhy.com.tw, feed `ty`): one route direction per request (`POST /ibusWeb/api/routeLive/` with
// `{"routeIds":"LHY<n>","withShape":false}`), read into the same shape as a Keelung eBus direction (core/kl-eta) so the intercity
// service holds, ages and maps it the same way.
//
// A stop row's `time` is a pair (Chinese, English) that is one of: a live countdown ("7分"), an arrival status ("進站中", "即將進站"), a
// clock time ("18:40": the next scheduled departure where no bus is placed yet), or a status ("尚未發車", "末班已過", "今日未營運",
// "暫時失聯", "路線偏離"). A clock time is that stop's own time (route 188 on 2026-12-13: 18:40, 18:42, 18:43 … down the stops ahead
// of any bus). They become the Taipei EstimateTime codes the intercity rows use: seconds for a countdown, -1 not departed
// (with the clock time in `info` when there is one), -3 service over, -4 not today, null where the site has lost the bus. Rows are in
// the site's stop order (`idx`, from 1); a loop lists its shared stop twice. Each row's stop id is TDX's StopID (all 674 directions
// matched on 2026-12-13), so the service maps them onto the pattern by stop (services/intercity byStop), under the direction's own
// sub-route, which the caller passes in (the site names none).
//
// The site's `server_time` is Taipei local time without an offset; `vehicles` has each running bus with its GPS time and age.
import type { KlBus, KlDirection, KlRow } from './kl-eta';

/** The site's route id for a `ty` live direction's number: 1881 → `LHY1881`. */
export const tyRouteId = (n: number): string => `LHY${n}`;

/** Seconds counted for "arriving soon": the site says it a minute or two out; one minute reads as "1 min" then "arriving". */
export const TY_SOON_S = 60;
/** A bus whose GPS fix is older than this is left off (the site still lists it). */
export const TY_GPS_MAX_AGE_S = 120;

const CLOCK = /^\d{1,2}:\d{2}$/;
const MINUTES = /^(\d{1,3})\s*分/;

/** A row's code and text from the site's `time` pair. */
export function tyCode(time: unknown): { code: number | null; info: string } {
  const zh = Array.isArray(time) && typeof time[0] === 'string' ? time[0].trim() : typeof time === 'string' ? time.trim() : '';
  const m = MINUTES.exec(zh);
  if (m) return { code: Number(m[1]) * 60, info: zh };
  if (zh === '進站中') return { code: 0, info: zh };
  if (zh === '即將進站') return { code: TY_SOON_S, info: zh };
  if (CLOCK.test(zh) || zh === '尚未發車') return { code: -1, info: zh };
  if (zh === '末班已過' || zh === '末班駛離') return { code: -3, info: zh };
  if (zh === '今日未營運') return { code: -4, info: zh };
  return { code: null, info: zh }; // 暫時失聯, 路線偏離, or text not seen yet: no time
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The site's clock (`server_time`, Taipei local time when it carries no offset) in ms epoch, or null. */
export function tyServerTime(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : null; // epoch seconds or ms
  if (typeof v !== 'string' || !v.trim()) return null;
  let s = v.trim().replace(' ', 'T');
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s += '+08:00';
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/**
 * One `routeLive` answer (JSON text or parsed) for direction number `path`, its rows tagged with `subRoute` (the pattern's sub-route this
 * direction is), or null when it is not a usable answer.
 */
export function parseTyDirection(body: unknown, path: number, subRoute: string): KlDirection | null {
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
  if (typeof o.error === 'string') return null;
  // One direction per id: its stops are under `go` or `back` (the first that has any), and its buses under the same key.
  const side = (['go', 'back'] as const).find(k => Array.isArray(o[k]) && (o[k] as unknown[]).length > 0);
  if (!side) return null;
  const stops = o[side] as Record<string, unknown>[];
  const rows: KlRow[] = [];
  for (const s of stops) {
    const idx = num(s?.idx);
    if (idx === null || idx < 1 || s.stop_id === undefined || s.stop_id === null) continue;
    const { code, info } = tyCode(s.time);
    const here = Array.isArray(s.bus_here) ? (s.bus_here as Record<string, unknown>[]) : [];
    const plate = typeof here[0]?.car_no === 'string' && here[0].car_no.includes('-') ? here[0].car_no.trim() : null;
    rows.push({ seq: idx - 1, stopId: String(s.stop_id), code, info, plate, subRoute });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.seq - b.seq);
  const buses: KlBus[] = [];
  const v = o.vehicles && typeof o.vehicles === 'object' ? (o.vehicles as Record<string, unknown>) : {};
  {
    const list = v[side];
    for (const x of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
      const lat = num(x?.lat),
        lon = num(x?.lon),
        age = num(x?.posAgeS);
      // a fix of unknown age counts as stale (a stale bus is hidden)
      if (lat === null || lon === null || !lat || !lon || age === null || age < 0 || age > TY_GPS_MAX_AGE_S) continue;
      const after = num(x.afterIdx);
      const at = after === null ? undefined : rows.find(r => r.seq === after - 1);
      buses.push({
        plate: typeof x.plate === 'string' ? x.plate.trim() : '',
        lat,
        lon,
        stopId: at?.stopId ?? '',
        seq: at ? at.seq : null,
        subRoute,
      });
    }
  }
  return { path, serverTime: tyServerTime(o.server_time), rows, buses };
}
