// features/plan/model: the journey planner sheet's pure parts (#368, #369): the options a plan shows, in the rider's words, and the lines
// each option draws on the map. Ryan's design of 2026-12-11: tapping a place opens its route options, with the sheet at about half
// height, the options in the sheet and their route lines on the map. Pure: no DOM, no map, no clock (times come from the plan).
//
// Honesty (AGENTS.md, "ETAs are load-bearing truth"): every time here is an estimate, so the trip length is "約" / "about"; a wait
// read from a live ETA says so, and one from a headway or a guess reads as frequency, never as a countdown.
import { decodePattern, hashIds, type EncodedPattern } from '../../core/geometry/roadshapes';
import { taipeiClock } from '../../core/intercity-schedule';
import { nameFor, tr, type Lang } from '../../core/i18n';
import type { BusLeg, Itinerary, Leg, Plan, WalkLeg } from '../../core/planner/router';
import type { StaticIndex } from '../../core/types';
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

export interface OptionChip {
  /** The route's short name (e.g. 信義幹線), a walk ("🚶 5"), or 步行 / Walk for a walk-only option. */
  label: string;
  /** The palette slot its line is drawn in (0–4). */
  colorIndex: number;
  kind: 'bus' | 'walk';
}

/**
 * When a ride's bus comes (the ride primitive's WHEN). Two families that share nothing, so a frequency never reads as a countdown:
 * live (a bare number, shown with a dot; `tight`: the rider may miss it) and estimate (`every` N min, `first` bus not out yet,
 * `unknown` frequency, or `at` an estimated clock time for a later bus whose prediction is live).
 */
export type RideWhen =
  | { kind: 'live'; min: number; tight: boolean }
  | { kind: 'every'; min: number }
  | { kind: 'first' }
  | { kind: 'unknown' }
  | { kind: 'at'; clock: string };

/** The ride primitive: which buses (the planned route first, then interchangeable ones), their colour, and when. */
export interface Ride {
  routes: string[];
  colorIndex: number;
  /** Null: not shown here (a later ride in an option row). */
  when: RideWhen | null;
}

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
  /** Whole minutes door to door (at least 1). */
  minutes: number;
  /** "約 37 分" / "About 37 min". */
  durationText: string;
  /** "18:16 到" / "Arrive 18:16". */
  arriveText: string;
  chips: OptionChip[];
  /** "轉乘 1 次 · 步行約 9 分" / "1 change · about 9 min walk": walks in minutes, since a straight-line metre sum is not a distance. */
  detailText: string;
  /** The fare slot: "$30", "$15–30", "$15 起", "票價未知"; null while the app has no fare data (rows then show nothing). */
  fareText: string | null;
  /** The first bus: "667 2 分後到站 · 新北板橋公車站" (live), "… 約每 8 分一班 · …" (headway); null for a walk. */
  firstBusText: string | null;
  firstBusLive: boolean;
  /** Total walking, whole minutes (0 for none). */
  walkMinutes: number;
  /** The trip as the row shows it: walks and rides, the first ride with its WHEN. */
  seq: SeqItem[];
  /** The whole row as one sentence, for screen readers (the row itself is icons and numbers). */
  aria: string;
  /** Set when a wait is a guess (a route with no published frequency): "1 段班距未公布，候車為估計". */
  guessText: string | null;
  /** Set when one walk is long: "最後要走約 12 分（直線 900 公尺）" / "About 12 min final walk (900 m in a straight line)". */
  longWalkText: string | null;
}

/** Bus lines take palette slots in leg order; walks are drawn in the neutral slot. */
const WALK_COLOR = PLAN_WALK_COLOR;
const busColor = (i: number) => i % 4;

const minutesOf = (s: number) => Math.max(1, Math.round(s / 60));
/** A walk this long (seconds) between buses gets its own chip. */
const WALK_CHIP_S = 4 * 60;
/** One walk longer than this (straight-line metres) is called out. */
export const LONG_WALK_M = 700;
/** Two options within this many seconds of each other are near-duplicates when the later one changes no less and walks barely more. */
export const SIMILAR_S = 5 * 60;
const SIMILAR_WALK_M = 200;
/** At most this many options are shown. */
export const MAX_OPTIONS = 3;

