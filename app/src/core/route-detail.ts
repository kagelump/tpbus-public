// Pure route-detail model (issue #5).
// A route detail is a function of the static index and one exact route id. It never picks a route by name,
// keeps each direction's stops exactly as the source lists them, and keeps every stop occurrence (loop routes may visit one
// location twice). The one link between directions is `loop`: a loop after the last stop that the source lists at the start of
// the other direction (core/route-loop), carried separately so occurrences, arrivals and road shapes stay per direction.
import { isPassBy } from './pass-by';
import type { Direction, Id, Route, RouteService, StaticIndex, StopLocation } from './types';
import { type Lang, tr, nameFor, routeNameText, DEFAULT_LANG } from './i18n';
import { loopAfterLastStop } from './route-loop';

export const ROUTE_GEOMETRY_NOTE = '有道路資料時，路線沿道路繪製；缺少資料的路段以站點連線表示。';
export const ROUTE_BRANCH_NOTE = '來源未標示各站所屬的分支；站序可能混合不同分支，未必對應單一實際路線。';
export const ROUTE_GEOMETRY_NOTE_EN = 'The map follows road geometry where available and connects stops where geometry is missing.';
export const ROUTE_BRANCH_NOTE_EN =
  'The source does not identify which branch serves each stop. The stop sequence may mix branches and may not match a single service.';
/** The feed has no translated service notes, so the raw note is shown as source text, never machine-translated. */
export const ROUTE_SOURCE_NOTE_LABEL = '來源服務備註（原文）：';
export const ROUTE_SOURCE_NOTE_LABEL_EN = 'Source-language service note:';
/** Off until a provider can supply distinct, ordered stop sequences for the branches. */
export const routeBranchChips = false;

export interface RouteStopVisit {
  /** Position in this direction's displayed list (also the DOM key; repeated visits stay separate). */
  occurrence: number;
  seq: number;
  stopId: Id;
  locationId: Id | null;
  /** Localised display name; the Chinese and English source values stay available separately. */
  name: string;
  nameZh: string;
  nameEn: string | null;
  /** Full physical boarding location, or null when the source left it out. */
  location: StopLocation | null;
  /** The source assigns this sequence number to more than one row in this direction. */
  duplicateSequence: boolean;
  /** One-based visit number for this boarding location (or source stop if no location is known). */
  visitNumber: number;
  repeated: boolean;
  /** Occurrence index of the earlier visit to the same physical location, if any. */
  repeatOf: number | null;
  /** Riders may only get off here (the visit's `alightOnly`: a coach's set-down stop), so the route view tags it 僅下車. */
  dropOffOnly: boolean;
  /** A point the bus only drives past (core/pass-by): kept so occurrences match the source sequence, never listed or drawn. */
  passBy: boolean;
}
export interface RouteHours {
  first: string | null;
  last: string | null;
  /** Branches of this route id disagree on the service window, so none is shown. */
  windowVaries: boolean;
}
/** A direction's published service: the weekdays', and at weekends and public holidays `rest`. */
export interface RouteServiceInfo extends RouteHours {
  /** Human-readable frequency from source headways, e.g. "尖峰 5–8 分・離峰 10–15 分". */
  frequency: string | null;
  /** Source frequency note; never a direction-specific departure window. */
  note: string | null;
  /** Branches of this route id disagree on the frequency, so none is shown. */
  frequencyVaries: boolean;
  /** The weekend and holiday (假日) hours; 'none': it does not run then. Null: the source gives none, or did not say. */
  rest: RouteHours | 'none' | null;
  /** It runs at weekends and holidays only. */
  restOnly: boolean;
  /** The frequency then, where one is published. */
  restFrequency: string | null;
}
export interface RouteDirectionDetail {
  direction: Direction;
  available: boolean;
  /** Localised origin/destination, with the Chinese source names kept as fallback. */
  origin: string | null;
  originZh: string | null;
  originEn: string | null;
  destination: string | null;
  destinationZh: string | null;
  destinationEn: string | null;
  stops: RouteStopVisit[];
  service: RouteServiceInfo;
  /** Source sequence repeats a seq number, evidence that branches were merged under one route id. */
  duplicateSeq: boolean;
  /** Eligible branch controls require separate stop sequences; route variant names are never options. */
  branchChipOptions: readonly RouteBranchSequence[];
  /** The loop the bus drives after the last stop, listed by the source as the first stops of `direction` (whose occurrences these
   *  are); `rejoin` is where that direction reaches the last stop's other platform. Null when there is none. */
  loop: RouteLoop | null;
}
export interface RouteLoop {
  direction: Direction;
  stops: RouteStopVisit[];
  rejoin: RouteStopVisit;
}
interface RouteBranchSequence {
  id: Id;
  name: string;
  stops: readonly RouteStopVisit[];
}
function branchChipOptions(sequences: readonly RouteBranchSequence[] | undefined): readonly RouteBranchSequence[] {
  return routeBranchChips && sequences && sequences.length > 1 && sequences.every(s => s.stops.length > 0) ? sequences : [];
}
export interface RouteDetail {
  /** Exact source route id; direction changes must preserve this value. */
  routeId: Id;
  /** Localised display name. */
  name: string;
  nameZh: string;
  nameEn: string | null;
  operator: string | null;
  operatorPhone: string | null;
  fare: Route['fare'] | null;
  tpass: boolean;
  /** Chinese source path variants; `variantsEn` is parallel by index. */
  variants: string[];
  variantsEn: string[];
  servicePaths?: Route['servicePaths'];
  servicePathsAt?: number;
  servicePathCount?: number;
  mergedBranches: boolean;
  branchNote: string | null;
  geometryNote: string;
  directions: [RouteDirectionDetail, RouteDirectionDetail];
}

