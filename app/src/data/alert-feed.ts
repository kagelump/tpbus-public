// The cities' service alert feeds: `GetBusAlertList.gz` in each city's container on the bus-data blob host, gzip bytes of PTX/TDX
// `BusAlertList` XML (Taipei about 60 KB compressed, 1.2 MB of XML). Each alert names the stops it touches (GetStop `Id`, route-specific,
// so the alert also says which routes it touches at a boarding place) and/or whole routes (GetRoute `Id`), with a validity window.
// Ids join the app's like GetStop's and GetRoute's: StopID → `ns:S…`, RouteID → `ns:R…`. Parsed with the fare feed's small tag scanner
// (a Web Worker has no DOMParser).
//
// Both cities publish an alert that spans the boundary under the same AlertID and title, each with its own stops: core/service-alerts.ts
// merges those. The feed has no English text (no `<En>` under Title or Description as of December 2026), so the app shows the source
// Chinese with an English label.
import type { City, Direction, Id } from '../core/types';
import type { ServiceAlert } from '../core/service-alerts';
import { FETCH_TIMEOUT_MS, fetchGzText } from './gunzip';

export const ALERT_FEED_NAME = 'GetBusAlertList.gz';

const unescapeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    const n = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
const text = (block: string, tag: string): string | undefined => {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block);
  return m ? unescapeXml(m[1]!).trim() : undefined;
};
function* blocks(xml: string, tag: string): Generator<string> {
  const open = `<${tag}>`,
    close = `</${tag}>`;
  let at = 0;
  for (;;) {
    const s = xml.indexOf(open, at);
    if (s < 0) return;
    const e = xml.indexOf(close, s);
    if (e < 0) return;
    yield xml.slice(s + open.length, e);
    at = e + close.length;
  }
}
/** A source time (`2026-12-12T15:00:00.000+08:00`) as epoch ms; null when absent or unreadable (an open end). */
const timeOf = (s: string | undefined): number | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
/** The text of a bilingual name block (`<Zh_tw>`, `<En>`), Chinese first. */
const localized = (block: string | undefined): { zh?: string; en?: string } => {
  if (!block) return {};
  const zh = text(block, 'Zh_tw'),
    en = text(block, 'En');
  return { ...(zh ? { zh } : {}), ...(en ? { en } : {}) };
};
/** A title or description: plain text in the feeds seen so far, a `<Zh_tw>`/`<En>` pair in the PTX schema. */
const field = (block: string, tag: string): { zh?: string; en?: string } => {
  const plain = text(block, tag);
  if (plain) return { zh: plain };
  const inner = [...blocks(block, tag)][0];
  return localized(inner);
};

/** Parses one city's alert feed. Throws on a body that is not a BusAlertList. */
export function parseAlertFeed(xml: string, ns: City): ServiceAlert[] {
  if (!xml.includes('<BusAlertList')) throw new Error('alert feed: not a BusAlertList');
  const out: ServiceAlert[] = [];
  for (const a of blocks(xml, 'Alert')) {
    const id = text(a, 'AlertID');
    const title = field(a, 'Title'),
      description = field(a, 'Description');
    const titleZh = title.zh ?? description.zh;
    if (!id || !titleZh) continue;
    const scope = [...blocks(a, 'Scope')][0] ?? '';
    const stopIds: Id[] = [];
    for (const s of blocks(scope, 'Stop')) {
      const sid = Number(text(s, 'StopID') || NaN); // numbers, like every other id the app builds (`010014` is stop 10014)
      if (Number.isFinite(sid)) stopIds.push(`${ns}:S${sid}`);
    }
    const routes: ServiceAlert['routes'] = [];
    for (const r of blocks(scope, 'Route')) {
      const rid = Number(text(r, 'RouteID') || NaN);
      if (!Number.isFinite(rid)) continue;
      // PTX Direction: 0 outbound, 1 inbound, 2 loop, 255 unknown. Only 0 and 1 narrow an alert to one direction.
      const d = text(r, 'Direction');
      routes.push({ routeId: `${ns}:R${rid}`, direction: d === '0' || d === '1' ? (Number(d) as Direction) : null });
    }
    if (!stopIds.length && !routes.length) continue; // an alert that names nothing cannot be placed
    const descZh = description.zh && description.zh !== titleZh ? description.zh : undefined;
    out.push({
      key: `${id}|${titleZh}`,
      sourceId: id,
      title: titleZh,
      ...(title.en ? { titleEn: title.en } : {}),
      ...(descZh ? { description: descZh } : {}),
      ...(description.en && description.en !== title.en ? { descriptionEn: description.en } : {}),
      start: timeOf(text(a, 'StartTime')),
      end: timeOf(text(a, 'EndTime')),
      stopIds,
      routes,
    });
  }
  return out;
}

/** Downloads and parses one city's alert feed from its blob container (`FEED_HOSTS[ns]`). */
export async function fetchAlertFeed(host: string, ns: City, signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS): Promise<ServiceAlert[]> {
  return parseAlertFeed(await fetchGzText(`${host}/${ALERT_FEED_NAME}`, signal, timeoutMs), ns);
}
