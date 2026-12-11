// features/trip/model: the active trip's sheet, in the rider's words (Ryan's v2 design of 2026-12-11: show, don't tell). Only "now":
// a distance and a place while walking, route badges and times while waiting, a stop count and the get-off stop while riding. No step
// counter, no history, no buttons to report what the rider did. Pure: state → view.
import { taipeiClock } from '../../core/intercity-schedule';
import { nameFor, tr, type Lang } from '../../core/i18n';
import type { BusRow, BusTime } from '../../core/trip/buses';
import { currentBus, nextBus, stopsLeft, tripTarget, type TripState } from '../../core/trip/trip';
import { distM } from '../../core/geo';
import type { StaticIndex } from '../../core/types';

export interface Badge {
  label: string;
  /** The planned route draws in its colour; the other buses that work are neutral. */
  main: boolean;
}

export interface RowView {
  badge: Badge;
  time: BusTime;
  /** "6 分", "進站", "~12 分", "" (nothing known). */
  timeText: string;
  /** Spoken: "信義幹線, 6 分鐘後到站". */
  label: string;
}

export type StripDot = 'passed' | 'here' | 'ahead' | 'getOff';

export type TripNow =
  | { kind: 'walk'; distance: string; place: string; rows: RowView[] }
  | { kind: 'wait'; place: string; rows: RowView[] }
  | {
      kind: 'ride' | 'getOff';
      /** Null until the feed names the bus. */
      badge: Badge | null;
      /** "2 站"; null until the route is known. */
      stops: string | null;
      getOff: string;
      /** "下一站下車" on the get-off stage. */
      title: string | null;
      strip: StripDot[];
      /** The tiny hint of what follows: the next bus, or a walk. */
      next: { kind: 'bus'; label: string } | { kind: 'walk' } | null;
    }
  | { kind: 'finalWalk'; distance: string; place: string }
  | { kind: 'arrived'; place: string; title: string; time: string };

export interface TripView {
  /** The destination pill: "士林夜市" and "~19:20". */
  place: string;
  arrive: string;
  now: TripNow;
}

const routeName = (index: Pick<StaticIndex, 'routes'>, id: string, lang: Lang) => {
  const r = index.routes[id];
  return r ? nameFor(lang, r.name, r.nameEn) : id;
};
const stopName = (index: Pick<StaticIndex, 'locations'>, id: string, lang: Lang) => {
  const l = index.locations[id];
  return l ? nameFor(lang, l.name, l.nameEn) : '';
};
/** "~90 m", "~1.2 km": a straight-line distance, so always approximate. */
export function distanceText(m: number): string {
  const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50;
  return r >= 1000 ? `~${(Math.round(m / 100) / 10).toFixed(1)} km` : `~${r} m`;
}

export function timeText(t: BusTime, lang: Lang): string {
  switch (t.kind) {
    case 'arriving':
      return tr(lang, '進站', 'Arriving');
    case 'live':
      return tr(lang, `${t.min} 分`, `${t.min} min`);
    case 'every':
      return tr(lang, `~${t.min} 分`, `~${t.min} min`);
    case 'none':
      return '';
  }
}

function spoken(name: string, t: BusTime, lang: Lang): string {
  switch (t.kind) {
    case 'arriving':
      return tr(lang, `${name}，進站中`, `${name}, arriving`);
    case 'live':
      return tr(lang, `${name}，${t.min} 分鐘後到站`, `${name}, in ${t.min} min`);
    case 'every':
      return tr(lang, `${name}，約每 ${t.min} 分一班`, `${name}, about every ${t.min} min`);
    case 'none':
      return tr(lang, `${name}，沒有到站資料`, `${name}, no arrival data`);
  }
}

/** At most this many bus rows: the soonest. */
export const MAX_ROWS = 3;

/** The trip sheet's view. `rows`: the buses at the current stop (core/trip/buses `busRows`), soonest first. */
export function tripView(s: TripState, rows: readonly BusRow[], index: Pick<StaticIndex, 'routes' | 'locations'>, lang: Lang): TripView {
  const leg = currentBus(s);
  const rowViews = (): RowView[] =>
    rows.slice(0, MAX_ROWS).map(r => {
      const name = routeName(index, r.routeId, lang);
      return {
        badge: { label: name, main: r.routeId === leg?.routeId },
        time: r.time,
        timeText: timeText(r.time, lang),
        label: spoken(name, r.time, lang),
      };
    });
  const here = s.last;
  const target = tripTarget(s);
  const away = here ? distM(here.lat, here.lon, target.lat, target.lon) : null;
  const pill = { place: s.destination.name, arrive: `~${taipeiClock(s.itinerary.arriveAt)}` };
  switch (s.stage) {
    case 'walk': {
      const fromLeg = leg ? s.itinerary.legs[s.itinerary.legs.indexOf(leg) - 1] : undefined;
      const m = away ?? (fromLeg?.kind === 'walk' ? fromLeg.straightM : 0);
      return {
        ...pill,
        now: { kind: 'walk', distance: distanceText(m), place: leg ? stopName(index, leg.from.locationId, lang) : '', rows: rowViews() },
      };
    }
    case 'wait':
      return { ...pill, now: { kind: 'wait', place: leg ? stopName(index, leg.from.locationId, lang) : '', rows: rowViews() } };
    case 'ride':
    case 'getOff': {
      const known = s.onBus?.routeId != null;
      const left = stopsLeft(s);
      const after = leg ? nextBus(s.itinerary, s.itinerary.legs.indexOf(leg) + 1) : -1;
      const afterLeg = after >= 0 ? s.itinerary.legs[after] : undefined;
      return {
        ...pill,
        now: {
          kind: s.stage,
          badge: known && leg ? { label: routeName(index, leg.routeId, lang), main: true } : null,
          stops: left !== null ? tr(lang, `${left} 站`, left === 1 ? '1 stop' : `${left} stops`) : null,
          getOff: leg ? stopName(index, leg.to.locationId, lang) : '',
          title: s.stage === 'getOff' ? tr(lang, '下一站下車', 'Get off next stop') : null,
          strip: strip(left),
          next:
            afterLeg?.kind === 'bus'
              ? { kind: 'bus', label: routeName(index, afterLeg.routeId, lang) }
              : after < 0 && s.itinerary.legs.at(-1)?.kind === 'walk' && s.itinerary.legs.at(-1) !== leg
                ? { kind: 'walk' }
                : null,
        },
      };
    }
    case 'finalWalk':
      return { ...pill, now: { kind: 'finalWalk', distance: distanceText(away ?? 0), place: s.destination.name } };
    case 'arrived':
      return {
        ...pill,
        now: { kind: 'arrived', place: s.destination.name, title: tr(lang, '到了', 'You’re here'), time: taipeiClock(s.arrivedAt ?? 0) },
      };
  }
}

/** The stop strip: up to two passed stops, where the bus is, the stops ahead and the get-off stop (5 dots at most). */
function strip(left: number | null): StripDot[] {
  if (left === null) return [];
  const ahead = Math.min(left, 3);
  const dots: StripDot[] = ['passed', 'passed', 'here'];
  for (let i = 1; i < ahead; i++) dots.push('ahead');
  if (left > 0) dots.push('getOff');
  else dots[dots.length - 1] = 'getOff';
  return dots.slice(-5);
}
