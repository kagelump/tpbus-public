// features/trip/controller: the active trip's session, headless (Ryan's v2 design of 2026-12-11). It holds core/trip's state and
// feeds it: the rider's fixes, the live arrivals at the stop the rider is walking to or waiting at (every ARRIVALS_POLL_MS), and the bus
// feed while the rider may have boarded (core/trip/boarding). Before boarding it re-plans quietly on each arrivals refresh: the same stop
// updates its times. It never turns to another way: that is the rider's to pick. No DOM.
//
// An armed trip (a plan from somewhere else, or for later) shows its detail and the first ride's live times, guides nothing, and
// becomes active by itself once the rider is in position and the time has come (core/trip `armedReady`), or on "Start now". It is
// planned again as it activates (the plan's times have moved on): the first quiet re-plan keeps the same boarding and get-off stops.
import { store, type ReadStore } from '../../core/store';
import { distM } from '../../core/geo';
import type { Lang } from '../../core/i18n';
import { liveArrivals, liveWait, type LiveArrival } from '../../core/planner/live';
import type { TransitNetwork } from '../../core/planner/network';
import {
  ACCESS_MAX_M,
  plan,
  stationExits,
  stationOf,
  type Itinerary,
  type Leg,
  type PlanEnd,
  type PlannerWalks,
  type RideLeg,
} from '../../core/planner/router';
import type { Batch, SourceId } from '../../core/prediction/types';
import { BoardingDetector } from '../../core/trip/boarding';
import { busRows, noneServed, tripCandidates, type BusRow } from '../../core/trip/buses';
import {
  ARMED_EXPIRE_MS,
  nextBus,
  armedFrom,
  armedReady,
  armTrip,
  currentBus,
  startTrip,
  tripActivate,
  tripBoarded,
  tripExpired,
  tripFix,
  tripReplan,
  TRIP,
  type TripFix,
  type TripState,
} from '../../core/trip/trip';
import { WalkNow } from '../../core/trip/walk-now';
import type { PlanStep } from '../plan/model';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import type { PlanDestination } from '../plan/model';
import { SAME_BUS_MS, tripView, type TripAlertView, type TripView } from './model';

/** An armed start: where the plan starts, when it leaves (null: now). */
export interface ArmOptions {
  origin: { lat: number; lon: number } | null;
  departAt: number | null;
}
/** The step timeline of the itinerary the trip follows now (a quiet re-plan changes it), in a language. */
export type TripSteps = (itinerary: Itinerary, lang: Lang, fromYou: boolean) => PlanStep[];

export interface TripControllerDeps {
  index(): StaticIndex;
  network(): TransitNetwork;
  /** The walking map for the router, once the planner has it ready (undefined: straight-line walks). */
  walks?(): PlannerWalks | undefined;
  lang(): Lang;
  /** The trusted current time (epoch ms). */
  now(): number;
  arrivals(locationIds: string[]): Promise<ArrivalsResult>;
  /** The rider's latest fix. */
  fix(): TripFix | null;
  /** Every new rider fix; returns the unsubscribe. */
  onFix(fn: (f: TripFix) => void): () => void;
  /** Run `fn` after `ms`; returns the cancel. */
  after(ms: number, fn: () => void): () => void;
  /** The cities whose bus feed the trip wants changed. */
  feedsChanged?(): void;
  /** The trip ended by itself (arrived and closed). */
  ended?(): void;
  /** Where the planner has the rider (features/plan/here): `none` says location is off or not allowed (`denied`). */
  here?(): { kind: string; denied?: boolean };
}

/** How often the stop's arrivals are read while walking or waiting. */
export const ARRIVALS_POLL_MS = 20_000;
/** A quiet re-plan starts only from a fix this fresh. */
export const REPLAN_FIX_MAX_AGE_MS = 60_000;
/** How long "到了" stays before the trip closes itself. */
export const ARRIVED_CLOSE_MS = 60_000;

/** The last bus has gone once no bus has been left to come for this long. */
const NO_BUS_MS = 2 * 60_000;
/** Said after this many: one odd answer is not enough. */
const UNSERVED_POLLS = 3;
/** Polls this far apart: the phone slept. Its first fixes then have this long to say where it is, before a trip ends by itself. */
const ASLEEP_MS = 3 * 60_000;
const WAKE_MS = 60_000;

const locationOf = (h: { kind: string; denied?: boolean } | undefined) => (h?.kind !== 'none' ? 'on' : h.denied ? 'denied' : 'off');

