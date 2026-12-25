// features/plan/model: the journey planner sheet's pure parts: the options a plan shows, in the rider's words, and the lines
// each option draws on the map. Ryan's design of 2026-12-11: tapping a place opens its route options, with the sheet at about half
// height, the options in the sheet and their route lines on the map. Pure: no DOM, no map, no clock (times come from the plan).
//
// Honesty (AGENTS.md, "ETAs are load-bearing truth"): every time here is an estimate, so the trip length is "約" / "about"; a wait
// read from a live ETA says so, and one from a headway or a guess reads as frequency, never as a countdown.
import { decodePattern, fitsStops, type EncodedPattern } from '../../core/geometry/roadshapes';
import { taipeiClock } from '../../core/intercity-schedule';
import { distM } from '../../core/geo';
import { inCoverage } from '../../core/nearby';
import { nameFor, routeNameText, tr, type Lang } from '../../core/i18n';
import { lastSpoken } from '../../ui/last-tag';
import type { FirstRide } from '../../core/planner/first';
import {
  closes,
  CLOSING_GAIN_S,
  latest,
  GUESS_GAIN_S,
  unsure,
  type BusLeg,
  type Itinerary,
  type Leg,
  type LegEnd,
  type Plan,
  type RailLeg,
  type RideLeg,
  type WalkLeg,
} from '../../core/planner/router';
import { allRail, isPaleLine, LAST_NEAR_MS, LAST_SOON_MS, RAIL_KEEP_S } from '../../core/planner/rail';
import type { Later } from '../../core/planner/later';
import type { TripFare } from '../../core/fares/types';
import type { StaticIndex } from '../../core/types';
import { metroSearchKey } from '../../core/metro-station';
import { sideText } from '../../core/side-text';
import { passBysBetween } from '../../core/pass-by';
import type { PlanEndpoint } from '../../core/navigation';
import { PLAN_WALK_COLOR, type LonLat, type SemanticHighlight } from '../../renderer-api';

/** Where the rider is going: a place from search (place search's `poiId` and name), or a point. The old entry shape of `openPlan`. */
export interface PlanDestination {
  name: string;
  lat: number;
  lon: number;
  /** Place search's stable POI id (e.g. "n3495094870"); absent for a dropped pin. */
  poiId?: string;
}

/** A trip end's name as its row and the timeline show it: 你的位置, or the place's own name (約略位置 · for an estimated point). */
export function endpointName(e: PlanEndpoint | null, lang: Lang): string {
  if (!e) return '';
  if (e.kind === 'you') return tr(lang, '你的位置', 'Your location');
  if (e.kind === 'pin' && !e.name) return tr(lang, '地圖上的位置', 'Point on map');
  return e.approx ? tr(lang, `約略位置 · ${e.name}`, `Approximate · ${e.name}`) : e.name;
}

/**
 * When a ride's bus comes (the ride primitive's WHEN). Two families that share nothing, so a frequency never reads as a countdown:
 * live (a bare number, shown with a dot; `tight`: the rider may miss it) and estimate (`every` N min, the `first` train not out yet,
 * `unknown` frequency, `sched` a bus the timetable puts here N min after the trip starts, on its first ride (`tight` as for live), or `at` an estimated clock
 * time: by the timetable (`listed`), or a later bus whose prediction is live).
 */
export type RideWhen =
  | { kind: 'live'; min: number; tight: boolean }
  | { kind: 'every'; min: number }
  | { kind: 'first' }
  | { kind: 'unknown' }
  | { kind: 'at'; clock: string; listed?: true; tight?: true }
  /** By the timetable (along a city route, plus the ride there), so about, and never a live countdown. */
  | { kind: 'sched'; min: number; clock: string; tight?: true }
  /** A train near the end of service: the last one leaves at `clock` (`soon`: within 15 min of the planned platform time). */
  | { kind: 'last'; clock: string; soon: boolean }
  /** The same for a bus: the day's last is due at the stop about `clock`, by the route's published hours. `every`: others are due before it, this often. */
  | { kind: 'lastBus'; clock: string; soon: boolean; every?: number };

/** The ride primitive: which buses (the planned route first, then interchangeable ones), their colour, and when. */
export interface Ride {
  routes: string[];
  colorIndex: number;
  /** Null: not shown here (a later ride in an option row). */
  when: RideWhen | null;
  /**
   * A train (MRT design §4): `routes` is its line code, drawn as a round disc in the line's official `colour` (dark letters on a
   * `pale` one), and `toward` the terminus the rider can take (往 淡水). Its WHEN is always the timetable's, never live. Absent: a bus.
   */
  rail?: { colour: string; pale: boolean; toward: string; express: boolean };
  /** WHEN is the day's last bus's (core/last-bus), and no other route goes there as well. */
  last?: true;
}

/** The colour a ride is drawn in: a train's official line colour, a bus's palette slot. */
export const rideColour = (r: Ride, palette: (i: number) => string | undefined): string => r.rail?.colour || palette(r.colorIndex) || '';

/** An option row's trip as a sequence: walk marks (minutes, always approximate) and rides. */
export type SeqItem = { kind: 'walk'; min: number } | { kind: 'ride'; ride: Ride };

/** What an option is best at (the design review of 2026-12-11): each shown option carries at most one. */
export type OptionLabel = 'fastest' | 'fewestChanges' | 'direct' | 'leastWalking';

export interface OptionRow {
  /** Stable while the plan is: the option's routes and stops. */
  key: string;
  label: OptionLabel | null;
  /** "最快" / "Fastest"; empty without a label. */
  labelText: string;
  /** The first of several options: the one to take (`bestFirst`), 「建議」 / "Best", beside its label. */
  best?: true;
  /** Whole minutes door to door (at least 1), less any wait nobody can say (router.ts BusLeg.guess). */
  minutes: number;
  /** The headline. "約 37 分" / "About 37 min"; to be there by a time, "07:52 出發 · 08:31 到", and how long it takes in `arriveText`; with such a wait "約 32 分＋候車" / "About 32 min + wait". */
  durationText: string;
  /** "18:16 到" / "Arrive 18:16"; empty with such a wait. */
  arriveText: string;
  /** In place of the arrival: nobody publishes how often one of its buses comes. */
  unknownText?: string;
  /** The fare slot: "$30", "$15–30"; null unless every ride's fare is known (the row then shows nothing). */
  fareText: string | null;
  /** The trip as the row shows it: walks and rides, the first ride with its WHEN. */
  seq: SeqItem[];
  /** One of its buses is its route's last by its hours, and may be gone (`closingWords`). */
  closingText?: string;
  /** The whole row as one sentence, for screen readers (the row itself is icons and numbers). */
  aria: string;
}

/** Bus lines take palette slots in leg order; walks are drawn in the neutral slot. */
const WALK_COLOR = PLAN_WALK_COLOR;
const busColor = (i: number) => i % 4;

const minutesOf = (s: number) => Math.max(1, Math.round(s / 60));
/** Two options within this many seconds of each other are near-duplicates when the later one changes no less and walks barely more. */
export const SIMILAR_S = 5 * 60;
const SIMILAR_WALK_M = 200;
/** This much less walking (seconds) is worth arriving up to SIMILAR_S later. */
const BEST_WALK_GAIN_S = 5 * 60;
/** The easiest option keeps a place in the list when it is at most this much later than the soonest one shown. */
const EASY_KEEP_S = 45 * 60;
/** Walks this close (seconds) are the same walk. */
const SAME_WALK_S = 60;
/** At most this many options are shown. */
export const MAX_OPTIONS = 3;

/** A train ride's key without its positions: `metro:` + the service (`R-3:1`, `A-x:0:A21`) + `:` + the direction. */
const RAIL_SERVICE = /^(metro:[^-:]+)-.*:(\d+)$/;
/**
 * An option's shape: its rides in order, a bus by its route and direction, a train by its line and direction, without where they are
 * boarded or which of the line's services runs. The live pass can move a boarding by a stop or take a short-turn train, which changes
 * the option's key but not the option the rider chose.
 */
export function optionShape(key: string): string {
  return key
    .split('|')
    .filter(p => p !== 'w')
    .map(p => p.replace(/:\d+-\d+$/, '').replace(RAIL_SERVICE, '$1:$2'))
    .join('|');
}

/**
 * The option to select in a new set of rows. The rider's choice (`byUser`) is kept by its key, else by its rides; when it is not there
 * the best (first) row is selected and `gone` says so. An option the app picked is kept only while the plan is the same one
 * (`samePlan`: reworded, priced, hidden options shown); a new plan selects its best.
 */
