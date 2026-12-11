// features/plan/model: the journey planner sheet's pure parts (#368, #369): the options a plan shows, in the rider's words, and the lines
// each option draws on the map. Ryan's design of 2026-12-11: tapping a place opens its route options, with the sheet at about half
// height, the options in the sheet and their route lines on the map. Pure: no DOM, no map, no clock (times come from the plan).
//
// Honesty (AGENTS.md, "ETAs are load-bearing truth"): every time here is an estimate, so the trip length is "約" / "about"; a wait
// read from a live ETA says so, and one from a headway or a guess reads as frequency, never as a countdown.
import { decodePattern, hashIds, type EncodedPattern } from '../../core/geometry/roadshapes';
import { taipeiClock } from '../../core/intercity-schedule';
import { nameFor, tr, type Lang } from '../../core/i18n';
import type { BusLeg, Itinerary, Leg, Plan } from '../../core/planner/router';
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
  /** The route's short name (e.g. 信義幹線), or 步行 / Walk for a walk-only option. */
  label: string;
  /** The palette slot its line is drawn in (0–4). */
  colorIndex: number;
}

export interface OptionRow {
  /** Stable while the plan is: the option's routes and stops. */
  key: string;
  /** Whole minutes door to door (at least 1). */
  minutes: number;
  /** "約 37 分" / "About 37 min". */
  durationText: string;
  /** "18:16 到" / "Arrive 18:16". */
  arriveText: string;
  chips: OptionChip[];
  /** "步行 8 分 · 轉乘 1 次" / "8 min walk · 1 change". */
  detailText: string;
  /** The first stop and how its bus is timed: "臺北車站(青島) · 公車 6 分後到站" (live), "… · 最多等 20 分" (headway); null for a walk. */
  firstBusText: string | null;
  firstBusLive: boolean;
}

/** Bus lines take palette slots in leg order; walks are drawn in the neutral slot. */
const WALK_COLOR = PLAN_WALK_COLOR;
const busColor = (i: number) => i % 4;

const minutesOf = (s: number) => Math.max(1, Math.round(s / 60));

function legKey(l: Leg): string {
  return l.kind === 'walk' ? 'w' : `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}`;
}

/** The option rows of a plan, in its order (sooner first). */
export function optionRows(plan: Plan, index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang): OptionRow[] {
  return plan.itineraries.map(it => optionRow(it, index, lang));
}

export function optionRow(it: Itinerary, index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang): OptionRow {
  const minutes = minutesOf((it.arriveAt - it.departAt) / 1000);
  const buses = it.legs.filter((l): l is BusLeg => l.kind === 'bus');
  const chips: OptionChip[] = buses.length
    ? buses.map((b, i) => {
        const r = index.routes[b.routeId];
        return { label: r ? nameFor(lang, r.name, r.nameEn) : b.routeId, colorIndex: busColor(i) };
      })
    : [{ label: tr(lang, '步行', 'Walk'), colorIndex: WALK_COLOR }];
  const walk = minutesOf(it.walkS);
  const parts = [tr(lang, `步行 ${walk} 分`, `${walk} min walk`)];
  if (buses.length > 1) parts.push(tr(lang, `轉乘 ${it.transfers} 次`, it.transfers === 1 ? '1 change' : `${it.transfers} changes`));
  const first = buses[0];
  let firstBusText: string | null = null;
  if (first) {
    const loc = index.locations[first.from.locationId];
    const stop = loc ? nameFor(lang, loc.name, loc.nameEn) : '';
    const busIn = Math.max(0, Math.round((first.departAt - it.departAt) / 60_000));
    const timing =
      first.wait === 'live'
        ? tr(lang, `公車 ${busIn} 分後到站`, `Bus in ${busIn} min`)
        : first.wait === 'headway' && first.maxWaitS !== undefined
          ? tr(lang, `最多等 ${Math.round(first.maxWaitS / 60)} 分`, `up to ${Math.round(first.maxWaitS / 60)} min wait`)
          : tr(lang, '班距未公布', 'frequency not published');
    firstBusText = stop ? `${stop} · ${timing}` : timing;
  }
  return {
    key: it.legs.map(legKey).join('|'),
    minutes,
    durationText: tr(lang, `約 ${minutes} 分`, `About ${minutes} min`),
    arriveText: tr(lang, `${taipeiClock(it.arriveAt)} 到`, `Arrive ${taipeiClock(it.arriveAt)}`),
    chips,
    detailText: parts.join(' · '),
    firstBusText,
    firstBusLive: first?.wait === 'live',
  };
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
