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
import { UNKNOWN_HEADWAY_MIN } from '../../core/planner/timing';
import type { StaticIndex } from '../../core/types';
import { PLAN_WALK_COLOR, type LonLat, type SemanticHighlight } from '../../renderer-api';

/** Where the rider is going: a place from search (place search's `poiId` and name), or a point. */
export interface PlanDestination {
  name: string;
  lat: number;
  lon: number;
  /** Place search's stable POI id (e.g. "n3495094870"); absent for a dropped pin. */
  poiId?: string;
}

export interface OptionChip {
  /** The route's short name (e.g. 信義幹線), a walk ("🚶 5"), or 步行 / Walk for a walk-only option. */
  label: string;
  /** The palette slot its line is drawn in (0–4). */
  colorIndex: number;
  kind: 'bus' | 'walk';
}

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
  /** "轉乘 1 次 · 共步行約 640 公尺" / "1 change · about 640 m walk", or "直達 · 不用轉車". */
  detailText: string;
  /** The first bus: "667 2 分後到站 · 新北板橋公車站" (live), "… 約每 8 分一班 · …" (headway); null for a walk. */
  firstBusText: string | null;
  firstBusLive: boolean;
  /** Set when a wait is a guess (a route with no published frequency): "1 段班距未公布，候車為估計". */
  guessText: string | null;
  /** Set when one walk is long: "最後要走 903 公尺" / "903 m final walk". */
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

