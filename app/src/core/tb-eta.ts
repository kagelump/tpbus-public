// TaiwanBus (www.taiwanbus.tw, the Highway Bureau's bus site, feed `tb`): the county city buses it carries (Yilan, Hualien, Taitung,
// Penghu, Chiayi City and County, Miaoli, Nantou, Changhua, Pingtung) alongside the coaches. One direction per request:
// `GET /eBUSPage/Query/ws/getRData.ashx?type=4&key=<direction>`, the direction key being the TDX City SubRouteID (`098101`: the site's
// route number and 1 or 2). The answer's `data` lists the stops in order (`idx` from 1, which is the TDX StopSequence) with `sid` the
// TDX StopID, so rows map onto the pattern by stop (services/intercity byStop) under the direction's own sub-route; `time` is the site's
// Taipei wall clock (no date).
//
// A row's `ptime` is one of: a countdown ("5分"), an arrival status ("進站中", "即將進站"), a clock time ("22:41", or "22:40發車" at a
// terminal: the next scheduled departure where no bus is placed yet), or a status ("尚未發車", "末班車駛離", "今日未營運"). They become
// the codes the intercity rows use, read like Taoyuan's (core/ty-eta). `car` names the bus coming to a stop; it counts as the bus at
// the stop only on 進站中.
//
// The site blocks an address that asks about 45 times a minute, so it is only ever asked from each device (no shared proxy), one
// direction per request, under a per-device budget that one site-wide failure pauses (services/intercity FEED_LIMITS).
import type { KlDirection, KlRow } from './kl-eta';
import { TY_SOON_S } from './ty-eta';

/** A TDX SubRouteID (6 characters of 0-9 and A-Z, which the bundle build checks) as a live direction's `path`, and back. */
export const tbPath = (subRoute: string): number => parseInt(subRoute, 36);
export const tbKey = (path: number): string => path.toString(36).toUpperCase().padStart(6, '0');

const CLOCK = /^(\d{1,2}:\d{2})(發車)?$/;
const MINUTES = /^(\d{1,3})\s*分/;

/** A row's code and text from the site's `ptime`. */
export function tbCode(ptime: unknown): { code: number | null; info: string } {
  const t = typeof ptime === 'string' ? ptime.trim() : '';
  const m = MINUTES.exec(t);
  if (m) return { code: Number(m[1]) * 60, info: '' };
  if (t === '進站中') return { code: 0, info: '' };
  if (t === '即將進站') return { code: TY_SOON_S, info: '' };
  const c = CLOCK.exec(t);
  if (c) return { code: -1, info: c[1]! };
  if (t === '尚未發車') return { code: -1, info: '' };
  if (t === '末班車駛離' || t === '末班駛離' || t === '末班已過') return { code: -3, info: '' };
  if (t === '今日未營運') return { code: -4, info: '' };
  return { code: null, info: '' }; // text not seen yet: no time
}

/** How far the site's clock may sit from the phone's and still be read as the answer's age (a cached answer); beyond it the phone's
 * clock is off and the answer is dated by its receipt, so a skewed phone never reads good rows as stale. */
export const TB_CLOCK_WINDOW_MS = 120_000;

/** The site's `time` ("21:52:36", Taipei) as ms epoch: the moment of that wall clock nearest `receivedAt` when it lies within
 * TB_CLOCK_WINDOW_MS of it, else `receivedAt`; null when there is no time. */
export function tbServerTime(v: unknown, receivedAt: number): number | null {
  const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(v.trim()) : null;
  if (!m) return null;
  const day = 86_400_000,
    tz = 8 * 3_600_000;
  const midnight = Math.floor((receivedAt + tz) / day) * day - tz;
  const t = midnight + ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
  const near = [t - day, t, t + day].reduce((a, b) => (Math.abs(b - receivedAt) < Math.abs(a - receivedAt) ? b : a));
  return Math.abs(near - receivedAt) <= TB_CLOCK_WINDOW_MS ? near : receivedAt;
}

/** Whether `body` is a `getRData` answer at all (JSON with a `data` list), as against a block or error page: a page means the site
 * turned this device away, which holds every TaiwanBus direction (services/intercity FEED_LIMITS). */
export function isTbAnswer(body: unknown): boolean {
  let b = body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch {
      return false;
    }
  }
  return !!b && typeof b === 'object' && !Array.isArray(b) && Array.isArray((b as Record<string, unknown>).data);
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * One `getRData` answer (JSON text or parsed) for direction `path`, its rows tagged with `subRoute`, or null when it is not a usable
 * answer (an empty `data` is a direction the site does not carry, or a block page).
 */
export function parseTbDirection(body: unknown, path: number, subRoute: string, receivedAt: number): KlDirection | null {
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
  if (!Array.isArray(o.data)) return null;
  const rows: KlRow[] = [];
  for (const s of o.data as Record<string, unknown>[]) {
    const idx = num(s?.idx);
    if (idx === null || idx < 1 || s.sid === undefined || s.sid === null || s.sid === '') continue;
    const { code, info } = tbCode(s.ptime);
    const car = typeof s.car === 'string' ? s.car.trim() : '';
    const plate = code === 0 && car.includes('-') ? car.slice(car.lastIndexOf('_') + 1) : null;
    rows.push({ seq: idx - 1, stopId: String(s.sid), code, info, plate, subRoute });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.seq - b.seq);
  return { path, serverTime: tbServerTime(o.time, receivedAt), rows, buses: [] };
}
