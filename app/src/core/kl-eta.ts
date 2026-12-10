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
}
export interface KlDirection {
  path: number;
  /** The site's clock (`time`, ms epoch), or null when missing. */
  serverTime: number | null;
  rows: KlRow[];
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
  const o = b as { result?: unknown; data?: unknown; time?: unknown } | null;
  if (!o || typeof o !== 'object' || o.result === false || !Array.isArray(o.data)) return null;
  const rows: KlRow[] = [];
  for (const r of o.data as Record<string, unknown>[]) {
    const seq = num(r?.seq);
    if (seq === null || seq < 0) continue;
    const code = num(r.infoId);
    const plate = typeof r.carNo === 'string' && r.carNo.includes('-') ? r.carNo.trim() : null;
    rows.push({ seq, stopId: String(r.id ?? ''), code, info: typeof r.stopInfo === 'string' ? r.stopInfo.trim() : '', plate });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.seq - b.seq);
  return { path, serverTime: num(o.time), rows };
}

/** A direction as last seen, with the clock its rows are judged on. */
export interface KlSnapshot {
  direction: KlDirection;
  /** The site's `time` when these rows last changed (or the latest `time` when no row counts down); null without a site clock. */
  clock: number | null;
  /** Device time this answer arrived. */
  receivedAt: number;
}

const signature = (d: KlDirection) => d.rows.map(r => `${r.seq}:${r.code}:${r.plate ?? ''}:${r.info}`).join('|');

/** Each direction's latest rows and their change clock. An answer older than the one held is ignored (it is not newer data). */
export class KlSnapshots {
  private readonly held = new Map<number, { snap: KlSnapshot; sig: string }>();
  ingest(d: KlDirection, receivedAt: number): KlSnapshot {
    const prev = this.held.get(d.path);
    if (prev && d.serverTime !== null && prev.snap.direction.serverTime !== null && d.serverTime < prev.snap.direction.serverTime)
      return prev.snap;
    const sig = signature(d),
      counting = d.rows.some(r => r.code !== null && r.code >= 0);
    const clock = !counting || !prev || prev.sig !== sig || prev.snap.clock === null ? d.serverTime : prev.snap.clock;
    const snap: KlSnapshot = { direction: d, clock, receivedAt };
    this.held.set(d.path, { snap, sig });
    return snap;
  }
  get(path: number): KlSnapshot | undefined {
    return this.held.get(path)?.snap;
  }
}