export function pickOption(
  keys: readonly string[],
  was: string | null,
  byUser: boolean,
  samePlan: boolean,
): { key: string | null; gone: boolean } {
  const kept =
    was && (byUser || samePlan)
      ? (keys.find(k => k === was) ?? (byUser ? keys.find(k => optionShape(k) === optionShape(was)) : undefined))
      : undefined;
  return { key: kept ?? keys[0] ?? null, gone: byUser && !!was && !kept && keys.length > 0 };
}

function legKey(l: Leg): string {
  return l.kind === 'walk' ? 'w' : `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}`;
}
/** The rides, bus or train. */
const busesOf = (it: Itinerary) => it.legs.filter((l): l is RideLeg => l.kind !== 'walk');
const walksOf = (it: Itinerary) => it.legs.filter((l): l is WalkLeg => l.kind === 'walk');
/** Metres on foot: along the walking map where a walk used it, else the straight line. */
const walkM = (it: Itinerary) => walksOf(it).reduce((m, w) => m + (w.walk?.m ?? w.straightM), 0);
/**
 * When an option would arrive if every bus with an unknown wait came at once: the soonest that can be said of it. After such a bus, the
 * wait for one with a time of its own is as unknown (it was worked out from the guess); the average wait of a frequency holds.
 */
const soonestArrival = (it: Itinerary) => {
  let after = false;
  let ms = 0;
  for (const l of it.legs) {
    if (l.kind !== 'bus') continue;
    if (l.guess || (after && l.wait !== 'headway')) ms += l.departAt - l.readyAt;
    after ||= !!l.guess;
  }
  return it.arriveAt - ms;
};
/** How long it takes, less those waits. */
const shortest = (it: Itinerary) => soonestArrival(it) - it.departAt;
const guesses = (it: Itinerary) => busesOf(it).filter(b => b.wait === 'unknown').length;
const roundM = (m: number) => (m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50);
const routeName = (index: Pick<StaticIndex, 'routes'>, id: string, lang: Lang) => {
  const r = index.routes[id];
  return r ? routeNameText(lang, r.name, r.nameEn) : id;
};
const stopName = (index: Pick<StaticIndex, 'locations'>, id: string, lang: Lang) => {
  const l = index.locations[id];
  return l ? nameFor(lang, l.name, l.nameEn) : '';
};
/** A stop's name: an MRT station's own (the bus index does not know stations), else the bus stop's. */
const endStopName = (index: Pick<StaticIndex, 'locations'>, e: LegEnd & { kind: 'stop' }, lang: Lang) =>
  e.station ? nameFor(lang, e.station.zh, e.station.en) : stopName(index, e.locationId, lang);
/** The stations that share their name with the metro line's building of the same complex, a walk away, and what tells them apart. */
export const NAMED_TWICE: Readonly<Record<string, readonly [string, string]>> = {
  'metro:A1': ['機場捷運', 'Airport MRT'],
  'metro:A2': ['機場捷運', 'Airport MRT'],
  'metro:Y16': ['環狀線', 'Circular line'],
  'metro:V01': ['淡海輕軌', 'Danhai LRT'],
};
/** A station's name where the rider boards or gets off there, which building included: 台北車站（機場捷運）. */
export function withBuilding(name: string, locationId: string, lang: Lang): string {
  const b = NAMED_TWICE[locationId];
  return b ? tr(lang, `${name}（${b[0]}）`, `${name} (${b[1]})`) : name;
}
/** Where a walk meets a station: its exit on the street side, else the stop's own point. */
const streetPoint = (e: LegEnd) => (e.kind === 'stop' && e.exitAt ? e.exitAt : e);
/** "，出口 3" / ", exit 3" for a station's exit, else nothing. */
const exitWords = (exit: string | undefined, lang: Lang) => (exit ? tr(lang, `，${exit} 號出口`, `, exit ${exit}`) : '');

/** A walk this short (seconds) is left out of an option row's sequence. */
const SEQ_WALK_MIN_S = 2 * 60;

/** The ride primitive for a bus or train leg. `first`: the trip's first ride (a live wait is a countdown from the trip's start). */
export function rideOf(
  l: RideLeg,
  index: Pick<StaticIndex, 'routes'>,
  lang: Lang,
  colorIndex: number,
  first: boolean,
  tripDepartAt: number,
): Ride {
  if (l.kind === 'rail') return railRide(l, lang, colorIndex);
  const routes = [l.routeId, ...(l.alsoRoutes ?? [])].map(id => routeName(index, id, lang));
  let when: RideWhen;
  if (l.wait === 'live')
    when = first
      ? { kind: 'live', min: Math.max(0, Math.round((l.departAt - tripDepartAt) / 60_000)), tight: !!l.tight }
      : { kind: 'at', clock: taipeiClock(l.departAt) };
  // A published departure (a scheduled coach, or a city bus listed for the day): minutes from the trip's start on the first ride (as the
  // route page counts them) when it is within the hour, else its clock time. An estimate either way, never a live countdown.
  else if (l.wait === 'timetable')
    when =
      first && l.departAt - tripDepartAt < 3600_000
        ? {
            kind: 'sched',
            min: Math.max(0, Math.round((l.departAt - tripDepartAt) / 60_000)),
            clock: taipeiClock(l.departAt),
            ...(l.tight ? { tight: true as const } : {}),
          }
        : { kind: 'at', clock: taipeiClock(l.departAt), listed: true };
  else if (l.lastBusAt !== undefined && l.maxWaitS !== undefined)
    when = {
      kind: 'lastBus',
      clock: taipeiClock(l.lastBusAt),
      soon: l.lastBusAt - l.readyAt <= LAST_SOON_MS,
      ...(l.headwayS !== undefined && l.lastBusAt - l.readyAt >= l.headwayS * 1000
        ? { every: Math.max(1, Math.round(l.headwayS / 60)) }
        : {}),
    };
  else if (l.headwayS !== undefined) when = { kind: 'every', min: Math.max(1, Math.round(l.headwayS / 60)) };
  // No longest wait: not a frequency or a guess, but the day's first bus, by the route's published hours.
  else if (l.maxWaitS === undefined) when = { kind: 'at', clock: taipeiClock(l.departAt), listed: true };
  else when = { kind: 'unknown' };
  return { routes, colorIndex, when, ...(l.last && routes.length === 1 ? { last: true as const } : {}) };
}

/**
 * The ride of an option, its `n`th. After a bus with an unknown wait nobody can say when the rider is at the next stop, so a clock time
 * there is left out; a frequency and a last train still hold.
 */
function rideIn(it: Itinerary, l: RideLeg, index: Pick<StaticIndex, 'routes'>, lang: Lang, n: number): Ride {
  const ride = rideOf(l, index, lang, busColor(n), n === 0, it.departAt);
  const after = it.legs.slice(0, it.legs.indexOf(l)).some(p => p.kind === 'bus' && p.guess);
  return after && ride.when?.kind === 'at' ? { ...ride, when: null } : ride;
}

/** A train: its line's disc and the timetable's frequency (or the first train, or the last), never a countdown. */
function railRide(l: RailLeg, lang: Lang, colorIndex: number): Ride {
  const gap = l.lastTrainAt !== undefined ? l.lastTrainAt - l.readyAt : Infinity;
  const when: RideWhen =
    gap <= LAST_NEAR_MS
      ? { kind: 'last', clock: taipeiClock(l.lastTrainAt!), soon: gap <= LAST_SOON_MS }
      : l.headwayS !== undefined
        ? { kind: 'every', min: Math.max(1, Math.round(l.headwayS / 60)) }
        : { kind: 'first' };
  return {
    routes: [l.line],
    colorIndex,
    when,
    rail: { colour: l.colour, pale: isPaleLine(l.line), toward: nameFor(lang, l.toward.zh, l.toward.en), express: l.express },
  };
}

/** At night, the first departure that gets there, for the screen that says nothing runs now. */
export interface FirstOption {
  /** Plan the trip for this time to see it (epoch ms). */
  leaveAt: number;
  ride: Ride;
  /** "明天" / "tomorrow" (empty today), and "05:20". */
  day: string;
  clock: string;
  /** Where it is boarded, and when the trip arrives (empty with a later bus whose wait is unknown). */
  stop: string;
  arrive: string;
}

export function firstOption(f: FirstRide, index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang, now: number): FirstOption {
  const { dayOffset, hhmm } = leaveAtParts(f.ride.departAt, now);
  return {
    leaveAt: f.leaveAt,
    ride: rideOf(f.ride, index, lang, busColor(0), true, f.itinerary.departAt),
    day: dayOffset === 1 ? tr(lang, '明天', 'tomorrow') : dayOffset > 1 ? dayChip(dayOffset, now, lang).text : '',
    clock: hhmm,
    stop: endStopName(index, f.ride.from, lang),
    arrive: unsure(f.itinerary) ? '' : taipeiClock(f.itinerary.arriveAt),
  };
}