export class TripController {
  private readonly s = store<TripView | null>(null);
  readonly view: ReadStore<TripView | null> = this.s;
  private state: TripState | null = null;
  private rows: BusRow[] = [];
  /** The arrival time last shown. */
  private shownArriveAt = 0;
  /** The last poll, and when polls came back after a gap (the phone slept). */
  private polledAt = 0;
  private wokeAt = 0;
  /** Answers in a row in which the feed said that no bus of this ride is coming, and when it last did: an old one is not counted again. */
  private unservedPolls = 0;
  private unservedAt = 0;
  /** Since when no bus is left to come at the stop (rows empty), by the feed or the timetable. */
  private noBusAt: number | null = null;
  private arrivals: LiveArrival[] = [];
  private detector: BoardingDetector | null = null;
  /** The stop and get-off stop the detector and rows are for. */
  private stopKey = '';
  private unsubFix: (() => void) | null = null;
  private cancelPoll: (() => void) | null = null;
  private cancelClose: (() => void) | null = null;
  private run = 0;
  /** The plan's step timeline (the trip detail), shown before boarding. */
  private steps: TripSteps | null = null;
  /** The itinerary Start handed over (a re-plan from the rider's fix replaces it, and its start is then "your location"). */
  private planned: Itinerary | null = null;
  private walkNow = new WalkNow();
  /** The get-off alert the trip sets for its rides (features/trip/alert), when wired. */
  alert?: { view(s: TripState, lang: Lang): TripAlertView | null; follow(s: TripState): TripState };

  constructor(private readonly d: TripControllerDeps) {}

  get lang(): Lang {
    return this.d.lang();
  }

  get active(): boolean {
    return this.state !== null;
  }

  /** The trip's state, for tests and the debug hook. */
  get trip(): TripState | null {
    return this.state;
  }

  /**
   * Start a trip on `itinerary`: active now, or armed (`arm`: a plan from somewhere else or for later). `steps`: the plan's timeline,
   * shown under "now" until the first ride.
   */
  start(destination: PlanDestination & PlanEnd, itinerary: Itinerary, opts: { arm?: ArmOptions; steps?: TripSteps } = {}): void {
    this.end();
    const run = ++this.run;
    const net = this.d.network();
    const exits = stationExits(net, destination);
    const dest = {
      name: destination.name,
      lat: destination.lat,
      lon: destination.lon,
      ...stationOf(net, destination),
      ...(exits.length ? { exits } : {}),
    };
    this.steps = opts.steps ?? null;
    this.planned = itinerary;
    this.walkNow = new WalkNow();
    this.wokeAt = 0;
    this.polledAt = this.d.now();
    this.state = opts.arm ? armTrip(dest, itinerary, opts.arm, this.d.fix(), this.d.now()) : startTrip(dest, itinerary, this.d.fix());
    this.unsubFix = this.d.onFix(f => this.onFix(f));
    if (this.state.stage === 'armed' && armedReady(this.state, this.d.now())) return this.activate();
    this.sync();
    void this.poll(run);
  }

  /** Armed: still waiting to be in position or for the time. */
  get armed(): boolean {
    return this.state?.stage === 'armed';
  }

  /** "Start now" on an armed trip (the rider's location is poor, or they are ready early): guidance from here. */
  startNow(): void {
    if (this.state?.stage === 'armed') this.activate();
  }

  /** Armed → active, and plan again from here with live times (poll's quiet re-plan keeps the same stops when it can). */
  private activate(): void {
    const s = this.state;
    if (!s) return;
    this.state = tripActivate(s, this.d.now());
    this.stopKey = ''; // the first stop's detector and rows again, now for boarding
    this.sync();
    void this.poll(this.run);
  }

  end(): void {
    this.run++;
    this.unsubFix?.();
    this.cancelPoll?.();
    this.cancelClose?.();
    this.unsubFix = this.cancelPoll = this.cancelClose = null;
    this.state = null;
    this.steps = null;
    this.detector = null;
    this.stopKey = '';
    this.rows = [];
    this.noBusAt = null;
    this.unservedPolls = 0;
    this.arrivals = [];
    this.s.set(null);
    this.d.feedsChanged?.();
  }

  /** The language changed. */
  relabel(): void {
    this.publish();
  }

  /** The cities whose live bus GPS the trip wants now. */
  feeds(): SourceId[] {
    const s = this.state;
    if (!s || !this.boarding(s)) return [];
    return this.detector?.wantsFeeds(this.d.now(), currentBus(s)?.routeId) ?? [];
  }

  /** The feed can name the bus: waiting or near the stop (the rider may board at any moment), or riding with no bus named yet. */
  private boarding(s: TripState): boolean {
    return (
      s.stage === 'wait' ||
      (s.stage === 'walk' && s.nearBoard) ||
      ((s.stage === 'ride' || s.stage === 'getOff') && s.onBus?.vehicle == null)
    );
  }

  /** One poll of a city's live bus positions. */
  vehicleReports(b: Batch): void {
    const s = this.state;
    if (!s || !this.detector || !this.boarding(s)) return;
    const m = this.detector.batch(b);
    if (!m) return;
    const c = m.candidate;
    this.set(
      tripBoarded(s, { routeId: c.routeId, direction: c.direction, boarding: c.boarding, alighting: c.alighting, vehicle: m.vehicle }),
    );
  }

