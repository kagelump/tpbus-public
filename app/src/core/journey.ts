// Journey mode: what the journey bar shows for a ride reminder, from the native status and its route snapshot. Pure, so the bar
// and its tests share one reading of the status; the iOS Live Activity mirrors the same rules in RideLiveActivityContent.swift.
//
// The visuals carry as few words as possible: the bus carries the route number and the dots show the stops. Every number obeys the
// same freshness rule as the Live Activity (a fix at most 15 s old with high confidence): a stale or missing ETA is never shown, and
// the bar says what it knows instead. The accessible label always spells out what the drawing shows.
//
// The big number is always the stops left, on every surface (design review v2): it is what the tracker counts. The minutes are only
// the distance left at the bus's current speed (no lights, no dwell), so they stay small and approximate ("~6 min").
import { isPassBy, passBysBetween } from './pass-by';
import { distM } from './geo';
import { tr, type Lang } from './i18n';
import type { RideRouteSnapshot, RideStatus } from './ride-reminder';
import { estimateRider, reminderEvidence } from './rider-estimate';

/**
 * How the get-off alert comes, which depends on the installed app and the ride. `steps`: one ordinary notification, a strong one that
 * repeats, or (a GPS alert only) an early "Get ready" a minute or two out and then the repeated one. `short`: a GPS alert that may come less
 * than 20 seconds before the stop.
 */
export interface AlertPlan {
  steps: 'once' | 'repeated' | 'ready-first';
  short?: boolean;
}

/** Nearer than this, a GPS alert may come less than 20 seconds out: 20 s at 8 m/s, a bus between stops. */
const GPS_20S_M = 160;

/** The alert's plan, from what the installed app said it can do and the ride's snapshot (without one, the least is promised). */
export const alertPlan = (
  caps: { repeatedAlert?: boolean; getReady?: boolean } | undefined,
  snapshot: Pick<RideRouteSnapshot, 'alertWithinM' | 'getReadyWithinM'> | undefined,
): AlertPlan => ({
  steps: !caps?.repeatedAlert ? 'once' : caps.getReady && snapshot?.getReadyWithinM !== undefined ? 'ready-first' : 'repeated',
  short: !((snapshot?.alertWithinM ?? 0) >= GPS_20S_M),
});

/** How near the opened-from stop the rider must stand, and how fresh the fix must be, for it to count as the boarding stop. */
export const BOARDING_NEAR_M = 80;
export const BOARDING_FIX_MAX_AGE_MS = 60_000;

/**
 * The boarding stop the rider's own clues give: the stop the route was opened from, when the rider is standing near it and it
 * comes before the get-off stop. On a route that passes a stop twice, this tells the tracker which pass the ride starts from; without
 * it the tracker places the rider from GPS alone. Returns the displayed occurrence, or undefined when the clues don't agree.
 */
export function inferredBoarding(
  context: { occurrence: number; lat: number; lon: number } | null | undefined,
  destination: number,
  fix: { lat: number; lon: number; at: number; accuracy?: number | null } | null | undefined,
  now: number,
): number | undefined {
  if (!context || !fix || context.occurrence >= destination) return undefined;
  if (now - fix.at > BOARDING_FIX_MAX_AGE_MS || fix.at > now + 1000) return undefined;
  if (fix.accuracy != null && fix.accuracy > BOARDING_NEAR_M) return undefined;
  return distM(fix.lat, fix.lon, context.lat, context.lon) <= BOARDING_NEAR_M ? context.occurrence : undefined;
}

export type JourneyPhase =
  'finding' | 'off-route' | 'uncertain' | 'progress' | 'location' | 'alerted' | 'left' | 'missed' | 'expired' | 'failed';

export interface JourneyLine {
  /** A dot for the last stop passed, left of the bus. */
  passed: boolean;
  /** Dots right of the bus, the get-off stop last. 0: no line at all. */
  ahead: number;
  /** Stops left out before the get-off stop on a long ride (drawn as a gap). */
  hidden: number;
  /** Where the bus sits between the last stop passed and the next one, 0–1. Absent: no bus is drawn. */
  bus?: number;
  /** The get-off stop pulses: the alert has fired. */
  alert?: boolean;
}