/** The routes of a ride in words: "903 或 212", or the train's line and direction. */
export function rideNames(r: Ride, lang: Lang): string {
  const rail = r.rail;
  return rail
    ? tr(
        lang,
        `捷運 ${r.routes[0]} 線${rail.express ? '直達車' : ''}往 ${rail.toward}`,
        `MRT ${r.routes[0]} line${rail.express ? ' express' : ''} toward ${rail.toward}`,
      )
    : r.routes.join(tr(lang, ' 或 ', ' or '));
}

/** The ride in words: "搭 903 或 212，3 分後到站（即時）". */
export function rideSpoken(r: Ride, lang: Lang): string {
  const who = rideNames(r, lang);
  const w = r.when;
  const last = w ? lastSpoken(r.last, lang) : '';
  const when = !w
    ? ''
    : w.kind === 'live'
      ? tr(
          lang,
          `，${w.min} 分後到站（即時）${w.tight ? '，可能趕不上' : ''}`,
          `, in ${w.min} min (live)${w.tight ? ', you might miss it' : ''}`,
        )
      : w.kind === 'every'
        ? tr(lang, `，約每 ${w.min} 分一班（不是即時到站時間）`, `, about every ${w.min} min (not a live time)`)
        : w.kind === 'first'
          ? tr(lang, '，等首班車', ', waiting for the first train')
          : w.kind === 'unknown'
            ? tr(lang, '，班距未公布', ', frequency not published')
            : w.kind === 'last'
              ? tr(lang, `，末班車 ${w.clock}`, `, last train ${w.clock}`)
              : w.kind === 'lastBus'
                ? (w.every ? tr(lang, `，約每 ${w.every} 分一班`, `, about every ${w.every} min`) : '') +
                  tr(lang, `，末班公車約 ${w.clock} 到站`, `, last bus about ${w.clock}`)
                : w.kind === 'sched'
                  ? (w.min < 1
                      ? tr(lang, '，時刻表即將發車', ', scheduled to leave soon')
                      : tr(lang, `，依時刻表約 ${w.min} 分後到站`, `, in about ${w.min} min by the timetable`)) +
                    (w.tight ? tr(lang, '，可能趕不上', ', you might miss it') : '')
                  : w.listed
                    ? tr(lang, `，依時刻表約 ${w.clock} 到站`, `, about ${w.clock} by the timetable`) +
                      (w.tight ? tr(lang, '，可能趕不上', ', you might miss it') : '')
                    : tr(lang, `，預計約 ${w.clock} 上車`, `, boarding about ${w.clock}`);
  return tr(lang, `搭 ${who}${when}${last}`, `Take ${who}${when}${last}`);
}

/**
 * A walk in words. A straight-line estimate says so: "步行約 10 分（直線約 600 公尺，為估計）". A walk by the walking map gives its
 * length along it: "步行約 10 分（約 750 公尺，依步道地圖）". Both stay approximate.
 */
export function walkSpoken(min: number, w: Pick<WalkLeg, 'straightM' | 'walk' | 'platformS'>, lang: Lang): string {
  // A walk to or from an MRT platform: the minutes between street and platform are in its time, and said.
  const p = w.platformS ? Math.round(w.platformS / 60) : 0;
  const plat = p ? tr(lang, `，含進出站約 ${p} 分`, `, including about ${p} min between street and platform`) : '';
  if (w.walk?.source === 'routed') {
    const m = roundM(w.walk.m);
    return tr(
      lang,
      `步行約 ${min} 分（約 ${m} 公尺，依步道地圖${plat}）`,
      `Walk about ${min} min (about ${m} m along mapped walkways${plat})`,
    );
  }
  const m = roundM(w.straightM);
  return tr(
    lang,
    `步行約 ${min} 分（直線約 ${m} 公尺，為估計${plat}）`,
    `Walk about ${min} min (about ${m} m in a straight line, estimated${plat})`,
  );
}

/** A change of MRT line inside a station in words: the published minutes, or the app's estimate, and the gates when it passes them. */
export function changeSpoken(min: number, c: NonNullable<WalkLeg['change']>, lang: Lang): string {
  return (
    tr(lang, `站內轉乘步行約 ${min} 分`, `About ${min} min on foot inside the station`) +
    (c.estimated ? tr(lang, '（估計）', ' (estimated)') : '') +
    (c.throughGates ? tr(lang, '，需出站再進站', ', out through the gates and in again') : '')
  );
}

/** The walk between a station's two buildings at a trip's start (`board`: to its first train) or end, in words. */
function buildingsSpoken(min: number, c: NonNullable<WalkLeg['change']>, board: boolean, lang: Lang): string {
  return (
    tr(lang, `步行約 ${min} 分`, `Walk about ${min} min`) +
    (c.estimated ? tr(lang, '（估計）', ' (estimated)') : '') +
    (board ? tr(lang, '，需出站再進站', ', exit and re-enter the gates') : '')
  );
}

const pickLL = (p: { lat: number; lon: number }) => ({ lat: p.lat, lon: p.lon });

/** The options a plan shows: near-duplicates hidden, at most MAX_OPTIONS, each with what it is best at. */
export interface PresentedPlan {
  options: { row: OptionRow; itinerary: Itinerary }[];
  /** How many options were left out: like a shown one, or beyond MAX_OPTIONS. */
  hidden: number;
}

/** Ends the key of the option for a bus leaving now (`Plan.leaving`): the surer one for its next departure has the same rides. */
const LEAVING_KEY = '|leaving';

/** An option's fare, when fare data exists (the fares workstream; none ships yet): null leaves the row's fare slot empty. */
export type FareOf = (it: Itinerary) => FareQuote | null;