function legKey(l: Leg): string {
  return l.kind === 'walk' ? 'w' : `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}`;
}
const busesOf = (it: Itinerary) => it.legs.filter((l): l is BusLeg => l.kind === 'bus');
const walksOf = (it: Itinerary) => it.legs.filter((l): l is WalkLeg => l.kind === 'walk');
const walkM = (it: Itinerary) => walksOf(it).reduce((m, w) => m + w.straightM, 0);
const walkS = (it: Itinerary) => walksOf(it).reduce((s, w) => s + (w.arriveAt - w.departAt) / 1000, 0);
const guesses = (it: Itinerary) => busesOf(it).filter(b => b.wait === 'unknown').length;
const roundM = (m: number) => (m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50);
const routeName = (index: Pick<StaticIndex, 'routes'>, id: string, lang: Lang) => {
  const r = index.routes[id];
  return r ? nameFor(lang, r.name, r.nameEn) : id;
};
const stopName = (index: Pick<StaticIndex, 'locations'>, id: string, lang: Lang) => {
  const l = index.locations[id];
  return l ? nameFor(lang, l.name, l.nameEn) : '';
};

/** A walk this short (seconds) is left out of an option row's sequence. */
const SEQ_WALK_MIN_S = 2 * 60;

/** The ride primitive for a bus leg. `first`: the trip's first ride (a live wait is a countdown from the trip's start). */
export function rideOf(
  l: BusLeg,
  index: Pick<StaticIndex, 'routes'>,
  lang: Lang,
  colorIndex: number,
  first: boolean,
  tripDepartAt: number,
): Ride {
  const routes = [l.routeId, ...(l.alsoRoutes ?? [])].map(id => routeName(index, id, lang));
  let when: RideWhen;
  if (l.wait === 'live')
    when = first
      ? { kind: 'live', min: Math.max(0, Math.round((l.departAt - tripDepartAt) / 60_000)), tight: !!l.tight }
      : { kind: 'at', clock: taipeiClock(l.departAt) };
  else if (l.wait === 'headway')
    when = l.headwayS !== undefined ? { kind: 'every', min: Math.max(1, Math.round(l.headwayS / 60)) } : { kind: 'first' };
  else when = { kind: 'unknown' };
  return { routes, colorIndex, when };
}

/** The ride in words: "搭 903 或 212，3 分後到站（即時）". */
export function rideSpoken(r: Ride, lang: Lang): string {
  const who = r.routes.join(tr(lang, ' 或 ', ' or '));
  const w = r.when;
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
          ? tr(lang, '，等首班車', ', waiting for the first bus')
          : w.kind === 'unknown'
            ? tr(lang, '，班距未公布，候車時間為估計', ', frequency not published; the wait is a guess')
            : tr(lang, `，預計約 ${w.clock} 上車`, `, boarding about ${w.clock}`);
  return tr(lang, `搭 ${who}${when}`, `Take ${who}${when}`);
}

/** A walk in words: "步行約 10 分（直線約 600 公尺，為估計）". */
export function walkSpoken(min: number, straightM: number, lang: Lang): string {
  const m = roundM(straightM);
  return tr(lang, `步行約 ${min} 分（直線約 ${m} 公尺，為估計）`, `Walk about ${min} min (about ${m} m in a straight line, estimated)`);
}

/** A headway wait reads as a frequency, never as a countdown or a promise. */
function frequencyText(b: BusLeg, lang: Lang): string {
  if (b.wait === 'headway' && b.headwayS !== undefined) {
    const n = Math.max(1, Math.round(b.headwayS / 60));
    return tr(lang, `約每 ${n} 分一班`, `about every ${n} min`);
  }
  if (b.wait === 'headway') return tr(lang, '等首班車', 'waiting for the first bus');
  return tr(lang, '班距未公布', 'frequency not published');
}

/** The options a plan shows: near-duplicates hidden, at most MAX_OPTIONS, each with what it is best at. */
export interface PresentedPlan {
  options: { row: OptionRow; itinerary: Itinerary }[];
  /** How many options were left out as similar to a shown one. */
  hidden: number;
}

/** An option's fare, when fare data exists (the fares workstream; none ships yet): null leaves the row's fare slot empty. */
export type FareOf = (it: Itinerary) => FareQuote | null;

