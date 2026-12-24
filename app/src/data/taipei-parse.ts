import type {
  StaticIndex,
  StopLocation,
  Route,
  RouteService,
  RouteServicePaths,
  RouteVisit,
  Direction,
  Arrival,
  ArrivalsResult,
  ArrivalScope,
  ArrivalStatus,
  Id,
  City,
} from '../core/types';
import { isScheduledId } from '../core/intercity';
import { STATIC_I18N_VERSION } from '../core/types';
import { lastBusOf, lastHasLeft } from '../core/last-bus';
import { statusFromEstimate } from '../core/status';
import { parseBearingFromAddress } from '../core/geo';
import type { NtpcEtaSnapshot, TaipeiEtaHistory } from '../core/eta-history';

export interface Feed<T> {
  EssentialInfo: { UpdateTime: string };
  BusInfo: T[];
}
/** GetStopLocation has Chinese names only; English is joined from GetStop by exact stopLocationId. */
export interface RawLoc {
  id: number;
  name: string;
  address: string;
  lon: string;
  lat: string;
  bearing: string;
}
export interface RawStop {
  Id: number;
  routeId: number;
  nameZh: string;
  nameEn?: string;
  seqNo: number;
  goBack: string;
  stopLocationId: number;
  latitude?: string;
  longitude?: string;
  address?: string;
}
export interface RawRoute {
  Id: number;
  NId?: string;
  /** Branch id. Live bus positions (GetBusData.RouteID) are keyed by THIS, not by Id; one Id can have several. */ pathAttributeId?: number;
  providerName: string;
  nameZh: string;
  nameEn?: string;
  departureZh: string;
  departureEn?: string;
  destinationZh: string;
  destinationEn?: string;
  pathAttributeName?: string;
  pathAttributeNId?: string;
  pathAttributeEname?: string;
  peakHeadway?: string;
  offPeakHeadway?: string;
  headwayDesc?: string;
  goFirstBusTime?: string;
  /** The branch's fare in words: 一段票, 兩段票, 免費, 依里程計費, 一段票乘以一點五倍, 詳票價表… */
  ticketPriceDescriptionZh?: string;
  goLastBusTime?: string;
  backFirstBusTime?: string;
  backLastBusTime?: string;
  /** The 假日 (weekend; whether public holidays too is not published) window and headways. Blank when the route publishes none, e.g. a weekday-only route. */
  holidayGoFirstBusTime?: string;
  holidayGoLastBusTime?: string;
  holidayBackFirstBusTime?: string;
  holidayBackLastBusTime?: string;
  holidayPeakHeadway?: string;
  holidayOffPeakHeadway?: string;
}
export interface RawEta {
  RouteID: number;
  StopID: number;
  EstimateTime: string | number;
  GoBack: string;
}

/** Id namespaces: Taipei City feed ('tpe') and New Taipei City open data ('ntpc'). Ids from different sources never collide or join by number. */
export type Ns = City;
export const idsFor = (ns: Ns) => ({
  loc: (n: number): Id => `${ns}:L${n}`,
  route: (n: number): Id => `${ns}:R${n}`,
  stop: (n: number): Id => `${ns}:S${n}`,
  synth: (n: number): Id => `${ns}:LS${n}`,
});
export const locId = idsFor('tpe').loc,
  routeIdOf = idsFor('tpe').route,
  stopIdOf = idsFor('tpe').stop;
/** The live-position feed's branch id, namespaced like `StaticIndex.routeIdByPath` keys. */
/** `GetRoute` rows -> branch id -> route id, in namespace `ns`. The live position feeds identify a bus by branch id. */
export function routePathMap(rows: Pick<RawRoute, 'Id' | 'pathAttributeId'>[], ns: Ns = 'tpe'): Record<string, Id> {
  const out: Record<string, Id> = {};
  for (const r of rows)
    if (r.pathAttributeId !== undefined && Number.isFinite(Number(r.pathAttributeId)))
      out[`${ns}:P${Number(r.pathAttributeId)}`] = idsFor(ns).route(r.Id);
  return out;
}

