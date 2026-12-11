// The cities' route fare feeds: `GetBusRouteFareList.gz` in each city's container on the bus-data blob host, gzip bytes
// of PTX/TDX `BusRouteFareList` XML (about 70–90 KB compressed, 3–4 MB of XML). Parsed with a small tag scanner rather than DOMParser,
// which a Web Worker does not have. Ids join the app's like GetRoute's and GetStop's: RouteID → `ns:R…`, SubRouteID → `ns:P…`
// (the branch, GetRoute pathAttributeId), buffer-zone stop ids → `ns:S…` (GetStop Id, the stop sequence's `stopId`).
//
// Not fetched at launch: the planner loads it when it first prices a trip (a day-old copy is fine; the feed says it updates daily).
import type { BranchFare, BufferZone, SectionFareData, SectionPrices } from '../core/fares/section-fare';
import type { FareClass, Payment } from '../core/fares/types';
import { fareRegistry, type FareRegistry } from '../core/fares/engine';
import { greaterTaipeiScheme } from '../core/fares/greater-taipei';
import type { City, Direction, Id, StaticIndex } from '../core/types';
import { timeoutSignal } from '../platform/timeout-signal';
import { anySignal, FETCH_TIMEOUT_MS } from './gunzip';

/** PTX FareClass codes the city feeds use. 9 is not in the PTX code list; the feeds price it like a student card (NT$15 cash, NT$12
 *  card), matching the 學生/軍警 card fare, so it is read as military/police. Unknown codes are skipped. */
const FARE_CLASS: Record<string, FareClass> = {
  '1': 'adult',
  '2': 'student',
  '3': 'child',
  '4': 'senior',
  '5': 'disabled',
  '7': 'companion',
  '9': 'militaryPolice',
};
/** PTX TicketType: 1 single-trip (cash on board), 3 electronic card. Others (return, multi-ride, period) are not bus fares here. */
const PAYMENT: Record<string, Payment> = { '1': 'cash', '3': 'card' };

const text = (block: string, tag: string): string | undefined => {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block);
  return m ? m[1]!.trim() : undefined;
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

export const FARE_FEED_NAME = 'GetBusRouteFareList.gz';

/** Parses one city's fare feed. Throws on a body that is not a BusRouteFareList. */
export function parseFareFeed(xml: string, ns: City, url?: string): SectionFareData {
  if (!xml.includes('<BusRouteFareList')) throw new Error('fare feed: not a BusRouteFareList');
  const routes: SectionFareData['routes'] = {};
  for (const rf of blocks(xml, 'RouteFare')) {
    const rid = text(rf, 'RouteID'),
      sub = text(rf, 'SubRouteID');
    if (!rid) continue;
    const routeId: Id = `${ns}:R${rid}`;
    const zones: BufferZone[] = [];
    let loopZones = 0;
    for (const z of blocks(rf, 'BufferZone')) {
      const from = text(z, 'OriginStopID'),
        to = text(z, 'DestinationStopID'),
        dir = text(z, 'Direction');
      if (from && to && dir === '2') loopZones++;
      if (!from || !to || (dir !== '0' && dir !== '1')) continue;
      zones.push({
        direction: Number(dir) as Direction,
        seq: Number(text(z, 'SectionSequence') ?? 0),
        from: `${ns}:S${from}`,
        to: `${ns}:S${to}`,
      });
    }
    zones.sort((a, b) => a.direction - b.direction || a.seq - b.seq);
    const prices: SectionPrices = {};
    for (const f of blocks(rf, 'Fare')) {
      const cls = FARE_CLASS[text(f, 'FareClass') ?? ''],
        pay = PAYMENT[text(f, 'TicketType') ?? ''],
        priceText = text(f, 'Price'),
        price = Number(priceText);
      if (!cls || !pay || !priceText || !Number.isFinite(price)) continue; // an empty <Price/> is no price, not NT$0
      (prices[cls] ??= {})[pay] = price;
    }
    const pricing = text(rf, 'FarePricingType');
    const branch: BranchFare = {
      branchId: `${ns}:P${sub ?? rid}`,
      free: text(rf, 'IsFreeBus') === '1',
      ...(pricing ? { pricing } : {}),
      ...(loopZones ? { loopZones } : {}),
      prices,
      zones,
    };
    (routes[routeId] ??= { routeId, branches: [] }).branches.push(branch);
  }
  return { authority: ns, routes, source: { name: `${ns} ${FARE_FEED_NAME}`, url, updatedAt: text(xml.slice(0, 2000), 'UpdateTime') } };
}

/** Downloads and parses one city's fare feed from its blob container (`FEED_HOSTS[ns]`). */
export async function fetchFareFeed(host: string, ns: City, signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS): Promise<SectionFareData> {
  const url = `${host}/${FARE_FEED_NAME}`;
  const timeout = timeoutSignal(timeoutMs),
    { signal: sig, dispose } = signal ? anySignal([signal, timeout]) : { signal: timeout, dispose: () => {} };
  let buf: Uint8Array<ArrayBuffer>;
  try {
    const res = await fetch(url, { signal: sig, cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    buf = new Uint8Array(await res.arrayBuffer());
  } finally {
    dispose();
  }
  // Like the other blob files: gzip bytes without Content-Encoding (data/gunzip.ts).
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b;
  const xml = isGz
    ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(buf);
  return parseFareFeed(xml, ns, url);
}

/** The fare registry the planner prices trips with: both cities' fare feeds under the Greater Taipei scheme, cross-checked against the
 *  index's route fare notes. Rejects if any city's feed fails, so a caller that caches the registry does not keep a partial one: show
 *  fares as unknown and try again later. */
export async function loadCityFares(
  hosts: Readonly<Record<City, string>>,
  index: Pick<StaticIndex, 'routes'>,
  signal?: AbortSignal,
): Promise<FareRegistry> {
  const feeds = await Promise.all((Object.keys(hosts) as City[]).map(ns => fetchFareFeed(hosts[ns], ns, signal)));
  return fareRegistry([
    greaterTaipeiScheme({
      feeds,
      notes: id => index.routes[id]?.fareNotes,
    }),
  ]);
}