export function presentPlan(
  plan: Plan,
  index: Pick<StaticIndex, 'routes' | 'locations'>,
  lang: Lang,
  showAll = false,
  fareOf: FareOf = () => null,
): PresentedPlan {
  const all = plan.itineraries;
  // Keep the better of two near-duplicates: fewer changes, then fewer guessed waits, then sooner.
  const byQuality = [...all].sort(
    (a, b) => a.transfers - b.transfers || guesses(a) - guesses(b) || a.arriveAt - b.arriveAt || walkM(a) - walkM(b),
  );
  const kept: Itinerary[] = [];
  for (const it of byQuality) {
    const similar = kept.some(
      k => Math.abs(k.arriveAt - it.arriveAt) <= SIMILAR_S * 1000 && k.transfers <= it.transfers && walkM(k) <= walkM(it) + SIMILAR_WALK_M,
    );
    if (!similar || showAll) kept.push(it);
  }
  // Sooner first; within SIMILAR_S, the one with fewer guessed waits first.
  kept.sort((a, b) =>
    Math.abs(a.arriveAt - b.arriveAt) <= SIMILAR_S * 1000 && guesses(a) !== guesses(b) ? guesses(a) - guesses(b) : a.arriveAt - b.arriveAt,
  );
  const shown = showAll ? kept : kept.slice(0, MAX_OPTIONS);
  const labels = optionLabels(shown);
  return {
    options: shown.map((it, i) => ({ row: optionRow(it, index, lang, labels[i] ?? null, fareOf(it)), itinerary: it })),
    hidden: all.length - shown.length,
  };
}