/** eBus page ids can carry capital letters (`0152000B00`, `040009670A`); same rule as `RIDE_SERVICE_PAGE_ID` in core/ride-service-order.ts. */
const PAGE_ID = /^[0-9A-Z]{10}$/;
/** A route whose rows lack a usable page id (null `pathAttributeNId`, e.g. 預約公車 variants) is left out entirely: its services cannot all be verified. */
export function routeServicePaths(rows: readonly RawRoute[], ns: Ns): Record<Id, RouteServicePaths> {
  const paths: Record<Id, RouteServicePaths> = {};
  const incomplete = new Set<Id>();
  for (const row of rows) {
    const routeId = idsFor(ns).route(row.Id);
    const parentPageId = row.NId;
    const pageId = row.pathAttributeNId;
    const path = row.pathAttributeId;
    if (!parentPageId || !PAGE_ID.test(parentPageId) || !pageId || !PAGE_ID.test(pageId) || !Number.isSafeInteger(path)) {
      incomplete.add(routeId);
      continue;
    }
    const entry = (paths[routeId] ??= { parentPageId, paths: {} });
    const pathId = `${ns}:P${path}`;
    if (parentPageId !== entry.parentPageId || (entry.paths[pathId] && entry.paths[pathId] !== pageId)) incomplete.add(routeId);
    entry.paths[pathId] = pageId;
    const zh = typeof row.pathAttributeName === 'string' ? row.pathAttributeName.trim() : '';
    const en = typeof row.pathAttributeEname === 'string' ? row.pathAttributeEname.trim() : '';
    if (zh) (entry.labels ??= {})[pathId] = { zh, en };
  }
  for (const routeId of incomplete) delete paths[routeId];
  return paths;
}
export const pathKeyOf = (n: number | string): string => `tpe:P${Number(n)}`;

/** Feed clocks are Taipei local time (UTC+8) written "YYYY/MM/DD HH:mm:ss". NaN → caller treats as unknown. */
export function parseTaipeiTime(s: unknown): number {
  const m = typeof s === 'string' && /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return NaN;
  const year = Number(m[1]),
    month = Number(m[2]),
    day = Number(m[3]);
  const hour = Number(m[4]),
    minute = Number(m[5]),
    second = Number(m[6]);
  if (hour > 23 || minute > 59 || second > 59) return NaN;
  const local = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return local.getUTCFullYear() === year && local.getUTCMonth() + 1 === month && local.getUTCDate() === day
    ? local.getTime() - 8 * 3600_000
    : NaN;
}