const text = (s: string | null | undefined): string | null => {
  const v = (s ?? '').trim();
  return v ? v : null;
};
const clock = (s: string | null | undefined): string | null => {
  const v = text(s);
  if (!v) return null;
  const m = /^(\d{1,2}):?(\d{2})$/.exec(v);
  if (!m) return null;
  const hh = Number(m[1]),
    mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
};
const legacyWindow = (s: string | null | undefined): [string | null, string | null] => {
  const v = text(s);
  if (!v) return [null, null];
  const m = /^(.+?)\s*[–-]\s*(.+)$/.exec(v);
  return m ? [clock(m[1]), clock(m[2])] : [null, null];
};
/** "0508" = 5–8 minutes, "20" = 20; anything unrecognised is shown as the source wrote it. */
export function formatHeadway(raw: string | null | undefined, lang: Lang = DEFAULT_LANG): string | null {
  const s = text(raw);
  if (!s) return null;
  const m = /^(\d{2})(\d{2})$/.exec(/^\d{2}$/.test(s) ? s + s : s);
  if (!m) return s;
  const a = Number(m[1]),
    b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b < a || b > 120) return s;
  return tr(lang, a === b ? `約 ${a} 分` : `${a}–${b} 分`, a === b ? `about ${a} min` : `${a}–${b} min`);
}
function serviceInfo(route: Route, direction: Direction, lang: Lang): RouteServiceInfo {
  const svc: RouteService | undefined = route.service?.[direction];
  // Avoid presenting one branch's legacy data as applying to all branches.
  const legacyOk = !svc && (route.variants?.length ?? 0) <= 1;
  const [legacyFirst, legacyLast] = direction === 0 && legacyOk ? legacyWindow(route.firstLast) : [null, null];
  const first = svc ? svc.first : legacyFirst;
  const last = svc ? svc.last : legacyLast;
  const every = (rawPeak: string | null | undefined, rawOff: string | null | undefined) => {
    const peak = formatHeadway(rawPeak, lang);
    const off = formatHeadway(rawOff, lang);
    const parts = [peak ? tr(lang, `尖峰 ${peak}`, `Peak ${peak}`) : null, off ? tr(lang, `離峰 ${off}`, `Off-peak ${off}`) : null];
    return parts.filter(Boolean).join(tr(lang, '・', ' · ')) || null;
  };
  const frequency = every(svc ? svc.peakHeadway : legacyOk ? route.headway : null, svc?.offPeakHeadway);
  const v = svc?.varies ?? [];
  const windowVaries = v.includes('first') || v.includes('last');
  const restVaries = v.includes('holidayFirst') || v.includes('holidayLast');
  const restRuns = !!(svc?.holidayFirst || svc?.holidayLast);
  const read = svc?.holidayFirst !== undefined;
  // Weekends have no rush hour: peak and off-peak are told apart only where they differ.
  const [restPeak, restOff] = [formatHeadway(svc?.holidayPeakHeadway, lang), formatHeadway(svc?.holidayOffPeakHeadway, lang)];
  const restFrequency =
    restPeak && restOff && restPeak !== restOff ? every(svc?.holidayPeakHeadway, svc?.holidayOffPeakHeadway) : (restOff ?? restPeak);
  return {
    first,
    last,
    frequency,
    note: text(svc?.note),
    windowVaries,
    frequencyVaries: v.includes('peakHeadway') || v.includes('offPeakHeadway'),
    // An end published only for weekdays bounds the weekend too, as in the planner (core/planner/timing dayTimetable).
    rest:
      restRuns || restVaries
        ? { first: svc?.holidayFirst ?? first, last: svc?.holidayLast ?? last, windowVaries: restVaries }
        : read && !windowVaries && (first || last) && !restFrequency // a frequency then says that it runs (綠2左 back)
          ? 'none'
          : null,
    restOnly: restRuns && !restVaries && !windowVaries && !first && !last,
    restFrequency,
  };
}
function directionDetail(index: StaticIndex, route: Route, direction: Direction, lang: Lang): RouteDirectionDetail {
  const rows = index.sequences[`${route.id}:${direction}`];
  const sequence = Array.isArray(rows) ? rows : [];
  const stops: RouteStopVisit[] = [];
  const firstAt = new Map<string, { occurrence: number; count: number }>();
  const seqSeen = new Map<number, RouteStopVisit>();
  let duplicateSeq = false;
  for (const v of sequence) {
    if (!v) continue;
    const locationId = text(v.locationId);
    const location = locationId ? (index.locations[locationId] ?? null) : null;
    const key = locationId ?? text(v.stopId) ?? '';
    const earlier = key ? firstAt.get(key) : undefined;
    const sourceSeq = Number.isFinite(v.seq) ? v.seq : null;
    const sameSeq = sourceSeq === null ? undefined : seqSeen.get(sourceSeq);
    // Preserve the occurrence's own name; only fall back to the location or an explicit placeholder.
    const nameZh = text(v.name) ?? text(location?.name) ?? tr(lang, '未命名站位', 'Unnamed stop');
    const nameEn = text(v.nameEn) ?? text(location?.nameEn);
    const name = nameFor(lang, nameZh, nameEn);
    const stop: RouteStopVisit = {
      occurrence: stops.length,
      seq: sourceSeq ?? stops.length,
      stopId: text(v.stopId) ?? '',
      locationId,
      location,
      name,
      nameZh,
      nameEn,
      duplicateSequence: sameSeq !== undefined,
      visitNumber: (earlier?.count ?? 0) + 1,
      repeated: earlier !== undefined,
      repeatOf: earlier?.occurrence ?? null,
      dropOffOnly: !!v.alightOnly,
      passBy: isPassBy({ name: nameZh }),
    };
    if (sameSeq) {
      sameSeq.duplicateSequence = true;
      duplicateSeq = true;
    } else if (sourceSeq !== null) seqSeen.set(sourceSeq, stop);
    if (key) firstAt.set(key, { occurrence: earlier?.occurrence ?? stop.occurrence, count: stop.visitNumber });
    stops.push(stop);
  }
  const originZh = text(direction === 0 ? route.departure : route.destination);
  const originEn = text(direction === 0 ? route.departureEn : route.destinationEn);
  const destinationZh = text(direction === 0 ? route.destination : route.departure);
  const destinationEn = text(direction === 0 ? route.destinationEn : route.departureEn);
  return {
    direction,
    available: stops.length > 0,
    origin: originZh ? nameFor(lang, originZh, originEn) : null,
    originZh: originZh ?? null,
    originEn: originEn ?? null,
    destination: destinationZh ? nameFor(lang, destinationZh, destinationEn) : null,
    destinationZh: destinationZh ?? null,
    destinationEn: destinationEn ?? null,
    stops,
    service: serviceInfo(route, direction, lang),
    duplicateSeq,
    branchChipOptions: branchChipOptions(undefined), // current providers only have a route-direction sequence
    loop: null,
  };
}
function attachLoop(index: StaticIndex, routeId: Id, dir: RouteDirectionDetail, other: RouteDirectionDetail) {
  const k = loopAfterLastStop(index, routeId, dir.direction);
  const rejoin = other.stops[k];
  if (k > 0 && rejoin) dir.loop = { direction: other.direction, stops: other.stops.slice(0, k), rejoin };
}