  private onFix(f: TripFix): void {
    const s = this.state;
    if (!s) return;
    const before = this.feeds().join();
    this.detector?.rider(f);
    const next = tripFix(s, f, this.d.network());
    if (next.stage === 'armed') {
      this.state = next;
      if (armedReady(next, this.d.now())) return this.activate();
      return this.publish();
    }
    this.set(next);
    if (this.feeds().join() !== before) this.d.feedsChanged?.();
  }

  /** The alert's words or its place on the route changed. */
  alertChanged(): void {
    if (this.state) this.set(this.state);
  }

  private set(to: TripState): void {
    const prev = this.state;
    const next = this.alert?.follow(to) ?? to;
    this.state = next;
    if (prev?.stage !== next.stage && next.stage === 'arrived') {
      this.cancelClose = this.d.after(ARRIVED_CLOSE_MS, () => {
        this.end();
        this.d.ended?.();
      });
    }
    if (prev && prev.bus !== next.bus) {
      // A new leg: its stop's rows and detector, and its arrivals now.
      this.sync();
      void this.poll(this.run);
      return;
    }
    this.sync();
  }

  /** Keep the candidates, rows and boarding detector on the current stop. */
  private sync(): void {
    const s = this.state;
    if (!s) return;
    const leg = currentBus(s);
    const key = leg ? `${leg.from.locationId}>${leg.to.locationId}` : '';
    if (key !== this.stopKey) {
      this.stopKey = key;
      this.unservedPolls = 0;
      this.arrivals = [];
      // A train has no bus feed to name it and no arrivals: no candidates, no detector, no rows.
      const cands = leg?.kind === 'bus' ? tripCandidates(this.d.network(), leg.from.locationId, leg.to.locationId) : [];
      this.detector = cands.length ? new BoardingDetector(cands) : null;
      const recent = this.d.fix();
      if (recent && this.detector) this.detector.rider(recent);
      this.d.feedsChanged?.();
    }
    this.refreshRows();
    this.publish();
  }

