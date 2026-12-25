// features/trip/model: the active trip's sheet, in the rider's words (Ryan's v2 design of 2026-12-11: show, don't tell). Only "now":
// a distance and a place while walking, route badges and times while waiting, a stop count and the get-off stop while riding. No step
// counter, no history, no buttons to report what the rider did. Pure: state → view.
import { passBysBetween } from '../../core/pass-by';
import { taipeiClock } from '../../core/intercity-schedule';
import { nameFor, routeNameText, tr, type Lang } from '../../core/i18n';
import { lastSpoken } from '../../ui/last-tag';
import { CATCH_MARGIN_S } from '../../core/planner/live';
import { busAt, type BusRow, type BusTime } from '../../core/trip/buses';
import { armedFrom, currentBus, maybePast, nextBus, stopsLeft, TRIP, tripTarget, type TripState } from '../../core/trip/trip';
import type { Later } from '../../core/planner/later';
import { closingWords, dayChip, lastBusText, laterText, leaveAtParts, withBuilding, type PlanStep } from '../plan/model';
import type { Missed } from '../../core/trip/walk-now';
import { distM } from '../../core/geo';
import { walkSeconds } from '../../core/planner/network';
import type { Departure } from '../../core/trip/departure';
import type { Past } from '../../core/trip/past';
import type { RideLeft } from '../../core/trip/ride-left';
import type { Direction, StaticIndex } from '../../core/types';
import { unsure, type Itinerary, type RideLeg } from '../../core/planner/router';
import { isPaleLine, LAST_NEAR_MS, LAST_SOON_MS } from '../../core/planner/rail';

/** A bus route to open from the trip, at one of its stops: where the rider boards, or (`aboard`) the next stop. */
export interface RouteAt {
  routeId: string;
  direction: Direction;
  occurrence: number;
  aboard?: true;
}
const routeOf = ({ routeId, direction }: RouteAt | BusRow | RideLeg) => ({ routeId, direction });

export interface Badge {
  label: string;
  /** What a tap on it opens. */
  open?: RouteAt;
  /** The planned route draws in its colour; the other buses that work are neutral. */
  main: boolean;
}

export interface RowView {
  badge: Badge;
  time: BusTime;
  /** Reached with little time to spare, or too late: the rider may miss it. */
  tight?: true;
  /** Beside `tight`, the listed one after it: "下一班約 21:45", and its time (epoch ms). */
  next?: string;
  nextAt?: number;
  /** The trip's own bus: the departures after it and after `next` (features/plan `laterText`). */
  later?: string;
  /** The time in `next` or `later` ("21:45") that the trip's arrival ("22:35") now counts on, where that is not the row's bus. */
  counted?: { at: string; arrive: string };
  /** The day's last bus (core/last-bus). */
  last?: true;
  /** The trip's own bus, with no time for it: that it is the route's last by its hours, and may be gone (features/plan `closingWords`). */
  closing?: string;
  /** "6 分", "進站", "每 12 分", "無資料" (nothing known). */
  timeText: string;
  /** Spoken: "信義幹線, 6 分鐘後到站". */
  label: string;
}

/** `more`: stops left out. */
export type StripDot = 'passed' | 'here' | 'ahead' | 'more' | 'getOff';

/**
 * A train (MRT design §4): its line's disc, where it runs to, and its frequency from the timetable ("每 5 分"), never a countdown. The
 * direction is the big thing on the platform.
 */
export interface TrainView {
  line: string;
  colour: string;
  pale: boolean;
  /** "往 淡水" / "to Tamsui". */
  toward: string;
  /** "每 5 分" / "every 5 min", "等首班" / "first train", or near the end of service "末班 00:36" / "last 00:36". */
  every: string;
  /** `every` names the last train (`soon`: within 15 min, amber). */
  last?: 'near' | 'soon';
  /** The Airport MRT's express (直達). */
  express?: boolean;
  /** The strip's colour: the line's, or its darker edge colour for a pale line. */
  strip: string;
  /** Spoken: "捷運 R 線往 淡水，約每 5 分一班". */
  label: string;
}

/** Why an armed trip is not guiding yet: away from its start, leaving later, or location off. */
export type ArmedReason = 'origin' | 'later' | 'location';

/** When to set out for the bus, or that it may be missed or gone; `short` for the pill of other screens, `warn` in its warning colour. */
export interface DepartView {
  text: string;
  small?: string;
  short?: string;
  warn: boolean;
}