export function presentPlan(
  plan: Plan,
  index: Pick<StaticIndex, 'routes' | 'locations'>,
  lang: Lang,
  showAll = false,
  fareOf: FareOf = () => null,
  /** The walk of a very short trip: shown whatever is like it, with only what arrives before it. */
  always?: Itinerary,
  now = plan.arriveBy ?? 0,
): PresentedPlan {
  // What "sooner" is: arriving, or with a time to be there by, how late it leaves.
  const byThen = plan.arriveBy !== undefined;
  const time = (it: Itinerary) => (byThen ? -it.departAt : it.arriveAt);
  const beatsIt = (it: Itinerary) => !always || it === always || time(it) < time(always);
  const all = plan.itineraries.filter(beatsIt);
  // Keep the better of two near-duplicates: fewer changes, then fewer guessed waits, then sooner.
  const byQuality = [...all].sort(
    (a, b) => a.transfers - b.transfers || guesses(a) - guesses(b) || time(a) - time(b) || walkM(a) - walkM(b),
  );
  const kept: Itinerary[] = [];
  for (const it of byQuality) {
    // An all-rail option is never hidden behind one that uses a bus (router.ts RAIL_KEEP_S): the train is the predictable choice.
    const similar = kept.some(
      k =>
        Math.abs(time(k) - time(it)) <= SIMILAR_S * 1000 &&
        k.transfers <= it.transfers &&
        walkM(k) <= walkM(it) + SIMILAR_WALK_M &&
        !(allRail(it) && !allRail(k)) &&
        // Nor one they can catch behind one they may miss. One with an unknown wait and one whose times are known are never alike.
        !(mayMiss(k) && !mayMiss(it)) &&
        !(closes(k) && !closes(it)) &&
        unsure(k) === unsure(it),
    );
    if (!similar || showAll || it === always) kept.push(it);
  }
  // The options whose times are known, then those with an unknown wait, but for one that is sooner than every known one even at its longest
  // wait: that one leads. In each, sooner first; within SIMILAR_S, the one with fewer guessed waits first.
  const soonestKnown = Math.min(...all.filter(it => !unsure(it)).map(time));
  const surely = (it: Itinerary) => !byThen && soonestKnown < Infinity && unsure(it) && latest(it) < soonestKnown - GUESS_GAIN_S * 1000;
  const rank = (it: Itinerary) => (!unsure(it) ? 1 : surely(it) ? 0 : 2);
  kept.sort((a, b) =>
    rank(a) !== rank(b)
      ? rank(a) - rank(b)
      : Math.abs(time(a) - time(b)) <= SIMILAR_S * 1000 && guesses(a) !== guesses(b)
        ? guesses(a) - guesses(b)
        : time(a) - time(b),
  );
  // A last bus that may have passed goes below every way without one that arrives up to CLOSING_GAIN_S later.
  for (const it of kept.filter(closes).reverse()) {
    const after = kept.map(o => !closes(o) && time(o) - time(it) <= CLOSING_GAIN_S * 1000).lastIndexOf(true);
    const i = kept.indexOf(it);
    if (after > i) kept.splice(after, 0, ...kept.splice(i, 1));
  }
  bestFirst(kept, time, soonestKnown);
  const shown = showAll ? kept : kept.slice(0, MAX_OPTIONS);
  // The best all-rail option keeps a place when the faster ones fill the list, if it arrives within RAIL_KEEP_S of the soonest shown.
  // It takes the place of the slowest shown option with as many changes or more, never one with fewer.
  const train = kept.find(allRail);
  if (train && !shown.some(allRail) && shown.length && time(train) - Math.min(...shown.map(time)) <= RAIL_KEEP_S * 1000) {
    let i = shown.length - 1;
    while (i > 0 && shown[i]!.transfers < train.transfers) i--;
    // The train comes after every shown option in the sort, so it goes last. The first option keeps its place.
    if (i > 0) {
      shown.splice(i, 1);
      shown.push(train);
    }
  }
  // So does the easiest: no more changes than any shown, and BEST_WALK_GAIN_S less on foot than those they can count on. An unknown wait
  // only when the first has one too.
  if (!showAll && shown.length === MAX_OPTIONS) {
    const changes = Math.min(...shown.map(it => it.transfers));
    const counted = shown.filter(it => !mayMiss(it) && !closes(it));
    const walkS = Math.min(...(counted.length ? counted : shown).map(it => it.walkS));
    const easier = kept.filter(
      it =>
        !shown.includes(it) &&
        it.transfers <= changes &&
        walkS - it.walkS >= BEST_WALK_GAIN_S &&
        !closes(it) &&
        (!unsure(it) || unsure(shown[0]!)) &&
        time(it) - Math.min(...shown.map(time)) <= EASY_KEEP_S * 1000,
    );
    // Of those with about the least walking, the soonest, and one they can catch before one they may miss.
    const least = Math.min(...easier.map(it => it.walkS));
    const easy = easier
      .filter(it => it.walkS <= least + SAME_WALK_S)
      .sort((a, b) => Number(mayMiss(a)) - Number(mayMiss(b)) || time(a) - time(b))[0];
    // In place of the last one, but for the only train of the list.
    const only = shown.filter(allRail).length === 1;
    const i = only && allRail(shown.at(-1)!) ? shown.length - 2 : shown.length - 1;
    if (easy) shown.splice(i, 1, easy);
    shown.sort((a, b) => kept.indexOf(a) - kept.indexOf(b));
  }
  if (always && !shown.includes(always)) shown[shown.length - 1] = always;
  const leaving = plan.leaving && beatsIt(plan.leaving) ? plan.leaving : undefined;
  const labels = optionLabels(shown, Math.min(...all.map(shortest)), leaving);
  // A known one is not the best when one with an unknown wait (shown, or folded away) is sooner even at its longest wait.
  const beaten = !byThen && shown.length > 0 && all.some(it => unsure(it) && latest(it) < shown[0]!.arriveAt - GUESS_GAIN_S * 1000);
  const several = !beaten && (shown.length > 1 || !!leaving);
  // One that leaves on another day than the one to be there: each says its day.
  const otherDay = byThen && shown.some(it => taipeiMidnight(it.departAt) !== taipeiMidnight(plan.arriveBy!));
  const options = shown.map((it, i) => ({
    row: optionRow(
      it,
      index,
      lang,
      labels[i] ?? null,
      fareOf(it),
      several && i === 0,
      byThen ? (otherDay ? leaveDay(it, now, lang) : '') : null,
    ),
    itinerary: it,
  }));
  // The bus the rider may just miss: second, below the best they can count on, and beyond MAX_OPTIONS. With an unknown wait later on it
  // comes after every option whose times are known; with none it stays second even below an unknown wait, for the first is what Start takes.
  if (leaving) {
    const row = optionRow(leaving, index, lang, null, fareOf(leaving));
    const at = unsure(leaving) ? Math.max(1, shown.filter(it => rank(it) < 2).length) : 1;
    options.splice(at, 0, { row: { ...row, key: row.key + LEAVING_KEY }, itinerary: leaving });
  }
  return {
    options,
    hidden: all.length - shown.length,
  };
}

/** The day it leaves: 今天, 明天 週五. */
const leaveDay = (it: Itinerary, now: number, lang: Lang): string => dayChip(leaveAtParts(it.departAt, now).dayOffset, now, lang).text;

/** The rider may miss its first bus. */
const mayMiss = (it: Itinerary): boolean => {
  const first = busesOf(it)[0];
  return first?.kind === 'bus' && !!first.tight;
};

/**
 * Puts first the option a person would take, not the fastest by a minute: of those arriving within SIMILAR_S of the `soonest` (shown or
 * folded away), the one with the least walking when that saves BEST_WALK_GAIN_S; with equal walking, the one with fewer changes. One with
 * more changes than another of them must save BEST_WALK_GAIN_S for each change more, on foot and in `time` together (later counts against
 * it). Never one that rests on more guessed waits than the first, or whose times are not known. When the rider may miss the first one's
 * bus, the choice is among those they can catch without walking BEST_WALK_GAIN_S more, if there are any. The others keep their order.
 * `time`: when an option arrives, or how early it leaves.
 */
function bestFirst(sorted: Itinerary[], time: (it: Itinerary) => number, soonest: number): void {
  const top = sorted[0];
  if (!top || unsure(top)) return;
  const near = sorted.filter(
    it => it === top || (!unsure(it) && !closes(it) && time(it) - soonest <= SIMILAR_S * 1000 && guesses(it) <= guesses(top)),
  );
  const sure = near.filter(it => !mayMiss(it) && (!mayMiss(top) || it.walkS < top.walkS + BEST_WALK_GAIN_S));
  const choice = sure.length ? sure : near;
  const cost = (it: Itinerary) => it.walkS + time(it) / 1000;
  const pool = choice.filter(it =>
    choice.every(o => it.transfers <= o.transfers || cost(o) - cost(it) >= (it.transfers - o.transfers) * BEST_WALK_GAIN_S),
  );
  const first = pool[0]!;
  const least = Math.min(...pool.map(it => it.walkS));
  // What it saves on foot is against the soonest, also when that one is out for its changes, or the first of the rest if that walks more.
  const walkS = Math.max(first.walkS, choice[0]!.walkS) - least >= BEST_WALK_GAIN_S ? least : first.walkS;
  const best = pool
    .filter(it => it.walkS <= walkS + SAME_WALK_S)
    .sort((a, b) => a.transfers - b.transfers || Number(b === first) - Number(a === first) || time(a) - time(b))[0]!;
  sorted.splice(sorted.indexOf(best), 1);
  sorted.unshift(best);
}

/**
 * `soonest`: how long the shortest option takes, shown or folded away as similar; one with an unknown wait, if its bus came at once.
 * `leaving`: a bus the rider may miss, shown beside these: it takes no label, and no option is called best at what it is better at.
 */
function optionLabels(its: readonly Itinerary[], soonest: number, leaving?: Itinerary): (OptionLabel | null)[] {
  const out: (OptionLabel | null)[] = its.map(() => null);
  if (its.length < 2) return out;
  const take = (label: OptionLabel, score: (it: Itinerary) => number) => {
    const best = Math.min(...its.map(score));
    const winners = its.map((it, i) => (score(it) === best ? i : -1)).filter(i => i >= 0);
    // A label means something only when it is not everyone's.
    if (winners.length === its.length || (leaving && score(leaving) < best)) return;
    const i = winners.find(w => out[w] === null);
    if (i !== undefined) out[i] = label;
  };
  // "Fastest" must hold against the folded options too: no label when one of them takes a minute or more less than every shown one.
  // Nor when one with an unknown wait could: such an option is never called the fastest itself.
  const known = (it: Itinerary) => (unsure(it) ? Infinity : it.arriveAt - it.departAt);
  if (Math.min(...its.map(known)) - soonest < 60_000) take('fastest', known);
  // Much less walking than every other one says more of an option than "direct", which its one bus shows.
  const walks = (it: Itinerary) => Math.round(it.walkS / 60);
  const [least, next] = its.map(it => it.walkS).sort((a, b) => a - b);
  if (next! - least! >= BEST_WALK_GAIN_S) take('leastWalking', walks);
  const fewest = Math.min(...its.map(it => it.transfers));
  take(fewest === 0 && its.some(it => busesOf(it).length > 0) ? 'direct' : 'fewestChanges', it => (busesOf(it).length ? it.transfers : 99));
  if (!out.includes('leastWalking')) take('leastWalking', walks);
  return out;
}