export interface JourneyView {
  sessionId: string;
  route: string;
  destination: string;
  phase: JourneyPhase;
  /** The words or number at the right of the bar. */
  headline: string;
  /** The headline is a number (the stops left), drawn large. */
  big: boolean;
  /** Fresh progress only: the rough minutes left, small ("~6 min"). */
  eta?: string;
  /** Fresh progress only: the plate of the bus the rider is on, once the live feed has shown which one it is (core/journey-vehicle). */
  vehicle?: string;
  /** On a long last leg: the alert comes once the stop is near (`alertComesLater`). */
  note?: string;
  /** A GPS alert that is on: when it comes, after the headline (not in `label`: the bar may say it at more length instead). */
  when?: string;
  /** The next stop's name, when fresh and not the get-off stop (spoken; the route list marks it on screen). */
  nextStop?: string;
  line: JourneyLine;
  /** Everything the drawing shows, in words, for VoiceOver and TalkBack. */
  label: string;
  /** Still tracking (End applies); otherwise the bar shows a final state with a dismiss button. */
  active: boolean;
}

/** Longest run of stops drawn one by one; a longer ride shows the next two, a gap and the get-off stop. */
export const JOURNEY_MAX_DOTS = 4;

const ACTIVE = new Set(['acquiring', 'tracking', 'approaching', 'uncertain']);
/** Whether a reminder status still tracks toward the alert (the native runtime's active states). */
export const reminderActive = (status: RideStatus | null): status is RideStatus => status !== null && ACTIVE.has(status.state);

/**
 * Progress the rider can trust right now: the matcher's position, tracking with high confidence and a fix within the display estimate's
 * reminder limit (core/freshness.ts: 15 s, the Live Activity's rule, which the route list shares).
 */
export function freshJourneyProgress(status: RideStatus, now: number): boolean {
  const match = reminderEvidence(status);
  return !!match && estimateRider({ evidence: [match], boarding: 'unknown', purpose: 'display', now }).confidence === 'high';
}

/** `next`, or the first stop after it when it is a point the bus only drives past; never beyond the destination. */
function nextStopFrom(stops: RideRouteSnapshot['stops'] | undefined, next: number | undefined, to: number): number | undefined {
  while (next !== undefined && next !== to && stops?.[next] && isPassBy(stops[next]!)) next++;
  return next;
}

/** Where the bus is between the last stop passed and the next, from road distances; 0 (at the last stop) when they are unknown. */
export function journeyBusFraction(status: RideStatus, snapshot: RideRouteSnapshot | undefined): number {
  const stops = snapshot?.stops;
  let last = status.lastPassedOccurrence,
    next = status.nextOccurrence;
  // Between stops, not the points the bus only drives past on the way: the line has no dot for those, so the bus runs on through them.
  while (last !== undefined && last > 0 && stops?.[last] && isPassBy(stops[last]!)) last--;
  next = nextStopFrom(stops, next, status.destinationOccurrence);
  if (!stops || last === undefined || next === undefined || status.remainingDistanceM === undefined) return 0;
  const from = stops[last]?.distanceM,
    to = stops[next]?.distanceM,
    end = stops[status.destinationOccurrence]?.distanceM;
  if (from === undefined || to === undefined || end === undefined || !(to > from)) return 0;
  const at = end - status.remainingDistanceM;
  return Math.max(0, Math.min(1, (at - from) / (to - from)));
}

/** The minutes left as the phone's own card shows them. */
export function minutes(status: RideStatus): number | undefined {
  const s = status.estimatedSeconds;
  return s !== undefined && Number.isFinite(s) && s >= 0 && s <= 10_800 ? Math.max(1, Math.round(s / 60)) : undefined;
}

/**
 * One stop left, but so far off that the alert still waits: the matcher gives it 2 km or, at the bus's speed, three minutes before the stop
 * (LONG_LEG_LEAD in native/ride-reminder/matcher.c). The minutes shown are a steadier estimate than that speed gives, so they do not say when:
 * the alert itself ends this. The iPhone's and Android's cards have the same rule.
 */