function optionLabels(its: readonly Itinerary[]): (OptionLabel | null)[] {
  const out: (OptionLabel | null)[] = its.map(() => null);
  if (its.length < 2) return out;
  const take = (label: OptionLabel, score: (it: Itinerary) => number) => {
    const best = Math.min(...its.map(score));
    const winners = its.map((it, i) => (score(it) === best ? i : -1)).filter(i => i >= 0);
    // A label means something only when it is not everyone's.
    if (winners.length === its.length) return;
    const i = winners.find(w => out[w] === null);
    if (i !== undefined) out[i] = label;
  };
  take('fastest', it => it.arriveAt);
  const fewest = Math.min(...its.map(it => it.transfers));
  take(fewest === 0 && its.some(it => busesOf(it).length > 0) ? 'direct' : 'fewestChanges', it => (busesOf(it).length ? it.transfers : 99));
  take('leastWalking', it => Math.round(walkM(it) / 50));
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
): OptionRow {
  const minutes = minutesOf((it.arriveAt - it.departAt) / 1000);
  const buses = busesOf(it);
  const chips: OptionChip[] = [];
  let bi = 0;
  it.legs.forEach((l, i) => {
    if (l.kind === 'bus') chips.push({ label: routeName(index, l.routeId, lang), colorIndex: busColor(bi++), kind: 'bus' });
    else if (i > 0 && i < it.legs.length - 1 && (l.arriveAt - l.departAt) / 1000 >= WALK_CHIP_S)
      chips.push({ label: `🚶${minutesOf((l.arriveAt - l.departAt) / 1000)}`, colorIndex: WALK_COLOR, kind: 'walk' });
  });
  if (!buses.length) chips.push({ label: tr(lang, '步行', 'Walk'), colorIndex: WALK_COLOR, kind: 'walk' });
  const walkMin = minutesOf(walkS(it));
  const detailText = !buses.length
    ? tr(
        lang,
        `步行約 ${walkMin} 分（直線 ${roundM(walkM(it))} 公尺）`,
        `About ${walkMin} min walk (${roundM(walkM(it))} m in a straight line)`,
      )
    : buses.length === 1
      ? tr(lang, `直達 · 不用轉車 · 步行約 ${walkMin} 分`, `Direct · no changes · about ${walkMin} min walk`)
      : tr(
          lang,
          `轉乘 ${it.transfers} 次 · 步行約 ${walkMin} 分`,
          `${it.transfers === 1 ? '1 change' : `${it.transfers} changes`} · about ${walkMin} min walk`,
        );
  const first = buses[0];
  let firstBusText: string | null = null;
  if (first) {
    const name = routeName(index, first.routeId, lang);
    const stop = stopName(index, first.from.locationId, lang);
    const busIn = Math.max(0, Math.round((first.departAt - it.departAt) / 60_000));
    const timing =
      first.wait === 'live'
        ? tr(lang, `${name} ${busIn} 分後到站`, `${name} in ${busIn} min`)
        : first.wait === 'headway'
          ? `${name} ${frequencyText(first, lang)}`
          : name;
    firstBusText = stop ? `${timing} · ${stop}` : timing;
  }
  const g = guesses(it);
  const longest = walksOf(it).reduce<WalkLeg | null>((a, w) => (!a || w.straightM > a.straightM ? w : a), null);
  let longWalkText: string | null = null;
  if (buses.length && longest && longest.straightM > LONG_WALK_M) {
    const min = minutesOf((longest.arriveAt - longest.departAt) / 1000);
    const m = roundM(longest.straightM);
    longWalkText =
      longest.to.kind === 'destination'
        ? tr(lang, `最後要走約 ${min} 分（直線 ${m} 公尺）`, `About ${min} min final walk (${m} m in a straight line)`)
        : tr(lang, `其中一段要走約 ${min} 分（直線 ${m} 公尺）`, `One walk of about ${min} min (${m} m in a straight line)`);
  }
  const seq: SeqItem[] = [];
  const spoken: string[] = [];
  let ri = 0;
  it.legs.forEach(l => {
    if (l.kind === 'walk') {
      const min = minutesOf((l.arriveAt - l.departAt) / 1000);
      spoken.push(walkSpoken(min, l.straightM, lang));
      if (!buses.length || (l.arriveAt - l.departAt) / 1000 >= SEQ_WALK_MIN_S) seq.push({ kind: 'walk', min });
      return;
    }
    const ride = rideOf(l, index, lang, busColor(ri), ri === 0, it.departAt);
    seq.push({ kind: 'ride', ride: ri === 0 ? ride : { ...ride, when: null } });
    const stop = stopName(index, l.from.locationId, lang);
    spoken.push(rideSpoken(ride, lang) + (stop ? tr(lang, `，在 ${stop} 上車`, `, board at ${stop}`) : ''));
    ri++;
  });
  const fareWords = fareRowText(fare, lang);
  const aria = [
    label ? tr(lang, ...LABEL_TEXT[label]) : '',
    tr(lang, `約 ${minutes} 分`, `about ${minutes} min`),
    tr(lang, `${taipeiClock(it.arriveAt)} 到`, `arrive ${taipeiClock(it.arriveAt)}`),
    fareWords ? tr(lang, `票價 ${fareWords}`, `fare ${fareWords}`) : '',
  ]
    .filter(Boolean)
    .join(tr(lang, '，', ', '))
    .concat(tr(lang, '。', '. '), spoken.join(tr(lang, '；', '; ')));
  return {
    key: it.legs.map(legKey).join('|'),
    label,
    labelText: label ? tr(lang, ...LABEL_TEXT[label]) : '',
    minutes,
    durationText: tr(lang, `約 ${minutes} 分`, `About ${minutes} min`),
    arriveText: tr(lang, `${taipeiClock(it.arriveAt)} 到`, `Arrive ${taipeiClock(it.arriveAt)}`),
    chips,
    detailText,
    fareText: fareRowText(fare, lang),
    firstBusText,
    firstBusLive: first?.wait === 'live',
    walkMinutes: walksOf(it).length ? walkMin : 0,
    seq,
    aria,
    guessText: g
      ? tr(
          lang,
          `${g} 段班距未公布，候車為估計`,
          g === 1
            ? '1 leg has no published frequency; its wait is a guess'
            : `${g} legs have no published frequency; their waits are guesses`,
        )
      : null,
    longWalkText,
  };
}

/**
 * An option's adult e-ticket fare in whole NT dollars (trip setup design 2.5). `known`: every ride priced; `range`: a ride's sections
 * depend on a buffer zone; `partial`: some rides have no fare (`min` sums the known ones); `unknown`: none priced. A tariff, not an
 * estimate, so it is never "約".
 */