const LABEL_TEXT: Record<OptionLabel, [string, string]> = {
  fastest: ['最快', 'Fastest'],
  fewestChanges: ['轉乘最少', 'Fewest changes'],
  direct: ['直達', 'Direct'],
  leastWalking: ['走路最少', 'Least walking'],
};

export function optionRow(
  it: Itinerary,
  index: Pick<StaticIndex, 'routes' | 'locations'>,
  lang: Lang,
  label: OptionLabel | null = null,
  fare: FareQuote | null = null,
  best = false,
  /** Planned to be there by a time: the card leads with when to leave (on this day, "" when it needs no saying), then says how long it takes. */
  day: string | null = null,
): OptionRow {
  const minutes = minutesOf(shortest(it) / 1000);
  // A guessed wait is no part of what the card says: "＋候車" for it, and no arrival time.
  const open = unsure(it);
  const at = taipeiClock(it.arriveAt);
  const takes = open
    ? tr(lang, `約 ${minutes} 分＋候車`, `About ${minutes} min + wait`)
    : tr(lang, `約 ${minutes} 分`, `About ${minutes} min`);
  const arrives = open ? '' : tr(lang, `${at} 到`, `Arrive ${at}`);
  const byThen = day !== null;
  const leave = `${day ? `${tr(lang, day, day.replace(/^To/, 'to'))} ` : ''}${taipeiClock(it.departAt)}`;
  const leaves = tr(lang, `${leave} 出發`, `Leave ${leave}`) + (open ? '' : ` · ${arrives.replace('Arrive', 'arrive')}`);
  const [durationText, arriveText] = byThen ? [leaves, takes] : [takes, arrives];
  const buses = busesOf(it);
  // "Best" beside "might miss it", or beside a time nobody knows, would contradict itself. A listed bus they may miss takes no label at
  // all: the card says so in its place (view.ts optionHtml).
  const closing = buses.find(l => l.kind === 'bus' && l.closing);
  const maybe = buses.find(l => l.kind === 'bus' && l.maybeLast);
  const closingText =
    (closing?.kind === 'bus' && closingWords(closing, index, lang, it.departAt)) ||
    (maybe?.kind === 'bus'
      ? tr(lang, `${routeName(index, maybe.routeId, lang)} 可能是末班`, `This ${routeName(index, maybe.routeId, lang)} may be the last`)
      : '');
  if (open || closes(it)) best = false;
  if (mayMiss(it)) {
    best = false;
    if (buses[0]!.wait === 'timetable') label = null;
  }
  const seq: SeqItem[] = [];
  const spoken: string[] = [];
  let ri = 0;
  it.legs.forEach((l, i) => {
    if (l.kind === 'walk') {
      const min = minutesOf((l.arriveAt - l.departAt) / 1000);
      spoken.push(
        !l.change
          ? walkSpoken(min, l, lang)
          : i && i < it.legs.length - 1
            ? changeSpoken(min, l.change, lang)
            : buildingsSpoken(min, l.change, !i, lang),
      );
      if (!buses.length || (l.arriveAt - l.departAt) / 1000 >= SEQ_WALK_MIN_S) seq.push({ kind: 'walk', min });
      return;
    }
    const ride = rideIn(it, l, index, lang, ri);
    // A later ride's time is in the steps alone, but not that it is the day's last train or bus: known before pressing Start.
    const ends = ride.when?.kind === 'last' || ride.when?.kind === 'lastBus';
    seq.push({ kind: 'ride', ride: ri === 0 || ends ? ride : { ...ride, when: null } });
    const stop = withBuilding(endStopName(index, l.from, lang), l.from.locationId, lang);
    spoken.push(rideSpoken(ride, lang) + (stop ? tr(lang, `，在 ${stop} 上車`, `, board at ${stop}`) : ''));
    ri++;
  });
  const fareWords = fareRowText(fare, lang);
  const aria = [
    best ? tr(lang, '建議', 'Best') : '',
    label ? tr(lang, ...LABEL_TEXT[label]) : '',
    byThen ? tr(lang, `${leave} 出發`, `leave ${leave}`) : '',
    // The card's "+" and its missing time, in words: a screen reader may skip the sign.
    open
      ? tr(lang, `約 ${minutes} 分，另加候車時間，抵達時間不明`, `about ${minutes} min plus waiting time, arrival time unknown`)
      : `${takes.replace('About', 'about')}${tr(lang, '，', ', ')}${arrives.replace('Arrive', 'arrive')}`,
    fareWords ? tr(lang, `票價 ${fareWords}`, `fare ${fareWords}`) : '',
  ]
    .filter(Boolean)
    .join(tr(lang, '，', ', '))
    .concat(tr(lang, '。', '. '), spoken.join(tr(lang, '；', '; ')), closingText && tr(lang, '。', '. ') + closingText);
  return {
    key: it.legs.map(legKey).join('|'),
    label,
    labelText: label ? tr(lang, ...LABEL_TEXT[label]) : '',
    ...(best ? { best: true as const } : {}),
    minutes,
    durationText,
    arriveText,
    ...(open ? { unknownText: tr(lang, '班距未公布', 'Frequency not published') } : {}),
    fareText: fareRowText(fare, lang),
    seq,
    ...(closingText ? { closingText } : {}),
    aria,
  };
}

/**
 * That a ride's bus is the route's last by its hours, and may be gone: "92's last bus leaves at 22:45. It may have passed." '' for any other.
 * `named`: false beside the route's own badge.
 */
export function closingWords(l: BusLeg, index: Pick<StaticIndex, 'routes'>, lang: Lang, now: number, named = true): string {
  if (!l.closing) return '';
  const at = taipeiClock(l.closing.at);
  const name = routeName(index, l.routeId, lang);
  const gone = l.closing.gone || (now >= l.closing.at && !named);
  // Still to leave: when it is due at the rider's own stop is named instead (`lastBusAt`).
  if (!gone && l.lastBusAt !== undefined) return '';
  const left = now >= l.closing.at;
  // It leaves after now but before the rider is at the stop.
  const may = !gone
    ? ''
    : left
      ? tr(lang, '，可能已經過站', ' It may have passed.')
      : tr(lang, '，你到站時可能已經過站', ' It may have passed by the time you get there.');
  return (
    tr(
      lang,
      `${named ? `${name} ` : ''}末班 ${at} 發車`,
      `${named ? `${name}'s last` : 'Last'} bus ${left ? 'was due to leave' : 'leaves'} at ${at}.`,
    ) + may
  );
}

/**
 * An option's adult e-ticket fare in whole NT dollars (trip setup design 2.5). `known`: every ride priced; `range`: a ride's sections
 * depend on a buffer zone; `partial`: some rides have no fare (`min` to `max` sums the known ones); `unknown`: none priced. A tariff, not an
 * estimate, so it is never "約".
 */
export type FareQuote = (
  | { kind: 'known'; total: number }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'partial'; min: number; max: number; unknownRides: number }
  | { kind: 'unknown' }
) & {
  /** A discount may apply that the app cannot confirm (a designated transfer, a cross-city welfare rule): the price may be lower. */
  maybeLess?: boolean;
  /** Part of the range is a coach's or another city's bus's, whose fare depends on how far one rides. */
  byDistance?: boolean;
};

/** The fare engine's answer (core/fares TripFare) as the sheet shows it: one figure, a range, the known part, or nothing. */
export function fareQuote(t: TripFare): FareQuote {
  const maybeLess = t.possible.length > 0 ? { maybeLess: true } : {};
  const byDistance = t.legs.some(l => l.fare.price && l.fare.reasons.includes('distanceBased')) ? { byDistance: true } : {};
  const { status, amount, known, unknownLegs } = t.total;
  if ((status === 'exact' || status === 'estimated') && amount)
    return amount.min === amount.max
      ? { kind: 'known', total: amount.min, ...maybeLess }
      : { kind: 'range', min: amount.min, max: amount.max, ...maybeLess, ...byDistance };
  if (status === 'partial') return { kind: 'partial', min: known.min, max: known.max, unknownRides: unknownLegs, ...maybeLess };
  return { kind: 'unknown' };
}

/**
 * The option row's fare slot: what the whole trip costs, so options compare by it. Null when any ride's fare is unknown: the known part
 * alone ("$20 起" for an MRT ride before a coach) reads as the trip's price. The timeline's fare line says what is known and what is not.
 */
export function fareRowText(q: FareQuote | null, lang: Lang): string | null {
  if (!q) return null;
  switch (q.kind) {
    case 'known':
      return tr(lang, `$${q.total}`, `NT$${q.total}`);
    case 'range':
      return tr(lang, `$${q.min}–${q.max}`, `NT$${q.min}–${q.max}`);
    case 'partial':
    case 'unknown':
      return null;
  }
}