export type TripNow =
  /**
   * Trip detail (armed): a status line in place of the instruction, then the first stop with its live times (or its train), as the
   * wait stage shows them. `countdown`: "還有 25 分" under an hour before a later departure.
   */
  | {
      kind: 'armed';
      reason: ArmedReason;
      status: string;
      /** The status line's action: ask for location, or open the system settings (location not allowed). */
      action: 'locate' | 'settings' | null;
      countdown: string | null;
      /** A trip for later with location off: when to leave, above the status. */
      leave?: string;
      /** A trip for later: that nothing reminds the rider of it. */
      note?: string;
      /** "~2.0 km": how far the first stop is, when the rider's fix says (from elsewhere). */
      distance: string | null;
      place: string;
      exit?: string;
      rows: RowView[];
      train?: TrainView;
    }
  | {
      kind: 'walk';
      distance: string;
      /** "約 4 分" / "~4 min": the walk's time (from here when there is a fix, else the plan's); to an MRT station, to its platform. */
      minutes: string;
      place: string;
      /** Which side of the road the stop is (「往東 · 下一站 …」). */
      side?: string;
      /** The bus that was at the stop has left without the rider. */
      note?: string;
      depart?: DepartView;
      rows: RowView[];
      train?: TrainView;
      exit?: string;
    }
  /** `title`: "Checking where you are…", in place of the rest. */
  | {
      kind: 'wait';
      title?: string;
      place: string;
      side?: string;
      note?: string;
      depart?: DepartView;
      rows: RowView[];
      train?: TrainView;
      exit?: string;
    }
  | {
      kind: 'ride' | 'getOff';
      /** The bus's route: named by the feed, or the one waited for where no other can have been boarded; else null. */
      badge: Badge | null;
      /** On a train: its disc and direction. */
      train?: TrainView;
      /** What is left of the ride: "9 分"; "約 9 分" by the clock (core/trip/ride-left). */
      minutes: string;
      exit?: string;
      /** The two in words, for a screen reader: "about 9 stops, about 18 min". */
      spoken: string;
      /** "2 站", "約 9 站" by the clock or before the bus is named; null when not known. */
      stops: string | null;
      getOff: string;
      /** "下一站下車" on the get-off stage, "在這站下車" at the stop; "已過站：…" or "已過下車站" once the stop is behind. */
      title: string | null;
      /**
       * The stop is behind (core/trip/past): what to do, `short` for the pill, and `news`, what a screen reader is told (without the
       * distance back, which changes all the time). A button plans the way back.
       */
      past?: { note: string; short: string; news: string };
      strip: StripDot[];
      /**
       * The tiny hint of what follows: the next bus or train, or a walk. `inStation`: a change of train inside one station (no walk to
       * show; the next train's direction is what the rider needs underground).
       */
      next: { kind: 'bus'; label: string; open?: RouteAt; train?: TrainView; inStation?: boolean } | { kind: 'walk' } | null;
    }
  /** The day's last train or bus left without the rider: nothing to follow. The planner can look for another way. */
  | { kind: 'missed'; title: string; place: string; badge?: Badge; train?: TrainView; note?: string }
  | { kind: 'finalWalk'; distance: string; place: string }
  | { kind: 'arrived'; place: string; title: string; time: string };

/** What the trip says of the get-off alert for the ride at hand. */
export interface TripAlertView {
  /** A real alert is set (or has just gone off): the only time a bell shows. */
  on: boolean;
  /** Empty once the alert has gone off: the trip's own "get off" says it. */
  text: string;
  /** "Turn on" beside it. */
  action?: true;
}

export interface TripView {
  alert?: TripAlertView | null;
  /** The destination pill: "士林夜市" and "~19:20". */
  place: string;
  /** Empty while no arrival holds (a last train missed). */
  arrive: string;
  /** The last train or bus of a ride ahead leaves before the rider gets there, at this pace, or has left; or the bus is not coming. */
  late?: string;
  /** `late` of a later ride without the stop's name, for the pill where it has less room. */
  lateShort?: string;
  /** `late` is of a bus past its time: no running figure, for there is nothing to hurry for. */
  overdue?: true;
  now: TripNow;
  /** The plan's step timeline under "now", until the first ride (empty while riding and after). */
  steps: PlanStep[];
}

/** What the trip has to say away from its own screen, in place of where to and when: get off, the last train missed, arrived. */
export const tripMessage = (v: TripView, short = false): string | null =>
  ('past' in v.now && v.now.past?.short) || ('title' in v.now && v.now.title) || (short && v.lateShort) || v.late || null;

/** Before boarding, what the pill over other screens says of when to set out for the bus. */
export const departMessage = (v: TripView): DepartView | null => ('depart' in v.now && v.now.depart?.short && v.now.depart) || null;

/** What the trip view needs besides the state: the time (the countdown), location availability, the plan's timeline. */
export interface TripViewContext {
  /** The departures after a ride's bus that comes at `shown` (core/planner/later). `live`: that time is the bus's own, not a listed one. */
  later?: (l: RideLeg, shown: number, live: boolean) => Later | null;
  now?: number;
  /** Location on, off (or unsupported), or not allowed. */
  location?: 'on' | 'off' | 'denied';
  steps?: PlanStep[];
  alert?: TripAlertView | null;
  /** The trip's own bus: when to set out for it, or that it may be missed or gone (core/trip/departure). */
  departure?: Departure | null;
  /** The phone will say when it is time to go (features/trip/leave-notice); undefined: not known yet. */
  leaveNotice?: boolean;
  /** The first ride whose last service of the day the rider misses (core/trip/walk-now). */
  missed?: Missed | null;
  /** On board: what is left of the ride (core/trip/ride-left). */
  left?: RideLeft | null;
  /** On board: the bus is the one waited for, though the feed has not named it. */
  awaited?: boolean;
  /** The bus that was at the stop has just left without the rider. */
  busLeft?: boolean;
  /** Before boarding, just unlocked away from the stop: a bus may have taken the rider, and the walk or wait there may be over. */
  checking?: boolean;
  /** The side of the road of the stop the rider goes to or waits at. */
  side?: string | null;
  /** When the last bus was due, where only its time says that it has gone (epoch ms). */
  wasDue?: number | null;
  /** It was overdue when the rows ran out. */
  late?: boolean;
  /** The feed says that no bus of this ride is coming. */
  notServed?: boolean;
}