const alertComesLater = (left: number, { remainingDistanceM: m }: RideStatus) => left === 1 && m !== undefined && m > 2000;

/** How long a fix lets the bar say the alert is on without a stop count. */
export const ALERT_ON_MS = 15_000;
/**
 * No stop count, but the alert works: without a road shape, or in a gap of one, the straight lines between stops say nothing of the route, and
 * the alert does not need them, so a fresh fix will do. The iPhone's and Android's cards have the same rule.
 */
export const countless = (s: RideStatus, now: number) =>
  (s.mode === 'stop-sequence' || s.mode === 'road-gaps') &&
  s.state === 'uncertain' &&
  s.reason === 'off-route' &&
  now - (s.lastFixAtMs ?? 0) <= ALERT_ON_MS;
/** A GPS alert with a position to go by. */
export const gpsOn = (s: RideStatus, now: number): boolean =>
  s.mode === 'proximity' && (s.state === 'tracking' || s.state === 'approaching') && now - (s.lastFixAtMs ?? 0) <= ALERT_ON_MS;

/** The stops left. The tracker counts the snapshot's rows, points the bus only drives past among them; the app counts stops only. */
export function stopsLeft(status: RideStatus, snapshot: RideRouteSnapshot | undefined): number {
  const to = status.destinationOccurrence,
    counted = status.remainingStops ?? 1;
  return Math.max(1, counted - (to === undefined ? 0 : passBysBetween(snapshot?.stops, to - counted, to)));
}

/** The stops left on the rider's own ride, for the get-off stop's row; undefined whenever the bar shows no count (`journeyView`). */
export const rideStopsLeft = (status: RideStatus, snapshot: RideRouteSnapshot | undefined, now: number): number | undefined =>
  reminderActive(status) && status.state !== 'acquiring' && status.mode !== 'proximity' && freshJourneyProgress(status, now)
    ? stopsLeft(status, snapshot)
    : undefined;

const noLine: JourneyLine = { passed: false, ahead: 0, hidden: 0 };
const destinationOnly: JourneyLine = { passed: false, ahead: 1, hidden: 0 };

/**
 * The bar for a status, or null when there is nothing to show (no session, or the rider stopped it). `vehicle`: the matched plate; `gone`:
 * after the alert, the rider is past or away from the stop. `plan`: how the alert comes.
 */