const clean = (s: string | undefined | null): string | null => {
  const v = (s ?? '').trim();
  return v ? v : null;
};
/** "0500" / "05:00" → "05:00"; blank, malformed or out-of-range → null (unavailable, never a guessed time). */
export function parseServiceClock(s: string | undefined | null): string | null {
  const v = clean(s);
  if (!v) return null;
  const m = /^(\d{1,2}):?(\d{2})$/.exec(v);
  if (!m) return null;
  const hh = Number(m[1]),
    mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
const serviceFor = (r: RawRoute, dir: Direction): RouteService | null => {
  const first = parseServiceClock(dir === 0 ? r.goFirstBusTime : r.backFirstBusTime);
  const last = parseServiceClock(dir === 0 ? r.goLastBusTime : r.backLastBusTime);
  const peakHeadway = clean(r.peakHeadway),
    offPeakHeadway = clean(r.offPeakHeadway),
    note = clean(r.headwayDesc);
  const holidayFirst = parseServiceClock(dir === 0 ? r.holidayGoFirstBusTime : r.holidayBackFirstBusTime);
  const holidayLast = parseServiceClock(dir === 0 ? r.holidayGoLastBusTime : r.holidayBackLastBusTime);
  const holidayPeakHeadway = clean(r.holidayPeakHeadway),
    holidayOffPeakHeadway = clean(r.holidayOffPeakHeadway);
  if (!first && !last && !peakHeadway && !offPeakHeadway && !note && !holidayFirst && !holidayLast) return null;
  return { first, last, peakHeadway, offPeakHeadway, note, holidayFirst, holidayLast, holidayPeakHeadway, holidayOffPeakHeadway };
};
const SERVICE_FIELDS = [
  'first',
  'last',
  'peakHeadway',
  'offPeakHeadway',
  'note',
  'holidayFirst',
  'holidayLast',
  'holidayPeakHeadway',
  'holidayOffPeakHeadway',
] as const;
/** Merge service rows of one route id. GetRoute repeats a route per path branch; branches that disagree on a
 *  field must not be shown as one precise schedule, so a conflicting field becomes null and is marked in `varies`. */
function mergeService(target: RouteService, next: RouteService) {
  for (const f of SERVICE_FIELDS) {
    if (target.varies?.includes(f)) continue;
    const a = target[f],
      b = next[f];
    if (b == null || a === b) continue;
    if (a == null) {
      target[f] = b;
      continue;
    }
    target[f] = null;
    (target.varies ??= []).push(f);
  }
}

export function parseStatic(
  loc: Feed<RawLoc>,
  stop: Feed<RawStop>,
  route: Feed<RawRoute>,
  builtAt = Date.now(),
  ns: Ns = 'tpe',
): StaticIndex {
  const { loc: locId, route: routeIdOf, stop: stopIdOf, synth } = idsFor(ns);
  const locations: Record<Id, StopLocation> = {};
  for (const l of loc.BusInfo) {
    const lat = Number(l.lat),
      lon = Number(l.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    locations[locId(l.id)] = { id: locId(l.id), name: l.name, address: l.address ?? '', lat, lon, bearing: l.bearing ?? '' };
  }
  const routes: Record<Id, Route> = {},
    routeIdByPath = routePathMap(route.BusInfo, ns);
  const variants = new Map<Id, Map<string, string | undefined>>();
  for (const r of route.BusInfo) {
    const k = routeIdOf(r.Id);
    if (r.pathAttributeName) {
      const map = variants.get(k) ?? variants.set(k, new Map()).get(k)!;
      if (!map.has(r.pathAttributeName)) map.set(r.pathAttributeName, clean(r.pathAttributeEname) ?? undefined);
    }
    let entry = routes[k];
    if (!entry) {
      entry = routes[k] = {
        id: k,
        name: r.nameZh,
        departure: r.departureZh,
        destination: r.destinationZh,
        operator: r.providerName,
        headway: r.peakHeadway || r.offPeakHeadway || undefined,
        firstLast: r.goFirstBusTime && r.goLastBusTime ? `${r.goFirstBusTime}–${r.goLastBusTime}` : undefined,
      };
    }
    // Path variants repeat the same route row; keep the first supplied English value rather than erasing it.
    entry.nameEn ??= clean(r.nameEn) ?? undefined;
    entry.departureEn ??= clean(r.departureEn) ?? undefined;
    entry.destinationEn ??= clean(r.destinationEn) ?? undefined;
    const fareNote = clean(r.ticketPriceDescriptionZh);
    if (fareNote && !entry.fareNotes?.includes(fareNote)) (entry.fareNotes ??= []).push(fareNote);
    for (const dir of [0, 1] as const) {
      const svc = serviceFor(r, dir);
      if (!svc) continue;
      entry.service ??= {};
      const slot = entry.service[dir];
      if (slot) mergeService(slot, svc);
      else entry.service[dir] = svc;
    }
  }
  for (const [k, v] of variants)
    if (v.size > 1 && routes[k]) {
      const zh = [...v.keys()];
      routes[k]!.variants = zh;
      routes[k]!.variantsEn = zh.map(name => v.get(name) ?? '');
    }
  for (const [id, paths] of Object.entries(routeServicePaths(route.BusInfo, ns))) routes[id]!.servicePaths = paths;
  const sequences: Record<string, RouteVisit[]> = {},
    visitsByLocation: Record<Id, RouteVisit[]> = {};
  /** Count English names by exact stopLocationId so locations with variant spellings still get one deterministic name. */
  const englishCounts = new Map<Id, Map<string, number>>();
  let dropped = 0,
    synthetic = 0,
    visits = 0;
  for (const s of stop.BusInfo) {
    const rid = routeIdOf(s.routeId);
    const lid = s.stopLocationId ? locId(s.stopLocationId) : synth(s.Id); // falsy location id: one synthetic place per stop, never a shared L0
    if (!routes[rid]) {
      dropped++;
      continue;
    }
    if (!locations[lid]) {
      // location id missing from GetStopLocation: fall back to the stop row's own coordinates (as prototype/app/extract.py does)
      const lat = Number(s.latitude),
        lon = Number(s.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        dropped++;
        continue;
      }
      locations[lid] = {
        id: lid,
        synthetic: true,
        name: s.nameZh,
        address: s.address ?? '',
        lat,
        lon,
        bearing: parseBearingFromAddress(s.address ?? ''),
      };
      synthetic++;
    }
    const nameEn = clean(s.nameEn) ?? undefined;
    if (nameEn) {
      const counts = englishCounts.get(lid) ?? englishCounts.set(lid, new Map()).get(lid)!;
      counts.set(nameEn, (counts.get(nameEn) ?? 0) + 1);
    }
    const dir: Direction = String(s.goBack) === '1' ? 1 : 0; // direction comes from GetStop only, never from the ETA feed
    const v: RouteVisit = {
      routeId: rid,
      stopId: stopIdOf(s.Id),
      direction: dir,
      seq: s.seqNo,
      locationId: lid,
      name: s.nameZh,
      ...(nameEn ? { nameEn } : {}),
    };
    visits++;
    (sequences[`${rid}:${dir}`] ??= []).push(v);
    (visitsByLocation[lid] ??= []).push(v);
  }
  // GetStopLocation itself has no English names: join the chosen GetStop.nameEn by the exact location id,
  // including synthetic locations that only exist because GetStopLocation omitted that id.
  for (const [lid, counts] of englishCounts) {
    const best = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))[0]?.[0];
    if (best && locations[lid]) locations[lid]!.nameEn = best;
  }
  for (const a of Object.values(sequences)) a.sort((x, y) => x.seq - y.seq);
  return {
    version: 1,
    i18nVersion: STATIC_I18N_VERSION,
    sources: [ns],
    builtAt,
    sourceUpdatedAt: stop.EssentialInfo.UpdateTime,
    locations,
    routes,
    routeIdByPath,
    visitsByLocation,
    sequences,
    stats: { visits, droppedVisits: dropped, syntheticLocations: synthetic },
  };
}