export const routeName = (index: Pick<StaticIndex, 'routes'>, id: string, lang: Lang) => {
  const r = index.routes[id];
  return r ? routeNameText(lang, r.name, r.nameEn) : id;
};
const stopName = (index: Pick<StaticIndex, 'locations'>, id: string, lang: Lang) => {
  const l = index.locations[id];
  return l ? nameFor(lang, l.name, l.nameEn) : '';
};
/** A ride end's name: a station's own, else the bus stop's. */
export const endName = (index: Pick<StaticIndex, 'locations'>, e: RideLeg['from'], lang: Lang) =>
  e.station ? withBuilding(nameFor(lang, e.station.zh, e.station.en), e.locationId, lang) : stopName(index, e.locationId, lang);
/** A ride's name: a train's line code, a bus's route name. */
const rideName = (index: Pick<StaticIndex, 'routes'>, l: RideLeg, lang: Lang) =>
  l.kind === 'rail' ? l.line : routeName(index, l.routeId, lang);

/** The pale lines' strip colours: their edge colours, which read on white (UX review of step 4). */
const PALE_EDGE: Record<string, string> = { Y: '#c9a700', O: '#c98300', LB: '#2a9cbd' };

export function trainView(l: RideLeg, lang: Lang): TrainView | undefined {
  if (l.kind !== 'rail') return undefined;
  const to = nameFor(lang, l.toward.zh, l.toward.en);
  const min = l.headwayS !== undefined ? Math.max(1, Math.round(l.headwayS / 60)) : null;
  const gap = l.lastTrainAt !== undefined ? l.lastTrainAt - l.readyAt : Infinity;
  const last = gap <= LAST_NEAR_MS ? taipeiClock(l.lastTrainAt!) : null;
  const pale = isPaleLine(l.line);
  const express = l.express ? tr(lang, '直達車', ' express') : '';
  return {
    line: l.line,
    colour: l.colour,
    pale,
    toward: tr(lang, `往 ${to}`, `to ${to}`),
    every:
      last !== null
        ? tr(lang, `末班 ${last}`, `last ${last}`)
        : min !== null
          ? tr(lang, `每 ${min} 分`, `every ${min} min`)
          : tr(lang, '等首班', 'first train'),
    ...(last !== null ? { last: gap <= LAST_SOON_MS ? ('soon' as const) : ('near' as const) } : {}),
    ...(l.express ? { express: true } : {}),
    strip: (pale && PALE_EDGE[l.line]) || l.colour || '#1d6b4f',
    label: tr(
      lang,
      `捷運 ${l.line} 線${express}往 ${to}，${last !== null ? `末班車 ${last}` : min !== null ? `約每 ${min} 分一班` : '等首班車'}`,
      `MRT ${l.line} line${express} to ${to}, ${
        last !== null ? `last train ${last}` : min !== null ? `about every ${min} min` : 'waiting for the first train'
      }`,
    ),
  };
}
/** "~90 m", "~1.2 km": a straight-line distance, so always approximate. */
export function distanceText(m: number): string {
  const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50;
  return r >= 1000 ? `~${(Math.round(m / 100) / 10).toFixed(1)} km` : `~${r} m`;
}

export function timeText(t: BusTime, lang: Lang): string {
  switch (t.kind) {
    case 'arriving':
      return tr(lang, '進站', 'Arriving');
    case 'old':
      return tr(lang, `約 ${t.min} 分`, `~${t.min} min`);
    case 'live':
      return tr(lang, `${t.min} 分`, `${t.min} min`);
    case 'updating':
      return tr(lang, '更新中…', 'Updating…');
    case 'listed':
      return t.was
        ? tr(lang, `原定約 ${taipeiClock(t.at)}`, `Due ~${taipeiClock(t.at)}`)
        : tr(lang, `約 ${taipeiClock(t.at)}`, `~${taipeiClock(t.at)}`);
    case 'every':
      return tr(lang, `每 ${t.min} 分`, `every ${t.min} min`);
    case 'none':
      return tr(lang, '無資料', 'No data');
  }
}

/** "5 分鐘前更新": the age of a time that has not been read again. */
export const ageText = (t: BusTime & { kind: 'old' }, lang: Lang): string =>
  tr(lang, `${t.ageMin} 分鐘前更新`, `updated ${t.ageMin} min ago`);

function spoken(name: string, t: BusTime, lang: Lang): string {
  switch (t.kind) {
    case 'arriving':
      return tr(lang, `${name}，進站中`, `${name}, arriving`);
    case 'live':
      return tr(lang, `${name}，${t.min} 分鐘後到站`, `${name}, in ${t.min} min`);
    case 'old':
      return tr(lang, `${name}，約 ${t.min} 分鐘後到站，${ageText(t, lang)}`, `${name}, in about ${t.min} min, ${ageText(t, lang)}`);
    case 'updating':
      return tr(lang, `${name}，到站時間更新中`, `${name}, updating its time`);
    case 'listed':
      if (t.was) return tr(lang, `${name}，原定約 ${taipeiClock(t.at)}`, `${name}, due about ${taipeiClock(t.at)}`);
      return tr(lang, `${name}，時刻表約 ${taipeiClock(t.at)}`, `${name}, timetabled about ${taipeiClock(t.at)}`);
    case 'every':
      return tr(lang, `${name}，約每 ${t.min} 分一班`, `${name}, about every ${t.min} min`);
    case 'none':
      return tr(lang, `${name}，沒有到站資料`, `${name}, no arrival data`);
  }
}

/** A row's bus is the planned one when their times are this close: a row and the plan are read up to a poll apart. */
export const SAME_BUS_MS = 2 * 60_000;
/**
 * Whether the rider may miss a row's bus: it is the one the plan says so of (`tight`, as its option said before Start), or, walking, it
 * comes before the walk shown above it is done with CATCH_MARGIN_S to spare. Judged for every row, so an unmarked one can be caught.
 */