/** The adult card fare, and that other tickets (senior, student, single) cost something else. */
const farePaidBy = (price: string, lang: Lang, byDistance = false) =>
  tr(
    lang,
    `$${price}${byDistance ? ' · 依搭乘距離' : ''} · 全票・電子票證 · 其他票種票價不同`,
    `NT$${price}${byDistance ? ' · depends on distance' : ''} · adult, card · other tickets differ`,
  );

/** The timeline's fare line: the fare, or the known part of it and how many rides have no known fare. */
export function fareSummaryText(q: FareQuote, lang: Lang): string {
  if (q.kind === 'unknown') return tr(lang, '車資未知', 'Fare unknown');
  let base: string;
  if (q.kind === 'known') base = farePaidBy(`${q.total}`, lang);
  else if (q.kind === 'range') base = farePaidBy(`${q.min}–${q.max}`, lang, q.byDistance);
  else {
    const n = q.unknownRides;
    const rides = n === 1 ? 'ride' : 'rides';
    const part = q.min === q.max ? `$${q.min}` : `$${q.min}–${q.max}`;
    // A known part of $0 (a transfer discount took it to nothing) is left out: it would read as a free trip.
    base =
      q.max <= 0
        ? tr(lang, `${n} 段車資未知`, `Fare unknown for ${n} ${rides}`)
        : tr(lang, `已知車資 ${part} · 另 ${n} 段車資未知`, `Known fares NT${part} · fare unknown for ${n} ${rides}`);
  }
  return q.maybeLess ? `${base}${tr(lang, ' · 可能有轉乘優惠', ' · a transfer discount may apply')}` : base;
}

/**
 * One step of the selected option's timeline: a rail of places, walks and rides with no sentences (Ryan, 2026-12-11: "show, don't
 * tell"). A change of bus is part of the ride it leads to (`change`). The words live in `aria`.
 */
export type PlanStep =
  | {
      kind: 'place';
      name: string;
      role: 'origin' | 'alight' | 'destination';
      /** The start is the rider's own location: marked as that, not as a chosen place. */
      you?: true;
      /** "約 20:30" at the destination only. */
      time: string | null;
      /** An alighting stop: the palette slot of the bus left there. */
      colorIndex?: number;
      /** A station left by train: the line's colour (over `colorIndex`) and the exit to take, when the trip leaves the station here. */
      colour?: string;
      exit?: string;
      aria: string;
    }
  | {
      kind: 'walk';
      /** Whole minutes; always shown as approximate (a straight-line estimate, or a walk along the walking map). */
      min: number;
      /** "Open in Maps" for this walk (the final walk, a long first walk, a walk-only trip); null: none. */
      maps: MapsWalk | null;
      /** From one building of a station to the train at its other one (WalkLeg.change): out of the gates and in again. */
      gates?: true;
      aria: string;
    }
  | {
      kind: 'ride';
      ride: Ride;
      /** Stops ridden. */
      stops: number;
      /**
       * A change before this ride: where the last ride is left, the walk to this stop (null: same stop), the last ride's colour.
       * `station`: a change of MRT line inside one station (one name; the walk is the published platform-to-platform minutes).
       */
      change: {
        alightName: string;
        /** Spoken before the walk: "Get off at X, exit 6". */
        alightAria?: string;
        /** The station exit to leave by, for a walk on the street to the next ride. */
        alightExit?: string;
        walk: { min: number; aria: string } | null;
        fromColor: number;
        fromColour?: string;
        station?: boolean;
      } | null;
      routeId: string;
      direction: 0 | 1;
      boarding: number;
      fromLocationId: string;
      fromStopName: string;
      /** Which side of the road a bus is boarded on, as the stop page tells its sides apart: "往東 · 下一站 仁愛大安路口". */
      side?: string;
      /** The trip's first train: "捷運" / "MRT" stands before its line's disc. */
      firstTrain?: true;
      /** The station exit to go in by (a train boarded from the street, also after a bus). */
      fromExit?: string;
      /** A walk to this station's building that the trip does not count (RailLeg.notCounted). */
      note?: string;
      /** The departures after this one (`laterText`); not in `aria`. */
      later?: string;
      /** Its bus is its route's last by its hours, and may be gone (`closingWords`); not in `aria`. */
      closing?: string;
      aria: string;
    };

/** A walk to hand to the OS maps app: both ends, except a start at the rider's own location, which the maps app knows better. */
export interface MapsWalk {
  from: { lat: number; lon: number } | null;
  to: { lat: number; lon: number };
  /** Names for the spoken label. */
  fromName: string;
  toName: string;
}

/** A walk longer than this (straight-line metres) says its line is an estimate; a first walk this long gets "Open in Maps". */
export const WALK_NOTE_M = 300;

export interface StepNames {
  /** The start's name (你的位置, a place, a stop, 地圖上的位置). */
  origin: string;
  /** The start is the rider's live location (its walk hands no start to the maps app). */
  originYou: boolean;
  destination: string;
  /** The destination is an MRT station or a bus stop itself: a trip whose last ride ends there gets off there, one row for both. */
  destinationStop?: boolean;
  /** The departures after the bus of a ride (core/planner/later), where its timetable is published. */
  later?: (l: BusLeg) => Later | null;
}

/**
 * The line under a coach's row: what comes after it, and the last one. "之後 21:10、21:20 · 末班 23:00". `further`: there may be others
 * before the last of the times ("…").
 */
export function laterText(l: Later, lang: Lang, further = false): string {
  const last = l.last === null ? '' : taipeiClock(l.last);
  if (!l.times.length) return tr(lang, `之後只剩末班 ${last}`, `Then the last, ${last}`);
  const clocks = l.times.map(taipeiClock);
  const end = further ? ` … ${clocks.pop()}` : '';
  const times = clocks.join(tr(lang, '、', ', ')) + end;
  return tr(lang, `之後 ${times}`, `Then ${times}`) + (last && tr(lang, ` · 末班 ${last}`, ` · last ${last}`));
}

/** Beside a live time near the end of service: that this may be the last bus, or when that one is due at the stop. '' further off. */
export const lastBusText = (at: number | undefined, maybeLast: true | undefined, lang: Lang): string =>
  maybeLast
    ? tr(lang, '可能是末班', 'May be the last bus')
    : at === undefined
      ? ''
      : tr(lang, `末班約 ${taipeiClock(at)}`, `Last bus about ${taipeiClock(at)}`);