/** Every `routeId|stopId` the index knows (both cities), for counting ETA rows that match nothing. About 62k keys, so built once per index, not per poll. */
const visitKeyCache = new WeakMap<StaticIndex, Set<string>>();
function visitKeysOf(idx: StaticIndex): Set<string> {
  let s = visitKeyCache.get(idx);
  if (!s) {
    s = new Set(
      Object.values(idx.sequences)
        .flat()
        .map(v => `${v.routeId}|${v.stopId}`),
    );
    visitKeyCache.set(idx, s);
  }
  return s;
}
/**
 * Feed statuses that show a route direction runs today (a -4 elsewhere on it is then that stop's alone). Not `skipped`: a stop buses pass
 * by stays -2 on a day the route rests (31 of 237 resting directions on 2026-12-25, 950's return among them).
 */
const RUNNING: ReadonlySet<ArrivalStatus> = new Set<ArrivalStatus>(['eta', 'not_departed', 'last_bus_gone']);
/** Strict integer parse: blank and garbage must not become 0 (arriving now). */
export function parseEtaInteger(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : undefined;
}

export const ntpcEtaKey = (routeId: Id, stopId: Id) => `${routeId}|${stopId}`;

/**
 * Each city supplies its own prediction clock. New Taipei rows have already been indexed citywide. `tpeHistory` (TaipeiEtaSnapshots)
 * holds Taipei near-term estimates that repeat earlier snapshots: such a row keeps its first clock and expires like a New Taipei one.
 */
