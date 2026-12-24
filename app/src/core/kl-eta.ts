// Keelung eBus live rows (`ajax_routeinfo_pathattr.jsp`, one route direction per request): parsing, and the clock its rows are judged
// on. The site's own `time` keeps advancing while a direction's rows freeze (seen 2026-12-10: every intercity direction for ~30 min), so
// a direction's clock is the `time` of the response in which its rows last changed. A frozen direction then ages into stale on the
// app's freshness ladder like any other feed, and its stop falls back to the labelled timetable. A direction with no countdown at all
// (every bus not departed, or service over) legitimately stays the same; its clock follows `time`.

/** One stop row of a direction. `code` uses the Taipei EstimateTime codes: seconds, -1 not departed, -3 service over, -4 not today. */
export interface KlRow {
  /** 0-based position in the direction (Keelung eBus `seq`). */
  seq: number;
  /** Keelung eBus stop id. */
  stopId: string;
  code: number | null;
  /** The site's text: "7分鐘", "尚未發車", a scheduled time ("14:50"), "服務完畢". */
  info: string;
  /** The plate, only when it looks like one (the site sends other text in `carNo`). */
  plate: string | null;
  /** The sub-route the row is for (`subRouteId`; Tainan's are TDX SubRouteIDs), or null when missing. */
  subRoute: string | null;
}
/** A running bus the site places on the direction (`busData`; Tainan sends every running bus, Keelung eBus none for its coaches). */
export interface KlBus {
  plate: string;
  lat: number;
  lon: number;
  /** The stop it is at or last passed, and that stop's `seq`. */
  stopId: string;
  seq: number | null;
  subRoute: string | null;
}
export interface KlDirection {
  path: number;
  /** The site's clock (`time`, ms epoch), or null when missing. */
  serverTime: number | null;
  rows: KlRow[];
  buses: KlBus[];
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** One response body (JSON text or already parsed) for `path`, or null when it is not a usable answer. */
export function parseKlDirection(body: unknown, path: number): KlDirection | null {
  let b = body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch {
      return null;
    }
  }
  const o = b as { result?: unknown; data?: unknown; time?: unknown; busData?: unknown } | null;
  if (!o || typeof o !== 'object' || o.result === false || !Array.isArray(o.data)) return null;
  const rows: KlRow[] = [];
  for (const r of o.data as Record<string, unknown>[]) {
    const seq = num(r?.seq);
    if (seq === null || seq < 0) continue;
    const code = num(r.infoId);
    const plate = typeof r.carNo === 'string' && r.carNo.includes('-') ? r.carNo.trim() : null;
    const subRoute = r.subRouteId === undefined || r.subRouteId === null ? null : String(r.subRouteId);
    rows.push({ seq, stopId: String(r.id ?? ''), code, info: typeof r.stopInfo === 'string' ? r.stopInfo.trim() : '', plate, subRoute });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.seq - b.seq);
  const buses: KlBus[] = [];
  for (const v of Array.isArray(o.busData) ? (o.busData as Record<string, unknown>[]) : []) {
    const lat = num(v?.lat),
      lon = num(v?.lon);
    if (lat === null || lon === null || !lat || !lon) continue;
    buses.push({
      plate: typeof v.carNo === 'string' ? v.carNo.trim() : '',
      lat,
      lon,
      stopId: String(v.stopId ?? ''),
      seq: num(v.seq),
      subRoute: typeof v.locId === 'string' && v.locId ? (v.locId.split('_')[0] ?? null) : null,
    });
  }
  return { path, serverTime: num(o.time), rows, buses };
}