export function optionSteps(
  it: Itinerary,
  index: Pick<StaticIndex, 'routes' | 'locations'> & Partial<Pick<StaticIndex, 'sequences' | 'visitsByLocation'>>,
  lang: Lang,
  names: StepNames,
): PlanStep[] {
  const out: PlanStep[] = [];
  const endName = (e: WalkLeg['from']) =>
    e.kind === 'stop'
      ? withBuilding(endStopName(index, e, lang), e.locationId, lang) + (e.exit ? tr(lang, ` ${e.exit} 號出口`, ` exit ${e.exit}`) : '')
      : e.kind === 'origin'
        ? names.origin
        : names.destination;
  const walkStep = (w: WalkLeg, i: number): PlanStep => {
    const min = minutesOf((w.arriveAt - w.departAt) / 1000);
    if (w.change) return { kind: 'walk', min, maps: null, ...(i ? {} : { gates: true }), aria: buildingsSpoken(min, w.change, !i, lang) };
    const only = it.legs.length === 1;
    const last = i === it.legs.length - 1;
    const first = i === 0;
    const maps: MapsWalk | null =
      only || last || (first && w.straightM > WALK_NOTE_M)
        ? {
            from: w.from.kind === 'origin' && names.originYou ? null : pickLL(streetPoint(w.from)),
            to: pickLL(streetPoint(w.to)),
            fromName: endName(w.from),
            toName: endName(w.to),
          }
        : null;
    return { kind: 'walk', min, maps, aria: walkSpoken(min, w, lang) };
  };
  out.push({
    kind: 'place',
    name: names.origin,
    role: 'origin',
    ...(names.originYou ? { you: true as const } : {}),
    time: null,
    aria: names.origin,
  });
  let bi = 0;
  let lastRide: RideLeg | null = null;
  const firstTrain = it.legs.find(l => l.kind === 'rail');
  let lastColour: string | undefined;
  const alightStep = (r: RideLeg): PlanStep => {
    const name = withBuilding(endStopName(index, r.to, lang), r.to.locationId, lang);
    const exit = r.kind === 'rail' ? r.to.exit : undefined;
    return {
      kind: 'place',
      name,
      role: 'alight',
      time: null,
      colorIndex: busColor(bi - 1),
      ...(r.kind === 'rail' ? { colour: r.colour } : {}),
      ...(exit ? { exit } : {}),
      aria: tr(lang, `在 ${name} 下車`, `Get off at ${name}`) + exitWords(exit, lang),
    };
  };
  it.legs.forEach((l, i) => {
    const prev = it.legs[i - 1];
    if (l.kind === 'walk') {
      const next = it.legs[i + 1];
      // A walk between two rides is part of the change that follows.
      if (prev && prev.kind !== 'walk' && next && next.kind !== 'walk') return;
      if (prev && prev.kind !== 'walk') out.push(alightStep(prev));
      out.push(walkStep(l, i));
      return;
    }
    const from = endStopName(index, l.from, lang);
    const board = withBuilding(from, l.from.locationId, lang);
    const ride = rideIn(it, l, index, lang, bi);
    let change: Extract<PlanStep, { kind: 'ride' }>['change'] = null;
    let changeWords = '';
    if (lastRide) {
      const walk = prev?.kind === 'walk' ? prev : null;
      const alightName = endStopName(index, lastRide.to, lang);
      const wmin = walk ? minutesOf((walk.arriveAt - walk.departAt) / 1000) : 0;
      const station = !!walk?.change || (lastRide.kind === 'rail' && l.kind === 'rail' && alightName === from);
      const alightExit = lastRide.kind === 'rail' && walk && !station ? lastRide.to.exit : undefined;
      change = {
        alightName: withBuilding(alightName, lastRide.to.locationId, lang),
        ...(alightExit ? { alightExit } : {}),
        ...(walk && !station
          ? { alightAria: tr(lang, `在 ${alightName} 下車`, `Get off at ${alightName}`) + exitWords(alightExit, lang) }
          : {}),
        walk: walk ? { min: wmin, aria: walk.change ? changeSpoken(wmin, walk.change, lang) : walkSpoken(wmin, walk, lang) } : null,
        fromColor: busColor(bi - 1),
        ...(lastColour ? { fromColour: lastColour } : {}),
        ...(station ? { station: true } : {}),
      };
      changeWords = station
        ? tr(lang, `在 ${from} 站內換車`, `Change trains at ${from}`) +
          (walk ? tr(lang, `，步行約 ${wmin} 分。`, `, about ${wmin} min on foot. `) : tr(lang, '。', '. '))
        : walk
          ? '' // the get-off stop and the walk have their own lines
          : tr(lang, `同站換車：${from}。`, `Change at ${from}. `);
    }
    const stops = l.alighting - l.boarding - passBysBetween(index.sequences?.[`${l.routeId}:${l.direction}`], l.boarding, l.alighting);
    const fromExit = l.kind === 'rail' && (!lastRide || (change?.walk && !change.station)) ? l.from.exit : undefined;
    const far = l.kind === 'rail' && !names.originYou ? l.notCounted : undefined;
    const farMin = far ? minutesOf(far.s) : 0;
    const farLines = far ? tr(lang, `${far.lines.join('/')} 線`, `the ${far.lines.join('/')} line${far.lines.length > 1 ? 's' : ''}`) : '';
    // Not at a change at one pole: the rider is standing at it.
    // Beside a time only: a frequency, or a wait nobody can say, has no bus for these to come after.
    // Nor under the day's last bus.
    const after = l.kind === 'bus' && ride.when && !l.last && (l.wait === 'timetable' || l.wait === 'live') ? names.later?.(l) : null;
    const later = after
      ? laterText(after, lang)
      : l.kind === 'bus' && l.wait === 'live' && ride.when
        ? lastBusText(l.lastBusAt, l.maybeLast, lang)
        : '';
    const closing = l.kind === 'bus' ? closingWords(l, index, lang, it.departAt) : '';
    const side = l.kind === 'bus' && (!change || change.walk) ? sideText(index, l, lang) : '';
    out.push({
      kind: 'ride',
      ride,
      stops,
      change,
      routeId: l.routeId,
      direction: l.direction,
      boarding: l.boarding,
      fromLocationId: l.from.locationId,
      fromStopName: board,
      ...(side ? { side } : {}),
      ...(l === firstTrain ? { firstTrain: true as const } : {}),
      ...(fromExit ? { fromExit } : {}),
      ...(later ? { later } : {}),
      ...(closing ? { closing } : {}),
      ...(far ? { note: tr(lang, `從 ${farLines}走來約 ${farMin} 分，未計入`, `~${farMin} min walk from ${farLines}, not included`) } : {}),
      aria:
        changeWords +
        rideSpoken(ride, lang) +
        tr(lang, `，在 ${board} 上車`, `, board at ${board}`) +
        (side ? tr(lang, `，${side.replace(' · ', '，')}`, `, ${side}`) : '') +
        exitWords(fromExit, lang) +
        (far
          ? tr(
              lang,
              `，從 ${farLines}走來步行約 ${farMin} 分，未計入行程時間`,
              `, about ${farMin} min walk from ${farLines}, not included in the trip time`,
            )
          : '') +
        tr(lang, `，搭 ${stops} 站。`, `, ${stops} ${stops === 1 ? 'stop' : 'stops'}.`),
    });
    lastRide = l;
    lastColour = l.kind === 'rail' ? l.colour : undefined;
    bi++;
  });
  const last = it.legs[it.legs.length - 1];
  // No arrival time with a wait nobody can say.
  const at = unsure(it) ? null : taipeiClock(it.arriveAt);
  const time = at && tr(lang, `約 ${at}`, `~${at}`);
  // One line for both, unless the train stops at the complex's other station of another name (新埔: 新埔民生 on the Circular line).
  const key = metroSearchKey(names.destination);
  const own = last?.kind !== 'walk' ? last?.to.station : undefined;
  const sameName = !own || [own.zh, own.en].some(n => metroSearchKey(n) === key);
  if (last && last.kind !== 'walk' && names.destinationStop && sameName) {
    const name = withBuilding(names.destination, last.to.locationId, lang);
    out.push({
      kind: 'place',
      name,
      role: 'destination',
      time,
      aria: at
        ? tr(lang, `在 ${name} 下車，預計約 ${at} 抵達。`, `Get off at ${name}, arriving about ${at}`)
        : tr(lang, `在 ${name} 下車，抵達時間不明`, `Get off at ${name}, arrival time unknown`),
    });
    return out;
  }
  if (last && last.kind !== 'walk') out.push(alightStep(last));
  out.push({
    kind: 'place',
    name: names.destination,
    role: 'destination',
    time,
    aria: at
      ? tr(lang, `${names.destination}，預計約 ${at} 抵達`, `${names.destination}, arriving about ${at}`)
      : tr(lang, `${names.destination}，抵達時間不明`, `${names.destination}, arrival time unknown`),
  });
  return out;
}

/** A route direction's road shape, if the app has one: `RoadBundle.patterns["routeId:direction"]`. */
export type ShapeLookup = (key: string) => EncodedPattern | undefined;

/**
 * The lines one option draws: each bus leg along its road shape between the boarding and get-off stops (or stop to stop where there is
 * no shape that matches the route's stops), each walk as a straight line, since it is one. `selected` draws them strong.
 */
export function optionLines(
  it: Itinerary,
  index: Pick<StaticIndex, 'sequences' | 'locations'>,
  shapes: ShapeLookup,
  selected = true,
): SemanticHighlight[] {
  const out: SemanticHighlight[] = [];
  let bus = 0;
  it.legs.forEach((l, i) => {
    const a = l.kind === 'walk' ? streetPoint(l.from) : null;
    const b = l.kind === 'walk' ? streetPoint(l.to) : null;
    const points: LonLat[] =
      l.kind === 'walk'
        ? [
            [a!.lon, a!.lat],
            [b!.lon, b!.lat],
          ]
        : l.kind === 'rail'
          ? l.path.map(p => [p[0], p[1]] as LonLat)
          : busPoints(l, index, shapes);
    if (points.length < 2) return;
    out.push({
      id: `plan-${i}`,
      kind: 'planLeg',
      points,
      colorIndex: l.kind === 'walk' ? WALK_COLOR : busColor(bus++),
      ...(l.kind === 'rail' && l.colour ? { colour: l.colour } : {}),
      selected,
    });
  });
  return out;
}

/** Two ride ends this close are one mark: the rider changes at the same stop. */
const SAME_STOP_M = 25;

/**
 * The marks one option draws over its lines: the stops and stations where the rider boards, changes and gets off, each in its ride's
 * colour with its name. A change at one stop is one mark, in the colour of the ride boarded there; a change to another pole of the same
 * name, or between two train lines whose tracks end apart, is two marks and one name.
 */