export type FareQuote =
  | { kind: 'known'; total: number }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'partial'; min: number; unknownRides: number }
  | { kind: 'unknown' };

/** The option row's fare slot; null for no fare data (the slot stays empty rather than say 票價未知 on every row). */
export function fareRowText(q: FareQuote | null, lang: Lang): string | null {
  if (!q) return null;
  switch (q.kind) {
    case 'known':
      return tr(lang, `$${q.total}`, `NT$${q.total}`);
    case 'range':
      return tr(lang, `$${q.min}–${q.max}`, `NT$${q.min}–${q.max}`);
    case 'partial':
      return tr(lang, `$${q.min} 起`, `from NT$${q.min}`);
    case 'unknown':
      return tr(lang, '票價未知', 'Fare unknown');
  }
}

/** The timeline's fare line: always there for a trip with a bus, "票價　未知" without fare data. */
export function fareSummaryText(q: FareQuote | null, lang: Lang): string {
  if (!q || q.kind === 'unknown') return tr(lang, '票價　未知', 'Fare: unknown');
  switch (q.kind) {
    case 'known':
      return tr(lang, `票價　全票 $${q.total}（電子票證）`, `Fare: NT$${q.total} adult, with card`);
    case 'range':
      return tr(lang, `票價　全票 $${q.min}–${q.max}（電子票證）`, `Fare: NT$${q.min}–${q.max} adult, with card`);
    case 'partial':
      return tr(
        lang,
        `票價　至少 $${q.min}（${q.unknownRides} 段車資未知）`,
        `Fare: at least NT$${q.min} (${q.unknownRides} ${q.unknownRides === 1 ? 'ride' : 'rides'} unknown)`,
      );
  }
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
      /** "約 20:30" at the destination only. */
      time: string | null;
      /** An alighting stop: the palette slot of the bus left there. */
      colorIndex?: number;
      aria: string;
    }
  | {
      kind: 'walk';
      /** Whole minutes; always shown as approximate (a straight-line estimate). */
      min: number;
      /** "Open in Maps" for this walk (the final walk, a long first walk, a walk-only trip); null: none. */
      maps: MapsWalk | null;
      aria: string;
    }
  | {
      kind: 'ride';
      ride: Ride;
      /** Stops ridden. */
      stops: number;
      /** A change of bus before this ride: where the last bus is left, the walk to this stop (null: same stop), the last bus's colour. */
      change: { alightName: string; walk: { min: number; aria: string } | null; fromColor: number } | null;
      routeId: string;
      direction: 0 | 1;
      boarding: number;
      fromLocationId: string;
      fromStopName: string;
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
  /** A leave-at plan: no time is live, so every time reads 約. */
  leaveAt?: boolean;
}