  private refreshRows(): void {
    const s = this.state;
    const leg = s && currentBus(s);
    const waiting = s && (s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait');
    this.rows = leg && waiting && this.detector ? busRows(this.d.network(), this.detector.candidates, this.arrivals, this.d.now()) : [];
    this.noBusAt = leg?.kind === 'bus' && waiting && this.detector && !this.rows.length ? (this.noBusAt ?? this.d.now()) : null;
  }

  private publish(): void {
    const s = this.state;
    const lang = this.d.lang();
    // The plan's timeline until the first ride (not again while walking or waiting for a later one).
    const before = s && (s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait') && s.bus === nextBus(s.itinerary, 0);
    // A bus that just left takes its row with it, before the rider's speed says they are on it.
    const noBus = this.noBusAt !== null && this.d.now() - this.noBusAt >= NO_BUS_MS;
    // Walking: the walk from here, in "now" and in the timeline alike.
    const shown = s && this.walkNow.of(s, this.d.walks?.(), this.d.network(), this.d.now(), noBus);
    if (shown) this.shownArriveAt = shown.itinerary.arriveAt;
    // Its timeline starts at the rider, not at the plan's start: after a re-plan, or on a walk from where they are.
    const fromYou =
      !!s && (s.itinerary !== this.planned || (s.stage === 'walk' && shown!.itinerary.legs[0]!.from !== s.itinerary.legs[0]!.from));
    this.s.set(
      shown
        ? tripView(shown, this.rows, this.d.index(), lang, {
            now: this.d.now(),
            missed: this.walkNow.missed,
            notServed: (s!.stage === 'walk' || s!.stage === 'wait') && this.unservedPolls >= UNSERVED_POLLS,
            location: locationOf(this.d.here?.()),
            steps: before && this.steps ? this.steps(shown.itinerary, lang, fromYou) : [],
            alert: this.alert?.view(s!, lang) ?? null,
          })
        : null,
    );
  }

  /** Read the stop's arrivals, re-plan quietly, and come back in ARRIVALS_POLL_MS while walking or waiting. */
  private async poll(run: number, again = false): Promise<void> {
    this.cancelPoll?.();
    this.cancelPoll = null;
    const s = this.state;
    const leg = s && currentBus(s);
    // Armed: the time may have come with the rider already in position (no new fix to say so); the countdown moves on.
    if (s?.stage === 'armed') {
      if (armedReady(s, this.d.now())) return this.activate();
      // Long past its time and never started: over (it would only poll and promise guidance for a trip nobody took).
      if (this.d.now() > s.itinerary.arriveAt + ARMED_EXPIRE_MS) {
        this.end();
        return this.d.ended?.();
      }
      this.publish();
    }
    // A phone that slept has not said where it is yet: its first fixes may show the rider still on the way.
    const now = this.d.now();
    if (now - this.polledAt > ASLEEP_MS) this.wokeAt = now;
    this.polledAt = now;
    if (s && now - this.wokeAt >= WAKE_MS && tripExpired(s, this.shownArriveAt, now)) {
      this.end();
      return this.d.ended?.();
    }
    // A later departure reads no arrivals until its first ride is close (today's times are not its bus's).
    const early = s?.stage === 'armed' && s.armed?.departAt != null && this.d.now() < armedFrom(s);
    if (!s || !leg || leg.kind !== 'bus' || early || !(s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait')) {
      if (s && s.stage !== 'armed' && s.stage !== 'arrived') this.publish(); // standing still, the arrival moves on
      if (s && s.stage !== 'arrived') this.cancelPoll = this.d.after(ARRIVALS_POLL_MS, () => void this.poll(run));
      return;
    }
    const asked = this.stopKey;
    try {
      const res = await this.d.arrivals([leg.from.locationId]);
      // A new leg started meanwhile (it polls its own stop): this answer is for the old one.
      if (run !== this.run || this.stopKey !== asked) return;
      this.arrivals = liveArrivals(res);
      this.refreshRows(); // "a bus is pulling in" from these times, not the last poll's
      const key = this.stopKey;
      this.replan(res);
      // A quiet re-plan moved the trip to another stop: its times now, not in a poll's time.
      if (this.stopKey !== key && !again) return this.poll(run, true);
    } catch {
      // Keep the last rows; their times age out to frequency on their own.
    }
    if (run !== this.run) return;
    const at = this.noneServed();
    if (!at) this.unservedPolls = 0;
    else if (at > this.unservedAt) this.unservedPolls++;
    this.unservedAt = at;
    this.refreshRows();
    this.publish();
    this.cancelPoll = this.d.after(ARRIVALS_POLL_MS, () => void this.poll(run));
  }

  /**
   * Before boarding: the trip the rider picked, from here now, with fresh times. Never another way, however much sooner: they passed that
   * one over, or would not know. Only its first route at another stop, when that is clearly sooner or the trip's own is out of reach.
   */
  private replan(res: ArrivalsResult): void {
    const s = this.state;
    const here = this.d.fix();
    const leg = s && currentBus(s);
    if (!s || !here || !leg || !(s.stage === 'walk' || s.stage === 'wait')) return;
    const now = this.d.now();
    // Only from a fix good enough to say where the rider is (as tripFix takes them).
    if ((here.accuracy ?? 0) > TRIP.maxAccuracyM || now - here.at > REPLAN_FIX_MAX_AGE_MS) return;
    const isRide = (l: Leg): l is RideLeg => l.kind !== 'walk';
    const rides = s.itinerary.legs.slice(s.bus).filter(isRide);
    const wait = liveWait(liveArrivals(res), now);
    const again = (elsewhere: boolean) =>
      plan(this.d.network(), { from: here, to: s.destination, departAt: now }, { wait, walks: this.d.walks?.(), way: { rides, elsewhere } })
        .itineraries[0];
    const kept = again(false);
    const ride = kept?.legs.find(isRide);
    // The trip's own listed bus is still to come here, though too soon for a new plan to count on it, and the rider is at the stop or
    // about in time for it: not on to its next, hours later.
    const due =
      leg.wait === 'timetable' &&
      !!ride &&
      ride.departAt > leg.departAt + SAME_BUS_MS &&
      (s.stage === 'wait' || ride.readyAt <= leg.departAt + SAME_BUS_MS) &&
      this.rows.some(r => r.routeId === leg.routeId && r.time.kind === 'listed' && Math.abs(r.time.at - leg.departAt) <= SAME_BUS_MS);
    if (kept && !due) this.state = tripReplan(s, kept);
    // Not from a live time, or the word of the feed that none is coming, to a guess at a stop whose times nobody has read.
    else if (kept || this.noneServed()) return this.sync();
    if (ride?.wait !== 'live' && !this.rows.some(r => r.time.kind === 'arriving')) {
      const moved = again(true);
      const far = !kept && distM(here.lat, here.lon, leg.from.lat, leg.from.lon) > ACCESS_MAX_M;
      if (moved && (far || moved.arriveAt < (kept ?? s.itinerary).arriveAt - TRIP.replanGainMs)) this.state = tripReplan(s, moved);
    }
    this.sync();
  }

  /** When the feed said that no bus of the ride ahead is coming; 0 when it does not. */
  private noneServed(): number {
    return this.detector ? noneServed(this.d.network(), this.detector.candidates, this.arrivals, this.d.now()) : 0;
  }
}