export function presentPlan(plan: Plan, index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang, showAll = false): PresentedPlan {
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
    options: shown.map((it, i) => ({ row: optionRow(it, index, lang, labels[i] ?? null), itinerary: it })),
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
  const m = roundM(walkM(it));
  const detailText = !buses.length
    ? tr(lang, `步行約 ${m} 公尺`, `about ${m} m walk`)
    : buses.length === 1
      ? tr(lang, `直達 · 不用轉車 · 共步行約 ${m} 公尺`, `Direct · no changes · about ${m} m walk`)
      : tr(
          lang,
          `轉乘 ${it.transfers} 次 · 共步行約 ${m} 公尺`,
          `${it.transfers === 1 ? '1 change' : `${it.transfers} changes`} · about ${m} m walk`,
        );
  const first = buses[0];
  let firstBusText: string | null = null;
  if (first) {
    const name = routeName(index, first.routeId, lang);
    const stop = stopName(index, first.from.locationId, lang);
    const busIn = Math.max(0, Math.round((first.departAt - it.departAt) / 60_000));
    const timing =
      first.wait === 'live' ? tr(lang, `${name} ${busIn} 分後到站`, `${name} in ${busIn} min`) : `${name} ${frequencyText(first, lang)}`;
    firstBusText = stop ? `${timing} · ${stop}` : timing;
  }
  const g = guesses(it);
  const longest = walksOf(it).reduce<WalkLeg | null>((a, w) => (!a || w.straightM > a.straightM ? w : a), null);
  const longWalkText =
    buses.length && longest && longest.straightM > LONG_WALK_M
      ? longest.to.kind === 'destination'
        ? tr(lang, `最後要走 ${roundM(longest.straightM)} 公尺`, `${roundM(longest.straightM)} m final walk`)
        : tr(lang, `其中一段要走 ${roundM(longest.straightM)} 公尺`, `one ${roundM(longest.straightM)} m walk`)
      : null;
  return {
    key: it.legs.map(legKey).join('|'),
    label,
    labelText: label ? tr(lang, ...LABEL_TEXT[label]) : '',
    minutes,
    durationText: tr(lang, `約 ${minutes} 分`, `About ${minutes} min`),
    arriveText: tr(lang, `${taipeiClock(it.arriveAt)} 到`, `Arrive ${taipeiClock(it.arriveAt)}`),
    chips,
    detailText,
    firstBusText,
    firstBusLive: first?.wait === 'live',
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

/** One step of the selected option's timeline. Times after the first wait that is not live are approximate (`approx`). */
export type PlanStep =
  | { kind: 'place'; time: string; approx: boolean; name: string; role: 'origin' | 'board' | 'alight' | 'destination' }
  | { kind: 'walk'; text: string }
  | {
      kind: 'ride';
      chip: OptionChip;
      text: string;
      liveText: string | null;
      routeId: string;
      direction: 0 | 1;
      boarding: number;
      fromLocationId: string;
      fromStopName: string;
    }
  | { kind: 'change'; title: string; lines: string[] };

export function optionSteps(
  it: Itinerary,
  index: Pick<StaticIndex, 'routes' | 'locations'>,
  lang: Lang,
  originYou: boolean,
  destName: string,
): PlanStep[] {
  const out: PlanStep[] = [];
  let approx = false;
  const clock = (ms: number) => (approx ? tr(lang, `約 ${taipeiClock(ms)}`, `~${taipeiClock(ms)}`) : taipeiClock(ms));
  const walkText = (w: WalkLeg) => {
    const min = minutesOf((w.arriveAt - w.departAt) / 1000);
    return tr(
      lang,
      `步行約 ${min} 分（直線 ${roundM(w.straightM)} 公尺）`,
      `Walk about ${min} min (${roundM(w.straightM)} m straight-line)`,
    );
  };
  out.push({
    kind: 'place',
    time: clock(it.departAt),
    approx,
    name: originYou ? tr(lang, '你的位置', 'Your location') : tr(lang, '地圖中心', 'Map centre'),
    role: 'origin',
  });
  let bi = 0;
  it.legs.forEach((l, i) => {
    const prev = it.legs[i - 1];
    if (l.kind === 'walk') {
      const next = it.legs[i + 1];
      // A walk between two buses is part of the change block that follows.
      if (prev?.kind === 'bus' && next?.kind === 'bus') return;
      out.push({ kind: 'walk', text: walkText(l) });
      return;
    }
    const name = routeName(index, l.routeId, lang);
    const from = stopName(index, l.from.locationId, lang);
    const lead = i > 0 ? it.legs[i - 1] : undefined;
    const changing = bi > 0;
    if (changing) {
      const walk = lead?.kind === 'walk' ? lead : null;
      const lines: string[] = [];
      // Same name, other stop (usually across the road): say so, or "walk to 信義敦化路口" reads as staying put.
      const sameName = walk?.from.kind === 'stop' && stopName(index, walk.from.locationId, lang) === from;
      const min = walk ? minutesOf((walk.arriveAt - walk.departAt) / 1000) : 0;
      if (walk)
        lines.push(
          sameName
            ? tr(lang, `步行約 ${min} 分到另一個「${from}」站牌`, `Walk about ${min} min to the other ${from} stop`)
            : tr(lang, `步行約 ${min} 分到 ${from}`, `Walk about ${min} min to ${from}`),
          tr(
            lang,
            `（直線 ${roundM(walk.straightM)} 公尺，實際路線可能較長）`,
            `(${roundM(walk.straightM)} m straight-line; the real walk may be longer)`,
          ),
        );
      lines.push(`${tr(lang, '等', 'Wait for')} ${name} · ${l.wait === 'live' ? tr(lang, '即時', 'live') : frequencyText(l, lang)}`);
      lines.push(waitText(l, lang));
      out.push({
        kind: 'change',
        title: walk
          ? tr(lang, '轉乘 · 走到另一站', 'Change · walk to another stop')
          : tr(lang, '轉乘 · 同站換車', 'Change at the same stop'),
        lines,
      });
    }
    out.push({ kind: 'place', time: clock(l.readyAt), approx, name: from, role: 'board' });
    if (l.wait !== 'live') approx = true;
    const stops = l.alighting - l.boarding;
    const rideMin = minutesOf((l.arriveAt - l.departAt) / 1000);
    out.push({
      kind: 'ride',
      chip: { label: name, colorIndex: busColor(bi++), kind: 'bus' },
      text: tr(lang, `搭 ${stops} 站 · 約 ${rideMin} 分`, `${stops} ${stops === 1 ? 'stop' : 'stops'} · about ${rideMin} min`),
      liveText:
        !changing && l.wait === 'live'
          ? tr(
              lang,
              `${Math.max(0, Math.round((l.departAt - it.departAt) / 60_000))} 分後到站`,
              `in ${Math.max(0, Math.round((l.departAt - it.departAt) / 60_000))} min`,
            )
          : !changing
            ? waitText(l, lang)
            : null,
      routeId: l.routeId,
      direction: l.direction,
      boarding: l.boarding,
      fromLocationId: l.from.locationId,
      fromStopName: from,
    });
    out.push({ kind: 'place', time: clock(l.arriveAt), approx, name: stopName(index, l.to.locationId, lang), role: 'alight' });
  });
  out.push({ kind: 'place', time: clock(it.arriveAt), approx, name: destName, role: 'destination' });
  return out;
}

function waitText(l: BusLeg, lang: Lang): string {
  const expect = Math.max(0, Math.round((l.departAt - l.readyAt) / 60_000));
  if (l.wait === 'live') return tr(lang, `預估等 ${expect} 分`, `Expect about ${expect} min`);
  if (l.wait === 'headway' && l.maxWaitS !== undefined)
    return tr(
      lang,
      `預估等 ${expect} 分，最多 ${Math.round(l.maxWaitS / 60)} 分`,
      `Expect about ${expect} min, up to ${Math.round(l.maxWaitS / 60)}`,
    );
  if (l.wait === 'headway') return tr(lang, `預估等 ${expect} 分`, `Expect about ${expect} min`);
  return tr(lang, `以 ${UNKNOWN_HEADWAY_MIN} 分一班估計，可能等更久`, `Assuming every ${UNKNOWN_HEADWAY_MIN} min; could be longer`);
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
