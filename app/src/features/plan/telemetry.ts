// features/plan/telemetry: the trip planner's and the active trip's outcome events (analytics catalog `plan_ended`, `trip_ended`) and
// the start/destination box's searches (`search_ended`, mode `plan_place`). Loaded with the planner's chunk; every field is a fixed
// bucket, never a place, a stop, a route or a time of day.
import type { AnalyticsEvent } from '../../analytics';
import type { ReadStore } from '../../core/store';
import type { TripStage, TripState } from '../../core/trip/trip';
import type { PlanView } from './controller';

type Props<N extends AnalyticsEvent['name']> = Extract<AnalyticsEvent, { name: N }>['properties'];
type PlanEnded = Props<'plan_ended'>;
type TripEnded = Props<'trip_ended'>;

const RESULT_RANK: readonly PlanEnded['result'][] = [
  'not_planned',
  'blocked',
  'no_stops_near_start',
  'no_stops_near_end',
  'no_route',
  'options',
];
const PROBLEM: Record<NonNullable<PlanView['problem']>, PlanEnded['problem']> = {
  noOrigin: 'no_origin',
  noDestination: 'no_destination',
  noLocation: 'no_location',
  locationDenied: 'location_denied',
  same: 'same',
};
const EMPTY: Record<'noStopsNearOrigin' | 'noStopsNearDestination' | 'noRoute', PlanEnded['result']> = {
  noStopsNearOrigin: 'no_stops_near_start',
  noStopsNearDestination: 'no_stops_near_end',
  noRoute: 'no_route',
};
const STAGE: Record<TripStage, TripEnded['furthest']> = {
  armed: 'armed',
  walk: 'walk',
  wait: 'wait',
  ride: 'ride',
  getOff: 'get_off',
  finalWalk: 'final_walk',
  arrived: 'arrived',
};
const STAGE_ORDER: readonly TripEnded['furthest'][] = ['armed', 'walk', 'wait', 'ride', 'get_off', 'final_walk', 'arrived'];

export const countBucket = (n: number): PlanEnded['options'] => (n < 1 ? '0' : n < 2 ? '1' : n < 5 ? '2_4' : '5_plus');
const fewBucket = (n: number): TripEnded['replans'] => (n < 1 ? '0' : n < 2 ? '1' : '2_plus');
export const tripDuration = (ms: number): TripEnded['duration'] =>
  !(ms >= 0) || ms < 300_000 ? 'under_5m' : ms < 900_000 ? '5_15m' : ms < 1_800_000 ? '15_30m' : ms < 3_600_000 ? '30_60m' : '60m_plus';

/** What a plan view says: its result, problem, options and live state. */
export function planResult(v: PlanView): PlanEnded['result'] {
  if (v.status === 'blocked') return 'blocked';
  if (!v.plan || (v.status !== 'ready' && v.status !== 'live')) return 'not_planned';
  if (v.plan.empty) return EMPTY[v.plan.empty];
  return v.rows.length ? 'options' : 'no_route';
}

/** One planner visit's summary, fed each plan view; `end` gives the event once. */
export class PlanVisit {
  private result: PlanEnded['result'] = 'not_planned';
  private problem: PlanEnded['problem'] = 'none';
  private options = 0;
  private changed = false;
  /** The plan the option choice is judged against, and the option it first selected (live passes keep that selection by key). */
  private plan: PlanView['plan'] | undefined;
  private first: PlanView['selectedKey'] | undefined;
  private live = false;
  private metro = false;

  see(v: PlanView): void {
    const r = planResult(v);
    if (RESULT_RANK.indexOf(r) >= RESULT_RANK.indexOf(this.result)) {
      this.result = r;
      this.problem = v.problem ? PROBLEM[v.problem] : 'none';
    }
    if (r === 'options') this.options = Math.max(this.options, v.rows.length);
    if (v.plan !== this.plan) {
      this.plan = v.plan;
      this.first = v.selectedKey;
    } else if (v.selectedKey && v.selectedKey !== this.first) this.changed = true;
    if (v.status === 'live') this.live = true;
    if (v.withMetro && v.itineraries.some(it => it.legs.some(l => l.kind === 'rail'))) this.metro = true;
  }

  end(outcome: PlanEnded['outcome']): AnalyticsEvent {
    return {
      name: 'plan_ended',
      properties: {
        outcome,
        result: this.result,
        problem: this.result === 'blocked' ? this.problem : 'none',
        options: countBucket(this.options),
        changed_option: this.changed ? 'yes' : 'no',
        live: this.live ? 'yes' : 'no',
        metro: this.metro ? 'yes' : 'no',
      },
    };
  }
}