export function optionMarks(it: Itinerary, index: Pick<StaticIndex, 'locations'>, lang: Lang): SemanticHighlight[] {
  const out: (SemanticHighlight & { at: { lat: number; lon: number } })[] = [];
  let bus = 0;
  for (const l of busesOf(it)) {
    const look = { colorIndex: busColor(bus++), ...(l.kind === 'rail' && l.colour ? { colour: l.colour } : {}) };
    // A train's marks stand on the ends of its line as drawn: an interchange is one station point for lines that stop well apart.
    const track = l.kind === 'rail' && l.path.length > 1 ? [l.path[0]!, l.path.at(-1)!] : null;
    for (const [i, e] of [l.from, l.to].entries()) {
      const [lon, lat] = track?.[i] ?? [e.lon, e.lat];
      const label = endStopName(index, e, lang);
      const prev = out.at(-1);
      if (i === 0 && prev) {
        if (distM(prev.at.lat, prev.at.lon, lat, lon) <= SAME_STOP_M) out.pop();
        else if (prev.label === label) prev.label = '';
      }
      out.push({ id: `stop-${out.length}`, kind: 'planStop', points: [[lon, lat]], label, ...look, at: { lat, lon } });
    }
  }
  return out.map(({ at: _at, ...h }) => h);
}

/** The marks of the trip's ends: a ring at the start (not drawn when it is the rider's own location, which has its dot), a pin at the destination. */
export function endMarks(
  from: { lat: number; lon: number; you?: boolean } | null,
  to: { lat: number; lon: number } | null,
): SemanticHighlight[] {
  return [
    ...(from ? [{ id: 'plan-start', kind: 'planStart' as const, points: [[from.lon, from.lat] as const], selected: !from.you }] : []),
    ...(to ? [{ id: 'plan-destination', kind: 'planDestination' as const, points: [[to.lon, to.lat] as const] }] : []),
  ];
}

function busPoints(l: BusLeg, index: Pick<StaticIndex, 'sequences' | 'locations'>, shapes: ShapeLookup): LonLat[] {
  const key = `${l.routeId}:${l.direction}`;
  const seq = (index.sequences[key] ?? []).filter(v => !!v);
  const pattern = shapes(key);
  if (pattern && fitsStops(pattern, seq)) {
    const { pts, stopIdx } = decodePattern(pattern);
    const a = stopIdx[l.boarding],
      b = stopIdx[l.alighting];
    if (a !== undefined && b !== undefined && b > a && b < pts.length) return pts.slice(a, b + 1).map(p => [p.lon, p.lat]);
  }
  // No usable shape: stop to stop.
  const out: LonLat[] = [];
  for (let i = l.boarding; i <= l.alighting && i < seq.length; i++) {
    const loc = index.locations[seq[i]!.locationId];
    if (loc) out.push([loc.lon, loc.lat]);
  }
  return out;
}

/** Which maps app "Open in Maps" hands a walk to: Apple Maps on iOS, Google Maps elsewhere. */
export type MapsTarget = 'apple' | 'google';

/** The walking-directions link for `w` (coordinates only; nothing about the rider). */
export function mapsWalkUrl(w: MapsWalk, target: MapsTarget): string {
  const ll = (p: { lat: number; lon: number }) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  if (target === 'apple') return `https://maps.apple.com/?${w.from ? `saddr=${ll(w.from)}&` : ''}daddr=${ll(w.to)}&dirflg=w`;
  return `https://www.google.com/maps/dir/?api=1${w.from ? `&origin=${ll(w.from)}` : ''}&destination=${ll(w.to)}&travelmode=walking`;
}

// ── Leave-at time (design 2.3): Taipei wall-clock (UTC+8, no daylight saving), whatever the device's zone ──
const TPE_MS = 8 * 3600_000;
const DAY_MS = 86_400_000;
/** How far ahead a leave-at time may be. */
export const LEAVE_AT_DAYS = 7;
/** Weekdays, Sunday first: short and long, Chinese and English. */
const WEEKDAYS: readonly (readonly [string, string, string, string])[] = [
  ['週日', 'Sun', '星期日', 'Sunday'],
  ['週一', 'Mon', '星期一', 'Monday'],
  ['週二', 'Tue', '星期二', 'Tuesday'],
  ['週三', 'Wed', '星期三', 'Wednesday'],
  ['週四', 'Thu', '星期四', 'Thursday'],
  ['週五', 'Fri', '星期五', 'Friday'],
  ['週六', 'Sat', '星期六', 'Saturday'],
];

/** The device's clock is set to another time zone than Taipei's (UTC+8, no daylight saving): the plan's times, Taipei's, need a label. */
export const otherTimeZone = (now: number): boolean => new Date(now).getTimezoneOffset() !== -480;

/** Your location this far from the other end, outside the area, is not a trip the planner can help with (a phone in another country). */
export const FAR_START_M = 30_000;
/**
 * The end that is your location far outside the area, if one is: the fix is outside greater Taipei and over FAR_START_M from the other
 * end. The map then frames the other end alone (both together showed the sea between them), and the sheet says so instead of 「1 公里內
 * 沒有公車站」.
 */
export function farYouEnd(
  from: { lat: number; lon: number; you: boolean } | null,
  to: { lat: number; lon: number; you: boolean } | null,
): 'from' | 'to' | null {
  if (!from || !to || distM(from.lat, from.lon, to.lat, to.lon) <= FAR_START_M) return null;
  if (from.you && !inCoverage(from.lat, from.lon)) return 'from';
  if (to.you && !inCoverage(to.lat, to.lon)) return 'to';
  return null;
}

/** Midnight (epoch ms) of the Taipei day `ms` falls in. */
export const taipeiMidnight = (ms: number): number => Math.floor((ms + TPE_MS) / DAY_MS) * DAY_MS - TPE_MS;

/** The default chosen time: now rounded up to the next 5 minutes, plus 15. */
export function defaultLeaveAt(now: number): number {
  const five = 5 * 60_000;
  return Math.ceil(now / five) * five + 15 * 60_000;
}

/** The epoch ms of `hhmm` ("08:30") on the Taipei day `dayOffset` days after today; null for a bad time. */
export function leaveAtFrom(dayOffset: number, hhmm: string, now: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return taipeiMidnight(now) + dayOffset * DAY_MS + (Number(m[1]) * 60 + Number(m[2])) * 60_000;
}

/** A leave-at time split for the panel: which day (0 today) and the "HH:MM". */
export function leaveAtParts(ms: number, now: number): { dayOffset: number; hhmm: string } {
  return { dayOffset: Math.round((taipeiMidnight(ms) - taipeiMidnight(now)) / DAY_MS), hhmm: taipeiClock(ms) };
}

/** Keep a chosen time between now and LEAVE_AT_DAYS ahead. */
export function clampLeaveAt(ms: number, now: number): number {
  return Math.min(Math.max(ms, now), taipeiMidnight(now) + LEAVE_AT_DAYS * DAY_MS - 60_000);
}

/** A day chip: 今天 / 明天 週六 / 週日, with its spoken label. */
export function dayChip(dayOffset: number, now: number, lang: Lang): { text: string; label: string } {
  const d = new Date(taipeiMidnight(now) + dayOffset * DAY_MS + TPE_MS);
  const [wdZh, wdEn, wdLongZh, wdLongEn] = WEEKDAYS[d.getUTCDay()]!;
  const date = tr(
    lang,
    `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`,
    `${d.getUTCDate()} ${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}`,
  );
  if (dayOffset === 0) return { text: tr(lang, '今天', 'Today'), label: tr(lang, `今天，${date}`, `Today, ${date}`) };
  if (dayOffset === 1)
    return {
      text: tr(lang, `明天 ${wdZh}`, `Tomorrow ${wdEn}`),
      label: tr(lang, `明天，${wdLongZh}，${date}`, `Tomorrow, ${wdLongEn}, ${date}`),
    };
  return {
    text: tr(lang, wdZh, wdEn),
    label: tr(lang, `${wdLongZh}，${date}`, `${wdLongEn}, ${date}`),
  };
}

/** The time chip: 現在出發, 明天 週六 08:30 出發, or 08:40 前抵達 (`arrive`: the time is when to be there by). */
export function leaveAtText(departAt: number | null, now: number, lang: Lang, arrive = false): string {
  if (departAt === null) return tr(lang, '現在出發', 'Leave now');
  const { dayOffset, hhmm } = leaveAtParts(departAt, now);
  const day = dayChip(dayOffset, now, lang).text;
  if (arrive)
    return dayOffset === 0
      ? tr(lang, `${hhmm} 前抵達`, `Arrive by ${hhmm}`)
      : tr(lang, `${day} ${hhmm} 前抵達`, `Arrive by ${hhmm}, ${dayOffset === 1 ? day.replace('T', 't') : day}`);
  return tr(lang, `${day} ${hhmm} 出發`, `Leave ${dayOffset === 0 ? 'today' : day} ${hhmm}`);
}