function mayMiss(s: TripState, leg: RideLeg | null, r: BusRow, now: number | undefined): boolean {
  if (r.overdue || leg?.kind !== 'bus' || now === undefined || !(s.stage === 'walk' || s.stage === 'armed')) return false;
  const at = busAt(r.time, now);
  if (at === null) return false;
  if (leg.tight && r.routeId === leg.routeId && r.direction === leg.direction && Math.abs(at - leg.departAt) <= SAME_BUS_MS) return true;
  const walk = s.itinerary.legs[s.bus - 1];
  return s.stage === 'walk' && walk?.kind === 'walk' && at < now + (walk.arriveAt - walk.departAt) + CATCH_MARGIN_S * 1000;
}

/** The bus after a row's, but not where the trip counts on one later still: its arrival time is that one's, not of the one named. */
function nextOf(leg: RideLeg | null, r: BusRow): BusRow['next'] | null {
  const own = leg?.kind === 'bus' && leg.wait === 'timetable' && r.routeId === leg.routeId && r.direction === leg.direction;
  return own && r.next && leg.departAt > r.next.at + SAME_BUS_MS ? null : r.next;
}

/**
 * What the trip's own row says of the departures after its bus: on the way and at the stop, for a published timetable. And which of them
 * the trip counts on once the rider may be too late for the row's: the arrival time jumps to that one's, so the row has to say so
 * (`arrives`: the sheet shows an arrival time).
 */
function laterOf(
  s: TripState,
  leg: RideLeg | null,
  r: BusRow,
  next: BusRow['next'] | null,
  ctx: TripViewContext,
  lang: Lang,
  arrives: boolean,
): Pick<RowView, 'later' | 'counted'> {
  const at = ctx.now === undefined ? null : busAt(r.time, ctx.now);
  if (at === null || leg?.kind !== 'bus' || r.routeId !== leg.routeId || r.direction !== leg.direction || s.stage === 'armed') return {};
  // `next` is a listed time; the row's own may be live, and then early or late.
  let l = r.last || next?.last ? null : (ctx.later?.(leg, next?.at ?? at, !next && r.time.kind !== 'listed') ?? null);
  const own = arrives && leg.wait === 'timetable' && leg.departAt > at + SAME_BUS_MS ? leg.departAt : null;
  let further = false;
  // One further on than the times listed is listed too, with "…" before it: there may be others between.
  if (l && own !== null && own - (l.times.at(-1) ?? Infinity) >= 60_000 && (l.last === null || l.last - own >= 60_000)) {
    l = { ...l, times: [...l.times, own] };
    further = true;
  }
  const named = [next?.at, ...(l?.times ?? []), l?.last].some(t => t != null && own !== null && taipeiClock(t) === taipeiClock(own));
  return {
    ...(l ? { later: laterText(l, lang, further) } : {}),
    ...(named ? { counted: { at: taipeiClock(own!), arrive: taipeiClock(s.itinerary.arriveAt) } } : {}),
  };
}

/** At most this many bus rows: the soonest. */
export const MAX_ROWS = 3;
/** Those, the trip's own bus always among them and first among equal times: what the sheet says of "that bus" is about it. */
function shownRows(rows: readonly BusRow[], leg: RideLeg | null): BusRow[] {
  const own = rows.find(r => r.routeId === leg?.routeId && r.direction === leg.direction);
  if (!own) return rows.slice(0, MAX_ROWS);
  const as = JSON.stringify(own.time);
  const rest = rows.filter(r => r !== own);
  const at = Math.min(
    rows.findIndex(r => JSON.stringify(r.time) === as),
    MAX_ROWS - 1,
  );
  return [...rest.slice(0, at), own, ...rest.slice(at)].slice(0, MAX_ROWS);
}