const pathCounts = new WeakMap<StaticIndex, Map<Id, number>>();
function countServicePaths(index: StaticIndex, routeId: Id): number {
  let counts = pathCounts.get(index);
  if (!counts) {
    counts = new Map();
    for (const id of Object.values(index.routeIdByPath ?? {})) counts.set(id, (counts.get(id) ?? 0) + 1);
    pathCounts.set(index, counts);
  }
  return counts.get(routeId) ?? 0;
}

/** Exact route id → its two separately modelled directions. Unknown ids return null; empty sequences are not fabricated. */
export function buildRouteDetail(index: StaticIndex, routeId: Id, lang: Lang = DEFAULT_LANG): RouteDetail | null {
  const route = index.routes[routeId];
  if (!route) return null;
  const directions = [directionDetail(index, route, 0, lang), directionDetail(index, route, 1, lang)] as [
    RouteDirectionDetail,
    RouteDirectionDetail,
  ];
  attachLoop(index, routeId, directions[0], directions[1]);
  attachLoop(index, routeId, directions[1], directions[0]);
  const variantLabels = new Map<string, string>();
  (route.variants ?? []).forEach((value, i) => {
    const name = text(value);
    if (name && !variantLabels.get(name)) variantLabels.set(name, text(route.variantsEn?.[i]) ?? '');
  });
  const variants = [...variantLabels.keys()];
  const variantsEn = [...variantLabels.values()];
  const mergedBranches = variants.length > 1 || directions.some(d => d.duplicateSeq);
  return {
    routeId,
    name: routeNameText(lang, text(route.name) ?? tr(lang, '未命名路線', 'Unnamed route'), route.nameEn),
    nameZh: text(route.name) ?? tr(lang, '未命名路線', 'Unnamed route'),
    nameEn: text(route.nameEn),
    operator: text(route.operator),
    operatorPhone: text(route.operatorPhone),
    fare: route.fare ?? null,
    tpass: route.tpass === true,
    variants,
    variantsEn,
    servicePathCount: countServicePaths(index, routeId),
    ...(route.servicePaths ? { servicePaths: route.servicePaths, servicePathsAt: index.builtAt } : {}),
    mergedBranches,
    branchNote: mergedBranches ? (lang === 'en' ? ROUTE_BRANCH_NOTE_EN : ROUTE_BRANCH_NOTE) : null,
    geometryNote: lang === 'en' ? ROUTE_GEOMETRY_NOTE_EN : ROUTE_GEOMETRY_NOTE,
    directions,
  };
}