export function optionSteps(it: Itinerary, index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang, names: StepNames): PlanStep[] {
  const out: PlanStep[] = [];
  const endName = (e: WalkLeg['from']) =>
    e.kind === 'stop' ? stopName(index, e.locationId, lang) : e.kind === 'origin' ? names.origin : names.destination;
  const walkStep = (w: WalkLeg, i: number): PlanStep => {
    const min = minutesOf((w.arriveAt - w.departAt) / 1000);
    const only = it.legs.length === 1;
    const last = i === it.legs.length - 1;
    const first = i === 0;
    const maps: MapsWalk | null =
      only || last || (first && w.straightM > WALK_NOTE_M)
        ? {
            from: w.from.kind === 'origin' && names.originYou ? null : { lat: w.from.lat, lon: w.from.lon },
            to: { lat: w.to.lat, lon: w.to.lon },
            fromName: endName(w.from),
            toName: endName(w.to),
          }
        : null;
    return { kind: 'walk', min, maps, aria: walkSpoken(min, w.straightM, lang) };
  };
  out.push({ kind: 'place', name: names.origin, role: 'origin', time: null, aria: names.origin });
  let bi = 0;
  let lastBus: BusLeg | null = null;
  it.legs.forEach((l, i) => {
    const prev = it.legs[i - 1];
    if (l.kind === 'walk') {
      const next = it.legs[i + 1];
      // A walk between two buses is part of the change that follows.
      if (prev?.kind === 'bus' && next?.kind === 'bus') return;
      if (prev?.kind === 'bus') {
        const name = stopName(index, prev.to.locationId, lang);
        out.push({
          kind: 'place',
          name,
          role: 'alight',
          time: null,
          colorIndex: busColor(bi - 1),
          aria: tr(lang, `在 ${name} 下車`, `Get off at ${name}`),
        });
      }
      out.push(walkStep(l, i));
      return;
    }
    const from = stopName(index, l.from.locationId, lang);
    const ride = rideOf(l, index, lang, busColor(bi), bi === 0, it.departAt);
    let change: Extract<PlanStep, { kind: 'ride' }>['change'] = null;
    let changeWords = '';
    if (lastBus) {
      const walk = prev?.kind === 'walk' ? prev : null;
      const alightName = stopName(index, lastBus.to.locationId, lang);
      const wmin = walk ? minutesOf((walk.arriveAt - walk.departAt) / 1000) : 0;
      change = {
        alightName,
        walk: walk ? { min: wmin, aria: walkSpoken(wmin, walk.straightM, lang) } : null,
        fromColor: busColor(bi - 1),
      };
      changeWords = walk
        ? tr(
            lang,
            `換車：在 ${alightName} 下車，步行約 ${wmin} 分到 ${from}。`,
            `Change: get off at ${alightName}, walk about ${wmin} min to ${from}. `,
          )
        : tr(lang, `同站換車：${from}。`, `Change at ${from}. `);
    }
    const stops = l.alighting - l.boarding;
    out.push({
      kind: 'ride',
      ride,
      stops,
      change,
      routeId: l.routeId,
      direction: l.direction,
      boarding: l.boarding,
      fromLocationId: l.from.locationId,
      fromStopName: from,
      aria:
        changeWords +
        rideSpoken(ride, lang) +
        tr(
          lang,
          `，在 ${from} 上車，搭 ${stops} 站。查看路線`,
          `, board at ${from}, ${stops} ${stops === 1 ? 'stop' : 'stops'}. Open the route`,
        ),
    });
    lastBus = l;
    bi++;
  });
  const last = it.legs[it.legs.length - 1];
  if (last?.kind === 'bus') {
    const name = stopName(index, last.to.locationId, lang);
    out.push({
      kind: 'place',
      name,
      role: 'alight',
      time: null,
      colorIndex: busColor(bi - 1),
      aria: tr(lang, `在 ${name} 下車`, `Get off at ${name}`),
    });
  }
  const at = taipeiClock(it.arriveAt);
  out.push({
    kind: 'place',
    name: names.destination,
    role: 'destination',
    time: tr(lang, `約 ${at}`, `~${at}`),
    aria: tr(lang, `${names.destination}，預計約 ${at} 抵達`, `${names.destination}, arriving about ${at}`),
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
    const points: LonLat[] =
      l.kind === 'walk'
        ? [
            [l.from.lon, l.from.lat],
            [l.to.lon, l.to.lat],
          ]
        : busPoints(l, index, shapes);
    if (points.length < 2) return;
    out.push({
      id: `plan-${i}`,
      kind: 'planLeg',
      points,
      colorIndex: l.kind === 'walk' ? WALK_COLOR : busColor(bus++),
      selected,
    });
  });
  return out;
}

function busPoints(l: BusLeg, index: Pick<StaticIndex, 'sequences' | 'locations'>, shapes: ShapeLookup): LonLat[] {
  const key = `${l.routeId}:${l.direction}`;
  const seq = (index.sequences[key] ?? []).filter(v => !!v);
  const pattern = shapes(key);
  if (pattern && pattern.s.length === seq.length && pattern.h === hashIds(seq.map(v => v.locationId ?? ''))) {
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

/** The time chip: 現在出發, or 明天 週六 08:30 出發. */
export function leaveAtText(departAt: number | null, now: number, lang: Lang): string {
  if (departAt === null) return tr(lang, '現在出發', 'Leave now');
  const { dayOffset, hhmm } = leaveAtParts(departAt, now);
  const day = dayChip(dayOffset, now, lang).text;
  return tr(lang, `${day} ${hhmm} 出發`, `Leave ${dayOffset === 0 ? 'today' : day} ${hhmm}`);
}