export function journeyView(
  status: RideStatus | null,
  snapshot: RideRouteSnapshot | undefined,
  now: number,
  lang: Lang,
  vehicle?: string,
  gone = false,
  plan: AlertPlan = alertPlan(undefined, snapshot),
): JourneyView | null {
  if (!status?.sessionId || status.state === 'cancelled') return null;
  const base = {
    sessionId: status.sessionId,
    route: status.routeName,
    destination: status.destinationName,
    active: ACTIVE.has(status.state),
  };
  const view = (phase: JourneyPhase, headline: string, line: JourneyLine, extra: Partial<JourneyView> = {}): JourneyView => ({
    ...base,
    phase,
    headline,
    big: false,
    line,
    // Says every word the bar shows (WCAG 2.5.3): the stop, the route the small row shows, the state.
    label: `${status.destinationName}. ${tr(lang, `路線 ${status.routeName}`, `Route ${status.routeName}`)}. ${headline.replace(' · ', ', ')}.`,
    ...extra,
  });
  switch (status.state) {
    case 'alerted': {
      // What the second alert said, which a tap on it opens.
      if (status.carriedPastAtMs !== undefined)
        return view(
          'alerted',
          status.carriedPastLast
            ? tr(lang, '已過站，請儘快下車', 'Passed your stop, get off as soon as you can')
            : tr(lang, '已過站，請在下一站下車', 'Passed your stop, get off at the next one'),
          noLine,
        );
      if (gone) return view('left', tr(lang, '已離開這一站', 'You’ve left this stop'), noLine);
      const headline =
        status.mode === 'proximity' || status.alert === 'qualified'
          ? tr(lang, '可能快到了，請留意站名', 'Nearly there? Check the stop name')
          : tr(lang, '下一站下車', 'Get off next');
      return view('alerted', headline, status.mode === 'proximity' ? noLine : { passed: true, ahead: 1, hidden: 0, bus: 0, alert: true });
    }
    case 'missed':
      return view('missed', tr(lang, '已經過目的地', 'Destination passed'), noLine);
    case 'expired':
      return view('expired', tr(lang, '已到期', 'Expired'), noLine);
    case 'failed':
      return view('failed', tr(lang, '已停止追蹤', 'Tracking stopped'), noLine);
  }
  // A place alone has no stops to draw, and its alert is on only while there is a position.
  const waiting = status.mode === 'proximity' ? noLine : destinationOnly;
  if (status.state === 'acquiring') return view('finding', tr(lang, '正在確認位置', 'Finding your position'), waiting);
  if (gpsOn(status, now) && status.getReady)
    return view('location', tr(lang, '快到了，請準備下車', 'Almost there. Get ready'), noLine, {
      when: tr(lang, '到站前會再提醒', 'we’ll alert you again'),
    });
  if (gpsOn(status, now))
    return view('location', tr(lang, 'GPS 提醒已開啟', 'GPS alert on'), noLine, {
      when:
        plan.steps === 'ready-first'
          ? tr(lang, '到站前約 1～2 分鐘通知', 'about 1–2 minutes before')
          : plan.short
            ? tr(lang, '到站前不到 20 秒通知', 'less than 20 seconds before the stop')
            : tr(lang, '到站前約 20 秒通知', 'about 20 seconds before the stop'),
    });
  if (status.state === 'uncertain' && status.reason === 'off-route')
    return view(
      'off-route',
      countless(status, now)
        ? tr(lang, '提醒已開啟，暫無站數', 'Alert on · No stop count')
        : status.mode === 'stop-sequence' || status.mode === 'road-gaps'
          ? tr(lang, '位置尚不確定', 'Position uncertain')
          : tr(lang, '目前不在這條路線上', 'Not on this route right now'),
      destinationOnly,
    );
  if (!freshJourneyProgress(status, now)) return view('uncertain', tr(lang, '位置尚不確定', 'Position uncertain'), waiting);

  const stops = snapshot?.stops,
    to = status.destinationOccurrence,
    left = stopsLeft(status, snapshot);
  const min = minutes(status);
  const headline = tr(lang, `${left} 站`, `${left} ${left === 1 ? 'stop' : 'stops'}`);
  const eta = min !== undefined ? tr(lang, `約 ${min} 分`, `~${min} min`) : undefined;
  const next = nextStopFrom(stops, status.nextOccurrence, to);
  const nextStop = next !== undefined && next !== to ? stops?.[next]?.name : undefined;
  const note = alertComesLater(left, status) ? tr(lang, '接近時通知您', 'Alert when you’re close') : undefined;
  const ahead = left <= JOURNEY_MAX_DOTS ? left : 3;
  const line: JourneyLine = {
    passed: status.lastPassedOccurrence !== undefined,
    ahead,
    hidden: left - ahead,
    bus: journeyBusFraction(status, snapshot),
  };
  const label = [
    status.destinationName,
    tr(lang, `路線 ${status.routeName}`, `Route ${status.routeName}`), // the bus on the line carries it
    tr(lang, `剩 ${left} 站`, `${left} ${left === 1 ? 'stop' : 'stops'} left`),
    min !== undefined ? tr(lang, `約 ${min} 分鐘`, `About ${min} min`) : undefined,
    note,
    nextStop ? tr(lang, `下一站 ${nextStop}`, `Next stop: ${nextStop}`) : undefined,
    vehicle && !note ? tr(lang, `車號 ${vehicle}`, `Bus ${vehicle}`) : undefined,
  ]
    .filter(Boolean)
    .join(tr(lang, '。', '. '));
  return {
    ...base,
    phase: 'progress',
    headline,
    big: true,
    ...(eta ? { eta } : {}),
    ...(note ? { note } : vehicle ? { vehicle } : {}),
    nextStop,
    line,
    label: `${label}${tr(lang, '。', '.')}`,
  };
}