export function parseArrivals(
  idx: StaticIndex,
  locationIds: Id[],
  eta: Feed<RawEta> | null,
  provider: string,
  simulated: boolean,
  fetchedAt = Date.now(),
  ntpc?: NtpcEtaSnapshot | null,
  scope?: ArrivalScope,
  tpeHistory?: TaipeiEtaHistory | null,
  /** Route directions whose buses run on after their published hours (core/late-routes): passed in, so the launch script has no list. */
  runsLate: (key: string) => boolean = () => false,
): ArrivalsResult {
  const byKey = new Map<string, number>();
  for (const e of eta?.BusInfo ?? []) {
    const routeId = routeIdOf(e.RouteID);
    if (scope && routeId !== scope.routeId) continue;
    const n = parseEtaInteger(e.EstimateTime);
    if (n !== undefined) byKey.set(`${routeId}|${stopIdOf(e.StopID)}`, n);
  }
  /** One visit's status by its city's rules. A held Taipei estimate applies only to the very value this feed carries; a missing row stays "no data". */
  const resolve = (v: RouteVisit) => {
    const newTaipei = v.routeId.startsWith('ntpc:');
    const key = ntpcEtaKey(v.routeId, v.stopId);
    const tpeValue = newTaipei ? undefined : byKey.get(key);
    const held = newTaipei ? undefined : tpeHistory?.repeated.get(key);
    const estimate = newTaipei ? ntpc?.estimates.get(key) : held && held.seconds === tpeValue ? held : undefined;
    const status = newTaipei
      ? !estimate || (estimate.expiresAt !== undefined && fetchedAt >= estimate.expiresAt)
        ? { status: 'unconfirmed' as const, etaSeconds: null }
        : statusFromEstimate(estimate.seconds)
      : estimate?.expiresAt !== undefined && fetchedAt >= estimate.expiresAt
        ? { status: 'unconfirmed' as const, etaSeconds: null }
        : statusFromEstimate(tpeValue);
    return { status, estimate };
  };
  /**
   * Whether the feed shows this visit's route direction in service today: some stop of the same sequence carries a running code (a time,
   * not departed, last bus gone). A -4 at such a stop means only this stop has no service today (a branch stop, #285). With
   * no such evidence (every stop -4, unconfirmed or missing) the answer is no, and the stop keeps the feed's verbatim "not operating".
   */
  const servedToday = new Map<string, boolean>();
  const routeServedToday = (v: RouteVisit): boolean => {
    const k = `${v.routeId}:${v.direction}`;
    let served = servedToday.get(k);
    if (served === undefined) {
      served = (idx.sequences[k] ?? []).some(x => RUNNING.has(resolve(x).status.status));
      servedToday.set(k, served);
    }
    return served;
  };
  /** The last bus of each route direction asked about (core/last-bus). A stop without a usable row says nothing about it. */
  const lastBuses = new Map<string, ReturnType<typeof lastBusOf>>();
  const lastBusFor = (v: RouteVisit) => {
    const k = `${v.routeId}:${v.direction}`;
    let last = lastBuses.get(k);
    if (!last) {
      const seq = idx.sequences[k] ?? [];
      last = lastBusOf(!runsLate(k) && lastHasLeft(idx.routes[v.routeId]?.service?.[v.direction], fetchedAt), seq.length, i => {
        const { status, etaSeconds } = resolve(seq[i]!).status;
        if (status === 'eta') return etaSeconds!;
        return status === 'last_bus_gone' ? 'none' : status === 'not_departed' ? 'coming' : 'unknown';
      });
      lastBuses.set(k, last);
    }
    return last;
  };
  const arrivals: Arrival[] = [];
  /** `i`: the visit's place in its route direction's sequence. */
  const append = (v: RouteVisit, lid: Id, i: number, next: RouteVisit | undefined) => {
    const r = idx.routes[v.routeId]!;
    const destination = v.direction === 0 ? r.destination : r.departure,
      destinationEn = v.direction === 0 ? r.destinationEn : r.departureEn;
    const nextStopEn = next?.nameEn ?? (next?.locationId ? idx.locations[next.locationId]?.nameEn : undefined) ?? null;
    const newTaipei = v.routeId.startsWith('ntpc:');
    const { status: said, estimate } = resolve(v);
    // A stop the feed left out reads as the others do once the last bus is gone.
    const status = said.status === 'no_data' && lastBusFor(v).isGone(i) ? { status: 'last_bus_gone' as const, etaSeconds: null } : said;
    arrivals.push({
      key: `${provider}|${v.routeId}|${v.stopId}`,
      routeId: v.routeId,
      stopId: v.stopId,
      routeName: r.name,
      destination,
      routeNameEn: r.nameEn,
      destinationEn,
      nextStop: next?.name ?? null,
      nextStopEn,
      locationId: lid,
      direction: v.direction,
      ...status,
      ...(status.status === 'not_in_service' && routeServedToday(v) ? { routeServedToday: true as const } : {}),
      ...(status.status === 'eta' && lastBusFor(v).isLast(i) ? { last: true as const } : {}),
      ...(newTaipei
        ? { sourceUpdatedAt: estimate?.sourceUpdatedAt ?? ntpc?.sourceUpdatedAt ?? null }
        : estimate
          ? { sourceUpdatedAt: estimate.sourceUpdatedAt }
          : {}),
      ...(estimate?.expiresAt !== undefined ? { predictionExpiresAt: estimate.expiresAt } : {}),
    });
  };
  const t = parseTaipeiTime(eta?.EssentialInfo?.UpdateTime);
  const sourceUpdatedAt = Number.isFinite(t) ? t : null;
  if (scope) {
    // One scan of the feed and one pass down the selected sequence. Avoid the per-visit
    // sequence search and results for all the unrelated routes at the requested stops.
    const ids = new Set(locationIds),
      seq = idx.sequences[`${scope.routeId}:${scope.direction}`] ?? [];
    for (const [i, v] of seq.entries()) {
      if (v?.routeId === scope.routeId && v.direction === scope.direction && ids.has(v.locationId) && !isScheduledId(v.routeId))
        append(v, v.locationId, i, seq[i + 1]);
    }
    return {
      provider,
      simulated,
      arrivals,
      sourceUpdatedAt: scope.routeId.startsWith('ntpc:') ? (ntpc?.sourceUpdatedAt ?? null) : sourceUpdatedAt,
      ...(ntpc !== undefined ? { ntpcSourceUpdatedAt: ntpc?.sourceUpdatedAt ?? null } : {}),
      fetchedAt,
    };
  }
  for (const lid of locationIds)
    for (const v of idx.visitsByLocation[lid] ?? []) {
      if (isScheduledId(v.routeId)) continue; // intercity rows come from their own layer (core/intercity-arrivals)
      const seq = idx.sequences[`${v.routeId}:${v.direction}`] ?? [],
        i = seq.findIndex(x => x.stopId === v.stopId);
      append(v, lid, i, seq[i + 1]);
    }
  const allVisitKeys = visitKeysOf(idx);
  let unmatched = 0;
  for (const k of byKey.keys()) if (!allVisitKeys.has(k)) unmatched++;
  for (const k of ntpc?.estimates.keys() ?? []) if (!allVisitKeys.has(k)) unmatched++;
  const clock = arrivals.length && arrivals.every(a => a.routeId.startsWith('ntpc:')) ? (ntpc?.sourceUpdatedAt ?? null) : sourceUpdatedAt;
  return {
    provider,
    simulated,
    arrivals,
    sourceUpdatedAt: clock,
    ...(ntpc !== undefined ? { ntpcSourceUpdatedAt: ntpc?.sourceUpdatedAt ?? null } : {}),
    fetchedAt,
    unmatchedEtaRows: unmatched,
  };
}