/** One trip's summary (armed or active), fed each trip state; `end` gives the event once. */
export class TripRun {
  private furthest = 0;
  private boarded = false;
  private replans = 0;
  private itinerary: TripState['itinerary'];
  private rides: number;
  private rail: boolean;
  private last: TripStage;
  private readonly armed: boolean;

  constructor(
    first: TripState,
    private readonly startedAt: number,
  ) {
    this.itinerary = first.itinerary;
    this.rides = first.itinerary.legs.filter(l => l.kind !== 'walk').length;
    this.rail = first.itinerary.legs.some(l => l.kind === 'rail');
    this.last = first.stage;
    this.armed = first.stage === 'armed';
    this.see(first);
  }

  see(s: TripState): void {
    const at = STAGE_ORDER.indexOf(STAGE[s.stage]);
    if (at > this.furthest) this.furthest = at;
    if (s.stage === 'ride' || s.stage === 'getOff') this.boarded = true;
    if (s.itinerary !== this.itinerary) {
      this.replans++;
      this.itinerary = s.itinerary;
      if (s.itinerary.legs.some(l => l.kind === 'rail')) this.rail = true;
    }
    this.last = s.stage;
  }

  end(now: number): AnalyticsEvent {
    return {
      name: 'trip_ended',
      properties: {
        outcome: this.last === 'arrived' ? 'arrived' : 'ended',
        start: this.armed ? 'armed' : 'now',
        furthest: STAGE_ORDER[this.furthest]!,
        boarded: this.boarded ? 'yes' : 'no',
        replans: fewBucket(this.replans),
        rides: fewBucket(this.rides),
        rail: this.rail ? 'yes' : 'no',
        duration: tripDuration(now - this.startedAt),
      },
    };
  }
}

export interface PlanParts {
  controller: { view: ReadStore<PlanView> };
  trip: { view: ReadStore<unknown>; readonly trip: TripState | null };
  /** Whether the plan screen follows the trip; one can also run while the rider plans another. */
  screen?: { readonly showsTrip: boolean; readonly tripId?: number };
  picker: { onSearchEnded: ((p: Props<'search_ended'>) => void) | null };
}

/**
 * Wire the planner's events to `analytics` (the release build's; absent: nothing is sent). A visit runs while the plan screen (`screen`,
 * the app router's state) is mounted, until it is left or its trip starts.
 */
export function wirePlanTelemetry(
  d: PlanParts,
  analytics: { track(event: AnalyticsEvent): void } | null | undefined,
  screen: ReadStore<{ mounted: string }>,
  now = () => Date.now(),
): void {
  if (!analytics) return;
  const send = (e: AnalyticsEvent) => {
    try {
      analytics.track(e);
    } catch {
      // telemetry only
    }
  };
  let visit: PlanVisit | null = null;
  let run: TripRun | null = null;
  /** The last trip started when the visit began: back to that one is no new start. */
  let tripBefore: number | undefined;
  // A trip that ends leaves the plan screen behind it (End trip goes Back): no new visit until the screen has been left and opened again.
  let afterTrip = false;
  const showsTrip = () => (d.screen ? d.screen.showsTrip : !!d.trip.trip);
  const sync = () => {
    if (screen.get().mounted !== 'plan') afterTrip = false;
    const onPlan = screen.get().mounted === 'plan' && !showsTrip() && !afterTrip;
    if (onPlan && !visit) {
      visit = new PlanVisit();
      tripBefore = d.screen?.tripId;
      visit.see(d.controller.view.get());
    } else if (!onPlan && visit) {
      send(visit.end(showsTrip() && (tripBefore === undefined || d.screen?.tripId !== tripBefore) ? 'started' : 'left'));
      visit = null;
    }
  };
  screen.subscribe(sync);
  d.controller.view.subscribe(v => visit?.see(v));
  d.trip.view.subscribe(() => {
    const s = d.trip.trip;
    if (s && !run) run = new TripRun(s, now());
    else if (s) run?.see(s);
    else if (run) {
      send(run.end(now()));
      run = null;
      // Not one that ended while the rider planned another.
      afterTrip = !visit;
    }
    sync();
  });
  d.picker.onSearchEnded = p => send({ name: 'search_ended', properties: p });
  sync();
}