/** The trip sheet's view. `rows`: the buses at the current stop (core/trip/buses `busRows`), soonest first. */
export function tripView(
  s: TripState,
  rows: readonly BusRow[],
  index: Pick<StaticIndex, 'routes' | 'locations'> & Partial<Pick<StaticIndex, 'sequences'>>,
  lang: Lang,
  ctx: TripViewContext = {},
): TripView {
  const leg = currentBus(s);
  const rowViews = (): RowView[] =>
    shownRows(rows, leg).map(r => {
      const name = routeName(index, r.routeId, lang);
      const tight = mayMiss(s, leg, r, ctx.now);
      const next = tight ? nextOf(leg, r) : null;
      const nextClock = next && taipeiClock(next.at);
      const own = leg?.kind === 'bus' && r.routeId === leg.routeId && r.direction === leg.direction;
      const untimed = r.time.kind === 'none' || r.time.kind === 'every' || !!r.byHours;
      const closing = own && untimed && ctx.now !== undefined ? closingWords(leg, index, lang, ctx.now, false) : '';
      const after = laterOf(s, leg, r, next, ctx, lang, !unsure(s.itinerary) && !ctx.missed && !ctx.notServed);
      if (!after.later && !closing) after.later = lastBusText(r.lastAt, r.maybeLast, lang) || undefined;
      return {
        badge: { label: name, main: r.routeId === leg?.routeId, open: { ...routeOf(r), occurrence: r.boarding } },
        time: r.time,
        timeText: timeText(r.time, lang),
        ...(tight ? { tight: true as const } : {}),
        ...(next
          ? {
              next: next.last
                ? tr(lang, `末班約 ${nextClock}`, `last ~${nextClock}`)
                : tr(lang, `下一班約 ${nextClock}`, `next ~${nextClock}`),
              nextAt: next.at,
            }
          : {}),
        ...(r.last ? { last: true as const } : {}),
        ...after,
        ...(closing ? { closing } : {}),
        label:
          spoken(name, r.time, lang) +
          lastSpoken(r.last, lang) +
          (tight ? tr(lang, '，可能趕不上', ', you might miss it') : '') +
          (after.counted
            ? tr(lang, `，抵達時間以 ${after.counted.at} 這班計算`, `, the arrival time is for the ${after.counted.at}`)
            : '') +
          (next
            ? tr(lang, `，下一班時刻表約 ${nextClock}`, `, the next is timetabled about ${nextClock}`) + lastSpoken(next.last, lang)
            : '') +
          (after.later ? tr(lang, `，${after.later.replace(' · ', '，')}`, `, ${after.later.replace(' · ', ', ')}`) : '') +
          (closing && tr(lang, '，', '. ') + closing),
      };
    });
  const here = s.last;
  const target = tripTarget(s);
  const away = here ? distM(here.lat, here.lon, target.lat, target.lon) : null;
  const before = s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait';
  // No arrival time where a bus has an unknown wait, as its option said. Nor once it is boarded: the time still counts the guess.
  const open = unsure(s.itinerary);
  const unsettled = maybePast(s, ctx.now ?? s.last?.at ?? 0);
  const arrive =
    s.arrivedAt !== null ? taipeiClock(s.arrivedAt) : open || s.past || unsettled ? '' : `~${taipeiClock(s.itinerary.arriveAt)}`;
  const steps = before ? (ctx.steps ?? []) : [];
  const checking = tr(lang, '正在確認位置…', 'Checking where you are…');
  if (ctx.checking)
    return { place: s.destination.name, arrive: '', steps: [], now: { kind: 'wait', title: checking, place: '', rows: [] } };
  const { missed } = ctx;
  const stopNotes = {
    ...(ctx.side ? { side: ctx.side } : {}),
    ...(ctx.busLeft ? { note: tr(lang, '上一班已離站', 'That bus has left') } : {}),
  };
  if (missed?.gone && !missed.ahead) {
    const { ride } = missed;
    // Its row names the last one's time.
    const train = trainView(ride.kind === 'rail' && ride.lastTrainAt ? { ...ride, readyAt: ride.lastTrainAt } : ride, lang);
    return {
      place: s.destination.name,
      arrive: '',
      steps: [],
      now: {
        kind: 'missed',
        title: train
          ? tr(lang, '末班車已過', 'Last train has left')
          : missed.unseen
            ? tr(lang, '末班公車可能已過', 'Last bus may have left')
            : tr(lang, '末班公車已過', 'Last bus has left'),
        place: endName(index, ride.from, lang),
        ...(train ? { train } : { badge: { label: rideName(index, ride, lang), main: true } }),
        ...(missed.unseen && ctx.wasDue
          ? { note: tr(lang, `原定約 ${taipeiClock(ctx.wasDue)}`, `It was due about ${taipeiClock(ctx.wasDue)}`) }
          : {}),
      },
    };
  }
  const late = missed
    ? lateText(missed, endName(index, missed.ride.from, lang), lang)
    : ctx.notServed
      ? tr(lang, '要搭的公車目前不會來', 'Your bus isn’t coming now')
      : (rows.length ? rows.every(r => r.overdue) : ctx.late)
        ? tr(lang, '末班公車可能誤點或已過站', 'Last bus may be late or gone')
        : null;
  const { past } = s;
  // Past the stop, there is no more to alert of, and no arrival time holds.
  const alert = past || unsettled ? null : ctx.alert;
  const overdue = !missed && !ctx.notServed;
  const pill = late
    ? {
        ...(alert ? { alert } : {}),
        place: s.destination.name,
        arrive: '',
        late,
        ...(missed?.ahead ? { lateShort: lateShortText(missed, lang) } : {}),
        ...(overdue ? { overdue: true as const } : {}),
        // No arrival time holds: the last row is only where to.
        steps: steps.map(p => (p.kind === 'place' && p.role === 'destination' ? { ...p, time: null, aria: p.name } : p)),
      }
    : { ...(alert ? { alert } : {}), place: s.destination.name, arrive, steps };
  // The last bus of the night has a warning of its own.
  const depart =
    !late && ctx.departure && leg ? { depart: departView(ctx.departure, routeName(index, leg.routeId, lang), lang, ctx.leaveNotice) } : {};
  switch (s.stage) {
    case 'armed': {
      const train = leg && trainView(leg, lang);
      const place = leg ? endName(index, leg.from, lang) : s.destination.name;
      const now = ctx.now ?? 0;
      const later = s.armed?.departAt != null && ctx.now !== undefined && now < armedFrom(s);
      // Live times are for buses now: a later departure lists none until its first ride is close (a train keeps its frequency).
      const loc = ctx.location ?? 'on';
      const reason: ArmedReason = loc !== 'on' ? 'location' : later ? 'later' : 'origin';
      const leave = taipeiClock(s.itinerary.departAt);
      const { dayOffset } = leaveAtParts(s.itinerary.departAt, now);
      const day = dayOffset > 0 ? dayChip(dayOffset, now, lang).text : '';
      const leaves = tr(lang, `${day && `${day} `}${leave} 出發`, `Leaves ${day && `${day.replace('Tomorrow', 'tomorrow')} `}at ${leave}`);
      const status =
        reason === 'location'
          ? loc === 'denied'
            ? tr(lang, '在設定中允許定位即可導引', 'Allow location in Settings for guidance')
            : tr(lang, '開啟定位即可導引', 'Turn on location for guidance')
          : reason === 'later'
            ? leaves
            : tr(lang, `到 ${place} 後開始導引`, `Guidance starts when you reach ${place}`);
      const left = Math.ceil((s.itinerary.departAt - now) / 60_000);
      const countdown =
        reason === 'later' && left > 0 && left < 60 ? tr(lang, `還有 ${left} 分`, left === 1 ? 'in 1 min' : `in ${left} min`) : null;
      return {
        ...pill,
        now: {
          kind: 'armed',
          reason,
          status,
          action: reason !== 'location' ? null : loc === 'denied' ? 'settings' : 'locate',
          countdown,
          ...(later && reason === 'location' ? { leave: leaves } : {}),
          ...(later ? { note: tr(lang, '到時間不會提醒，請自己設鬧鐘', 'The app won’t remind you then. Set your own alarm.') } : {}),
          distance: reason === 'origin' && away !== null ? distanceText(away) : null,
          place,
          ...(train && leg?.from.exit ? { exit: leg.from.exit } : {}),
          // Live times only where the rider could be at the stop for them: not for a later departure (today's buses are not its
          // bus), nor with a fix placing the rider away (a bus in 2 min is not theirs). With no fix, the first leg's times.
          rows: later || here ? [] : rowViews(),
          ...(train ? { train } : {}),
        },
      };
    }
    case 'walk': {
      const fromLeg = leg ? s.itinerary.legs[s.itinerary.legs.indexOf(leg) - 1] : undefined;
      const planned = fromLeg?.kind === 'walk' ? fromLeg : undefined;
      // One walk for this and the timeline's first step (the controller starts it at the rider: core/trip/walk-now).
      const m = (planned?.walk?.source === 'routed' ? planned.walk.m : planned?.straightM) ?? away ?? 0;
      const min = Math.max(1, planned ? Math.round((planned.arriveAt - planned.departAt) / 60_000) : 0);
      const train = leg && trainView(leg, lang);
      return {
        ...pill,
        now: {
          kind: 'walk',
          distance: distanceText(m),
          minutes:
            train && planned?.platformS
              ? tr(lang, `到月台約 ${min} 分`, `~${min} min to the platform`)
              : tr(lang, `約 ${min} 分`, `~${min} min`),
          place: leg ? endName(index, leg.from, lang) : '',
          ...stopNotes,
          ...depart,
          rows: rowViews(),
          ...(train ? { train } : {}),
          ...(leg?.from.exit ? { exit: leg.from.exit } : {}),
        },
      };
    }
    case 'wait': {
      const train = leg && trainView(leg, lang);
      return {
        ...pill,
        now: {
          kind: 'wait',
          place: leg ? endName(index, leg.from, lang) : '',
          ...stopNotes,
          ...depart,
          rows: rowViews(),
          ...(train ? { train } : {}),
          ...(train && leg?.from.exit ? { exit: leg.from.exit } : {}),
        },
      };
    }
    case 'ride':
    case 'getOff': {
      const counted = stopsLeft(s, (routeId, dir, after, before) => passBysBetween(index.sequences?.[`${routeId}:${dir}`], after, before));
      // Without the ride's own times: the count from the fixes, and the plan's whole ride.
      const {
        stops: left,
        stopsAbout,
        minutes,
        minutesAbout,
      } = ctx.left ?? { stops: counted, stopsAbout: false, minutes: null, minutesAbout: true };
      const stopsText = (n: number, about: boolean, en: string) =>
        tr(lang, `${about ? '約 ' : ''}${n} 站`, `${about ? en : ''}${n} ${n === 1 ? 'stop' : 'stops'}`);
      const minutesText = (n: number, about: boolean, en: string) => tr(lang, `${about ? '約 ' : ''}${n} 分`, `${about ? en : ''}${n} min`);
      const after = leg ? nextBus(s.itinerary, s.itinerary.legs.indexOf(leg) + 1) : -1;
      const afterLeg = after >= 0 ? s.itinerary.legs[after] : undefined;
      const train = leg && trainView(leg, lang);
      const nextTrain = afterLeg && afterLeg.kind !== 'walk' ? trainView(afterLeg, lang) : undefined;
      // Having been at the stop as the ride's end, wherever the bus went on to; else not away from it, for a route can come by it before (a
      // station's exits can be far from its platform).
      const there =
        (s.atPole || left === 0) &&
        !!leg &&
        !!here &&
        (leg.kind === 'rail' || !!s.by?.end || distM(here.lat, here.lon, leg.to.lat, leg.to.lon) <= TRIP.passedM);
      const rideMin = leg ? Math.max(1, Math.round((leg.arriveAt - leg.departAt) / 60_000)) : 0;
      return {
        ...pill,
        now: {
          kind: s.stage,
          badge:
            leg && !train && (s.onBus?.routeId != null || ctx.awaited)
              ? {
                  label: routeName(index, leg.routeId, lang),
                  main: true,
                  open: { ...routeOf(leg), occurrence: nextOccurrence(index, leg, s, left), aboard: true },
                }
              : null,
          ...(train ? { train } : {}),
          ...(train && leg?.to.exit ? { exit: leg.to.exit } : {}),
          stops: left !== null ? stopsText(left, stopsAbout, '~') : null,
          minutes: minutesText(minutes ?? rideMin, minutesAbout, '~'),
          spoken: [
            ...(left !== null ? [stopsText(left, stopsAbout, 'about ')] : []),
            minutesText(minutes ?? rideMin, minutesAbout, 'about '),
          ].join(tr(lang, '，', ', ')),
          getOff: leg ? endName(index, leg.to, lang) : '',
          ...(leg && past
            ? pastWords(past, endName(index, leg.to, lang), nextStop(index, s, lang), away ?? 0, lang)
            : unsettled === 'checking'
              ? { title: checking }
              : leg && unsettled
                ? maybeWords(endName(index, leg.to, lang), !!s.beyond?.end, lang)
                : {
                    title:
                      s.stage !== 'getOff'
                        ? null
                        : there
                          ? tr(lang, '在這站下車', 'Get off here')
                          : tr(lang, '下一站下車', 'Get off next stop'),
                  }),
          // Underground there is no fix to place the train, nor a bus by the clock: a static strip, no moving bead.
          strip: past
            ? ['passed', 'getOff', 'here']
            : unsettled
              ? []
              : train || stopsAbout
                ? staticStrip(left)
                : strip(left, s.stage === 'getOff'),
          // Past the stop, the way on is another one.
          next:
            past || unsettled
              ? null
              : afterLeg && afterLeg.kind !== 'walk'
                ? {
                    kind: 'bus',
                    label: rideName(index, afterLeg, lang),
                    ...(nextTrain ? {} : { open: { ...routeOf(afterLeg), occurrence: afterLeg.boarding } }),
                    ...(nextTrain ? { train: nextTrain } : {}),
                    ...(nextTrain && train && changeInStation(s.itinerary.legs, leg!, afterLeg) ? { inStation: true } : {}),
                  }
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

/** "可能趕不上末班車": the last service this pace misses; of a later ride, `from` where, and whether it has left already. */
function lateText({ ride, gone, ahead, unseen }: Missed, from: string, lang: Lang): string {
  const [zh, en] = ride.kind === 'rail' ? ['末班車', 'last train'] : ['末班公車', 'last bus'];
  if (!ahead) return tr(lang, `可能趕不上${zh}`, `You might miss the ${en}`);
  if (gone && unseen) return tr(lang, `${from}的${zh}可能已過`, `The ${en} from ${from} may have left`);
  return gone
    ? tr(lang, `${from}的${zh}已過`, `The ${en} from ${from} has left`)
    : tr(lang, `可能趕不上${from}的${zh}`, `You might miss the ${en} from ${from}`);
}

/** The same of a later ride without its stop: "Your trip:" and a long name would not fit the pill over a plan, nor the largest text anywhere. */
function lateShortText({ ride, gone, unseen }: Missed, lang: Lang): string {
  const [zh, en] = ride.kind === 'rail' ? ['後段末班車', 'train'] : ['後段末班公車', 'bus'];
  if (!gone) return tr(lang, `可能趕不上${zh}`, `You might miss the last ${en}`);
  return unseen ? tr(lang, `${zh}可能已過`, `A last ${en} may have left`) : tr(lang, `${zh}已過`, `A last ${en} has left`);
}

/** The rider's next stop on their bus: by the stops left that the trip shows, which move on also while nobody has named the bus. */
function nextOccurrence(index: Partial<Pick<StaticIndex, 'sequences'>>, leg: RideLeg, s: TripState, left: number | null): number {
  if (left === null) return Math.min((s.reached ?? leg.boarding) + 1, leg.alighting);
  const visits = index.sequences?.[`${leg.routeId}:${leg.direction}`];
  const after = (pos: number) => leg.alighting - pos - passBysBetween(visits, pos, leg.alighting);
  let next = leg.alighting;
  while (next - 1 > leg.boarding && after(next - 1) < left) next--;
  return next;
}

/** "最晚 02:48 出發", "可能趕不上 02:51 · 下一班 03:11": a time by a timetable alone never says that the bus has left. */
function departView(d: Departure, route: string, lang: Lang, told: boolean | undefined): DepartView {
  const bus = taipeiClock(d.bus);
  const then = d.last
    ? tr(lang, '（末班）', ', the last bus')
    : d.next
      ? d.next.last
        ? tr(lang, ` · 末班 ${taipeiClock(d.next.at)}`, ` · last ${taipeiClock(d.next.at)}`)
        : tr(lang, ` · 下一班 ${taipeiClock(d.next.at)}`, ` · next ${taipeiClock(d.next.at)}`)
      : '';
  switch (d.kind) {
    case 'leaveBy': {
      const text = tr(lang, `最晚 ${taipeiClock(d.at!)} 出發`, `Leave by ${taipeiClock(d.at!)}`);
      const small = told
        ? tr(lang, '該出發時會通知您', 'We’ll notify you when it’s time to go')
        : tr(lang, '該出發時不會通知您', 'The app won’t tell you when to go');
      return { text, ...(told === undefined ? {} : { small }), short: text, warn: false };
    }
    case 'leaveNow':
      return {
        text: tr(lang, `現在走過去才趕得上${/^[\x20-\x7e]/.test(route) ? ' ' : ''}${route}`, `Head there now to catch the ${route}`),
        short: tr(lang, '現在走過去', 'Head there now'),
        warn: true,
      };
    case 'mightMiss': {
      const short = tr(lang, `可能趕不上 ${bus}`, `Might miss the ${bus}`);
      return { text: short + then, short, warn: true };
    }
    case 'missed': {
      const short = tr(lang, `可能已錯過 ${bus}`, `May have missed the ${bus}`);
      return { text: short + then, short, warn: true };
    }
    case 'late':
      return { text: tr(lang, `${bus} 這班可能誤點`, `The ${bus} may be late`) + then, warn: false };
    case 'gone':
      return {
        text: tr(lang, `${bus} 這班應已開走`, `The ${bus} should have left`) + then,
        short: tr(lang, `${bus} 應已開走`, `${bus} should have left`),
        warn: true,
      };
  }
}

/** The stop a rider carried past theirs can get off at. */
function nextStop(index: Partial<Pick<StaticIndex, 'sequences'>> & Pick<StaticIndex, 'locations'>, s: TripState, lang: Lang): string {
  const bus = s.onBus?.routeId != null ? s.onBus : currentBus(s);
  const visit = s.past?.next && bus ? index.sequences?.[`${bus.routeId}:${bus.direction}`]?.[s.past.next.pos] : null;
  return visit ? stopName(index, visit.locationId, lang) || visit.name : '';
}

/** A walk back longer than this is no advice. */
const WALK_BACK_MAX_MIN = 20;
/** It looks passed, and nothing has told since: words that are right either way. */
function maybeWords(stop: string, end: boolean, lang: Lang): { title: string; past: { note: string; short: string; news: string } } {
  const title = tr(lang, '可能已過站', 'You may have passed your stop');
  const note = end
    ? tr(lang, `請在「${stop}」下車；若已過站，請儘快下車。`, `Get off at ${stop}, or as soon as you can if it has gone by.`)
    : tr(lang, `請在「${stop}」下車；若已過站，請在下一站下車。`, `Get off at ${stop}, or at the next stop if it has gone by.`);
  return { title, past: { note, short: tr(lang, '可能已過站', 'May have passed your stop'), news: note } };
}
/** Past the get-off stop: for sure on the bus still, or on it or on foot. */
function pastWords(
  past: Past,
  stop: string,
  next: string,
  awayM: number,
  lang: Lang,
): { title: string; past: { note: string; short: string; news: string } } {
  // "13 分" and "400 公尺" never break in the middle.
  const whole = (t: string) => t.replace(/ /g, '\u00a0');
  const metres = (m: number) => {
    const t = distanceText(m).slice(1);
    return whole(t.replace('km', tr(lang, '公里', 'km')).replace(/m$/, tr(lang, '公尺', 'm')));
  };
  if (!past.sure) {
    const short = tr(lang, '已過下車站', 'You’re past your stop');
    const off =
      past.next === null
        ? tr(lang, '還在車上的話，請儘快下車。', 'Still on the bus? Get off as soon as you can.')
        : tr(lang, '還在車上的話，請在下一站下車。', 'Still on the bus? Get off at the next stop.');
    const m = metres(awayM);
    const back = tr(lang, `走回「${stop}」${whole(`約 ${m}`)}。`, ` About ${m} back to ${stop}.`);
    return { title: short, past: { note: off + back, short, news: off } };
  }
  const min = past.next ? Math.max(1, Math.round(walkSeconds(past.next.backM) / 60)) : 0;
  const off =
    past.next === null
      ? tr(lang, '請儘快下車', 'Get off as soon as you can')
      : next
        ? tr(lang, `請在下一站「${next}」下車`, `Get off at the next stop, ${next}`)
        : tr(lang, '請在下一站下車', 'Get off at the next stop');
  const back = !past.next
    ? ''
    : min > WALK_BACK_MAX_MIN
      ? tr(lang, `，離「${stop}」${whole(`約 ${metres(past.next.backM)}`)}`, ` About ${metres(past.next.backM)} from ${stop}.`)
      : tr(lang, `，走回去${whole(`約 ${min} 分`)}`, ` About ${whole(`${min} min`)} walk back.`);
  const note = lang === 'en' ? `${off}.${back}` : `${off}${back}。`;
  return {
    title: tr(lang, `已過站：${stop}`, `You’ve passed ${stop}`),
    past: {
      note,
      short:
        past.next === null
          ? tr(lang, '已過站，請儘快下車', 'Passed your stop, get off as soon as you can')
          : tr(lang, '已過站，請在下一站下車', 'Passed your stop, get off at the next one'),
      news: note,
    },
  };
}

/** The stop strip: up to two passed stops, where the bus is, the stops ahead and the get-off stop (5 dots at most, `more` for those left out). */
function strip(stops: number | null, next: boolean): StripDot[] {
  if (stops === null) return [];
  // "Get off next stop": none between, also where the count is a little behind.
  const left = next ? Math.min(1, stops) : stops;
  if (left > 4) return ['here', 'ahead', 'more', 'ahead', 'getOff'];
  const dots: StripDot[] = ['passed', 'passed', 'here'];
  for (let i = 1; i < left; i++) dots.push('ahead');
  if (left > 0) dots.push('getOff');
  else dots[dots.length - 1] = 'getOff';
  return dots.slice(-5);
}

/** Between two trains, only a change inside one station's paid area (no gates to pass, no street to walk). */
function changeInStation(legs: Itinerary['legs'], from: RideLeg, to: RideLeg): boolean {
  const between = legs.slice(legs.indexOf(from) + 1, legs.indexOf(to));
  return between.length > 0 && between.every(l => l.kind === 'walk' && !!l.change && !l.change.throughGates);
}

/**
 * A train's strip: the stations ahead and the get-off one, nothing marking where the train is (it cannot be known underground). None
 * when the get-off station is next: a lone ring would only say what the bell line does.
 */
function staticStrip(left: number | null): StripDot[] {
  if (left === null || left <= 1) return [];
  if (left > 5) return ['ahead', 'ahead', 'more', 'ahead', 'getOff'];
  const dots: StripDot[] = [];
  for (let i = 1; i < left; i++) dots.push('ahead');
  dots.push('getOff');
  return dots;
}
