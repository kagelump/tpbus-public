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
import { sideText } from '../../core/side-text';
import { liveArrivals, liveWait, type LiveArrival } from '../../core/planner/live';
import { patternKey } from '../../core/intercity';
import { boardingsOf, laterDepartures } from '../../core/planner/later';
import type { WaitProvider } from '../../core/planner/timing';
import { walkSeconds, type TransitNetwork } from '../../core/planner/network';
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
import {
  busAt,
  busKey,
  busRows,
  lastSeen,
  noneServed,
  noteWords,
  ranOut,
  rowsAsPlanned,
  tripCandidates,
  type Asked,
  type BusRow,
  type FeedWord,
} from '../../core/trip/buses';
import { DepartureWatch, type Departure } from '../../core/trip/departure';
import type { LeaveNotifier } from './leave-notice';
import { heldRows, HOLD, holdFix, holdRows, type Hold } from '../../core/trip/hold';
import { PAST } from '../../core/trip/past';
import { minutesOf, paceOf, rideLeft, type RideLeft } from '../../core/trip/ride-left';
import {
  ARMED_EXPIRE_MS,
  nextBus,
  armedFrom,
  armedReady,
  armTrip,
  currentBus,
  maybePast,
  startTrip,
  street,
  tripAboard,
  tripActivate,
  tripBoarded,
  tripExpired,
  tripFix,
  tripReplan,
  tripStood,
  TRIP,
  type TripFix,
  type TripState,
} from '../../core/trip/trip';
import { WalkNow } from '../../core/trip/walk-now';
import type { PlanStep } from '../plan/model';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import type { Presence } from '../../ports';
import type { PlanDestination } from '../plan/model';
import { endName, routeName, SAME_BUS_MS, tripView, type TripAlertView, type TripView } from './model';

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
  /** The arrivals at these stops, `key` (core/intercity patternKey) the pattern of the bus waited for. */
  arrivals(locationIds: string[], key: string): Promise<ArrivalsResult>;
  /** After `arrivals`: whether that pattern's rows in it are not newly read, its live site still to answer or failing. */
  unread?(key: string): 'waiting' | 'failed' | null;
  /** The rider's latest fix. */
  fix(): TripFix | null;
  /** The phone's position is being followed: the latest fix is where it is now, though a phone that lies still sends no new one. */
  following?(): boolean;
  /** Every new rider fix; returns the unsubscribe. */
  onFix(fn: (f: TripFix) => void): () => void;
  /** Run `fn` after `ms`; returns the cancel. */
  after(ms: number, fn: () => void): () => void;
  /** Whether the app is on screen: hidden (a locked phone), nothing is asked for; back, it is asked at once. Absent: always on screen. */
  presence?: Pick<Presence, 'hidden' | 'subscribe'>;
  /** The cities whose bus feed the trip wants changed. */
  feedsChanged?(): void;
  /** The rider has been carried past their stop, for sure, with the app on screen. */
  carriedPast?(): void;
  /** The trip ended by itself (arrived and closed). */
  ended?(): void;
  /** Where the planner has the rider (features/plan/here): `none` says location is off or not allowed (`denied`). */
  here?(): { kind: string; denied?: boolean };
}

/** How often the stop's arrivals are read while walking or waiting. */
export const ARRIVALS_POLL_MS = 20_000;
/** And while a live site has not answered yet. */
const UNREAD_POLL_MS = 3000;
/** A quiet re-plan starts only from a fix this fresh. */
export const REPLAN_FIX_MAX_AGE_MS = 60_000;
/** How long "到了" stays before the trip closes itself. */
export const ARRIVED_CLOSE_MS = 60_000;

/** The last bus has gone once no bus has been left to come for this long. */
const NO_BUS_MS = 2 * 60_000;
/** The share of a straight walk's usual time that a rider in a hurry takes. */
const HURRY = 0.7;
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
  /** The feed's last word on each route (`busKey`). */
  private readonly words = new Map<string, FeedWord>();
  /** When the trip came to this stop. */
  private stopSince = 0;
  /** The rows ran out while the last bus was overdue: it stays "late or gone" until the trip says more. */
  private endedLate = false;
  /** When the last bus was due, while it is overdue. */
  private wasDue: number | null = null;
  private arrivals: LiveArrival[] = [];
  /** How `arrivals` stand: an answer on its way (the trip, its stop or the app just came up), the last try failed, or read. */
  private asked: Asked = 'waiting';
  /** The bus pulling in, its times held until a position says whether the rider is on it (core/trip/hold), and when one last left without them. */
  private hold: Hold | null = null;
  private leftAt = -Infinity;
  /** When a bus of each route was last seen pulling in at the stop. */
  private readonly came = new Map<string, number>();
  /** On board: the bus is surely the one waited for, though nobody has named it. */
  private awaited = false;
  private detector: BoardingDetector | null = null;
  /** The stop and get-off stop the detector and rows are for. */
  private stopKey = '';
  private unsubFix: (() => void) | null = null;
  private unsubPresence: (() => void) | null = null;
  private cancelPoll: (() => void) | null = null;
  private cancelClose: (() => void) | null = null;
  private run = 0;
  /** The latest poll: an older one still waiting for its answer (the phone slept) neither writes nor comes back. */
  private turn = 0;
  /** The plan's step timeline (the trip detail), shown before boarding. */
  private steps: TripSteps | null = null;
  /** The itinerary Start handed over (a re-plan from the rider's fix replaces it, and its start is then "your location"). */
  private planned: Itinerary | null = null;
  private walkNow = new WalkNow();
  /** The trip's own bus: when to set out for it, or that it may be missed or gone. */
  private readonly departure = new DepartureWatch();
  /** The get-off alert the trip sets for its rides (features/trip/alert), when wired. */
  alert?: {
    view(s: TripState, lang: Lang): TripAlertView | null;
    follow(s: TripState, was?: TripState | null): TripState;
    stops(s: TripState): number | null;
    left(s: TripState): number | null;
  };
  /** "Leave now" from the phone itself, where it can (features/trip/leave-notice), when wired. */
  leave?: LeaveNotifier;
  /** On board: the bus's pace for the plan's, as the alert last measured it. Kept while the alert has lost its place: no jump back. */
  private pace = 1;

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
  start(
    destination: PlanDestination & PlanEnd & { place?: boolean },
    itinerary: Itinerary,
    opts: { arm?: ArmOptions; steps?: TripSteps } = {},
  ): void {
    this.end();
    const run = ++this.run;
    const net = this.d.network();
    const exits = stationExits(net, destination);
    const dest = {
      name: destination.name,
      lat: destination.lat,
      lon: destination.lon,
      ...stationOf(net, destination),
      ...(destination.poles?.length ? { poles: destination.poles } : {}),
      ...(exits.length ? { exits } : {}),
      ...(destination.place ? { place: true } : {}),
    };
    this.steps = opts.steps ?? null;
    this.planned = itinerary;
    this.walkNow = new WalkNow();
    this.departure.clear();
    this.wokeAt = 0;
    this.polledAt = this.d.now();
    this.state = opts.arm ? armTrip(dest, itinerary, opts.arm, this.d.fix(), this.d.now()) : startTrip(dest, itinerary, this.d.fix());
    this.unsubFix = this.d.onFix(f => this.onFix(f));
    this.unsubPresence =
      this.d.presence?.subscribe(e => {
        if (e === 'hidden') {
          this.cancelPoll?.();
          this.cancelPoll = null;
        } else if (e === 'visible') this.wake();
      }) ?? null;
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

  /** On screen again: what is known, by the time it is now, and the times asked for at once. */
  private wake(): void {
    if (!this.state) return;
    this.wokeAt = this.d.now();
    this.asked = 'waiting';
    this.leave?.resumed();
    // Which of several buses the rider got on meanwhile, nobody saw.
    if (this.hold && this.detector?.candidates.length !== 1 && this.wokeAt - this.hold.at > HOLD.unseenMs) this.hold.alone = false;
    this.refreshRows();
    this.publish();
    void this.poll(this.run);
  }

  /** The rider is on the bus they waited for (the get-off alert follows it, or their own way says so): its times are kept. */
  aboard(): void {
    if (this.state) this.set(tripAboard(this.state));
  }

  end(): void {
    this.run++;
    this.unsubFix?.();
    this.unsubPresence?.();
    this.unsubPresence = null;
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
    this.hold = null;
    this.leave?.follow(null, false, true, this.d.lang());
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
    this.settle(f);
    if (this.feeds().join() !== before) this.d.feedsChanged?.();
  }

  /** A bus is held, and not only for want of a fix. */
  private get holding(): boolean {
    return !!this.hold && this.d.now() - this.hold.at < HOLD.ms;
  }

  /** What a fix says of the bus held at the stop. True once it is settled that the rider is not on it. */
  private settle(f: TripFix, again = true): boolean {
    const s = this.state;
    const leg = s && currentBus(s);
    if (!s || !leg || !this.hold || s.last?.at !== f.at) return false;
    const now = this.d.now();
    const is = holdFix(this.hold, leg, this.d.network(), f, now);
    // Whether the feed has gone on is only known once it is read again (the phone slept).
    if (typeof is === 'object') {
      this.hold = is;
      return false;
    }
    if (is === 'over' && this.asked === 'waiting') return false;
    if (is === 'aboard') {
      this.aboard();
      return false;
    }
    if (is === 'missed') this.leftAt = now;
    this.hold = null;
    if (again) void this.poll(this.run); // the next bus's times, for the trip too
    return true;
  }

  /** The alert's words or its place on the route changed. */
  alertChanged(): void {
    if (this.state) this.set(this.state);
  }

  private set(to: TripState): void {
    const prev = this.state;
    const next = this.alert?.follow(to, prev) ?? to;
    this.state = next;
    if (next.past?.sure && !prev?.past?.sure && !this.d.presence?.hidden()) this.d.carriedPast?.();
    // Before the feed names it, the bus is the one waited for only where no other that would do can have been boarded.
    if (prev && next.stage === 'ride' && prev.stage !== 'ride' && prev.stage !== 'getOff')
      this.state = { ...next, awaited: (this.awaited = this.detector?.candidates.length === 1 || !!this.hold?.alone) };
    // On the way again: the bus only waited at the stop.
    if (prev?.stage === 'arrived' && next.stage !== 'arrived') {
      this.cancelClose?.();
      this.cancelClose = null;
    }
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
      this.came.clear();
      this.words.clear();
      this.stopSince = this.d.now();
      this.wasDue = null;
      this.pace = 1;
      this.unservedPolls = 0;
      this.arrivals = [];
      this.asked = 'waiting';
      this.hold = null;
      this.leftAt = -Infinity;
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
    const now = this.d.now();
    // Set for later: today's buses are not its bus.
    const early = s?.stage === 'armed' && s.armed?.departAt != null && now < armedFrom(s);
    const waiting = s && !early && (s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait');
    // Walking, the coach that leaves long before the rider can be there is not theirs, however fast they go. From when they were last seen:
    // a phone in a pocket walks on.
    const last = leg && s?.stage === 'walk' ? s.last : null;
    const on = last && street(leg!.from);
    const walkMs = on ? walkSeconds(distM(last!.lat, last!.lon, on.lat, on.lon)) * HURRY * 1000 : 0;
    const reachAt = last ? Math.max(now, last.at + walkMs - SAME_BUS_MS) : now;
    const cands = this.detector?.candidates ?? [];
    noteWords(this.words, this.d.network(), cands, this.arrivals, now);
    const wasOverdue = this.rows.length > 0 && this.rows.every(r => r.overdue);
    this.rows =
      leg && waiting && cands.length
        ? busRows(this.d.network(), cands, this.arrivals, now, this.asked, this.came, reachAt, this.words)
        : [];
    if (leg && waiting && this.asked === 'waiting' && !this.arrivals.length) this.rows = rowsAsPlanned(this.rows, leg, now).slice();
    for (const r of this.rows) if (r.time.kind === 'arriving') this.came.set(busKey(r), now);
    // The bus has gone on only by a newer word of it, not by the last one running out.
    const stopId = leg?.kind === 'bus' && this.d.index().sequences[patternKey(leg.routeId, leg.direction)]?.[leg.boarding]?.stopId;
    const own = stopId && this.arrivals.find(a => a.routeId === leg.routeId && a.stopId === stopId);
    const word = own && this.asked === 'read' && ranOut(own, now) ? 'failed' : this.asked;
    this.hold = leg && waiting && s.stage !== 'armed' ? holdRows(this.hold, s, leg, this.rows, now, word) : null;
    if (leg && this.hold) this.rows = heldRows(this.hold, leg, this.rows, now).slice();
    const late = this.rows.find(r => r.overdue);
    if (late?.time.kind === 'listed') this.wasDue = late.time.at;
    if (leg?.kind === 'bus' && waiting && this.detector && !this.rows.length) {
      // Already said to be late or gone: nothing to wait for before the trip says more.
      if (this.noBusAt === null) this.endedLate = wasOverdue;
      this.noBusAt ??= wasOverdue && !this.lastSeen(now) ? now - NO_BUS_MS : now;
    } else this.noBusAt = null;
  }

  private publish(): void {
    const s = this.state;
    const lang = this.d.lang();
    const now = this.d.now();
    // The plan's timeline until the first ride (not again while walking or waiting for a later one).
    const before = s && (s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait') && s.bus === nextBus(s.itinerary, 0);
    // A bus that just left takes its row with it, before the rider's speed says they are on it.
    const gone = this.noBusAt !== null && now - this.noBusAt >= NO_BUS_MS;
    const noBus = gone && (this.lastSeen(now) ? 'seen' : 'unseen');
    const riding = s && (s.stage === 'ride' || s.stage === 'getOff') ? currentBus(s) : null;
    // The alert's minutes, by the pace it measures, are the trip's: the same as its notification says, and the arrival by them.
    const alertMs = (riding && this.alert?.left(s!)) ?? null;
    if (alertMs !== null) this.pace = paceOf(this.d.network(), riding!, s!, now, alertMs) ?? this.pace;
    const board = { endAt: alertMs !== null ? now + alertMs : null, pace: this.pace };
    // Walking: the walk from here, in "now" and in the timeline alike.
    const shown = s && this.walkNow.of(s, this.d.walks?.(), this.d.network(), now, noBus, board);
    if (shown) this.shownArriveAt = shown.itinerary.arriveAt;
    // Its timeline starts at the rider, not at the plan's start: after a re-plan, or on a walk from where they are.
    const fromYou =
      !!s && (s.itinerary !== this.planned || (s.stage === 'walk' && shown!.itinerary.legs[0]!.from !== s.itinerary.legs[0]!.from));
    // One that was seen at the stop has words of its own, and so has a feed that says none is coming.
    const seen = !!this.hold || now - this.leftAt < HOLD.ms || !!this.noneServed();
    if (seen) this.departure.clear();
    const departure = shown && !seen ? this.departure.of(shown, currentBus(shown), this.rows, now, !this.d.presence?.hidden()) : null;
    this.follow(shown, departure, lang);
    const ride = shown && (shown.stage === 'ride' || shown.stage === 'getOff') ? currentBus(shown) : null;
    const waitsFor = shown && (shown.stage === 'walk' || shown.stage === 'wait') ? currentBus(shown) : null;
    this.s.set(
      shown
        ? tripView(shown, this.rows, this.d.index(), lang, {
            now,
            later: (l, at, live) => {
              // Its own route's: the others have rows of their own.
              const rides = l.kind === 'bus' ? boardingsOf(this.d.network(), { ...l, alsoRoutes: [] }) : null;
              return rides ? laterDepartures(rides, at, live) : null;
            },
            side: waitsFor?.kind === 'bus' ? sideText(this.d.index(), waitsFor, lang) : null,
            left: ride && this.left(ride, shown, now, alertMs),
            awaited: this.awaited,
            busLeft: now - this.leftAt < HOLD.ms,
            checking: !!shown && this.unplaced(shown),
            departure,
            leaveNotice: this.leave ? this.leave.on : false,
            missed: this.walkNow.missed,
            wasDue: this.wasDue,
            late: this.noBusAt !== null && this.endedLate,
            notServed: !this.holding && (s!.stage === 'walk' || s!.stage === 'wait') && this.unservedPolls >= UNSERVED_POLLS,
            location: locationOf(this.d.here?.()),
            steps: before && this.steps ? this.steps(shown.itinerary, lang, fromYou) : [],
            alert: this.alert?.view(s!, lang) ?? null,
          })
        : null,
    );
  }

  /** The phone's "Leave now" follows what the trip says. */
  private follow(shown: TripState | null, departure: Departure | null, lang: Lang): void {
    const leg = shown?.stage === 'walk' ? currentBus(shown) : null;
    const walk = leg && shown!.itinerary.legs[shown!.bus - 1];
    const leaving =
      departure && walk
        ? {
            departure,
            route: routeName(this.d.index(), leg.routeId, lang),
            stop: endName(this.d.index(), leg.from, lang),
            walkMs: walk.arriveAt - walk.departAt,
          }
        : null;
    this.leave?.follow(leaving, !!leg, !this.d.presence?.hidden(), lang);
  }

  /**
   * What is left of the ride; the alert's own count and minutes while it is sure of them (just unlocked, it knows before the trip has a
   * position). The minutes stay "about": an estimate, as the notification says too.
   */
  private left(ride: RideLeg, s: TripState, now: number, alertMs: number | null): RideLeft | null {
    const left = rideLeft(this.d.network(), ride, s, now, this.pace);
    const stops = this.alert?.stops(s) ?? null;
    if (!left || stops === null) return left;
    return { ...left, stops, stopsAbout: false, minutesAbout: true, ...(alertMs !== null ? { minutes: minutesOf(alertMs) } : {}) };
  }

  /** Poll again after `ms`; not while hidden (`wake` does). */
  private later(run: number, ms = ARRIVALS_POLL_MS): void {
    this.cancelPoll?.();
    this.cancelPoll = this.d.presence?.hidden() ? null : this.d.after(ms, () => void this.poll(run));
  }

  /** Read the stop's arrivals, re-plan quietly, and come back in ARRIVALS_POLL_MS while walking or waiting. */
  private async poll(run: number, again = false): Promise<void> {
    this.cancelPoll?.();
    this.cancelPoll = null;
    if (this.d.presence?.hidden()) return;
    const turn = ++this.turn;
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
      // Lying still at the trip's last stop. Not from before the phone slept: the bus may have gone on since.
      const there = s?.last && s.last.at >= this.wokeAt && this.d.following?.() ? tripStood(s, now) : s;
      if (there && there !== s) this.set(there);
      else if (s && s.stage !== 'armed' && s.stage !== 'arrived') this.publish(); // standing still, the arrival moves on
      // "Checking where you are…" ends on time, with no position to end it.
      const doubt = s && maybePast(s, now) === 'checking' ? s.beyond!.since + PAST.waitMs - now + 1 : ARRIVALS_POLL_MS;
      if (s && s.stage !== 'arrived') this.later(run, Math.min(ARRIVALS_POLL_MS, doubt));
      return;
    }
    const asked = this.stopKey;
    let wait: number | undefined;
    try {
      const pattern = patternKey(leg.routeId, leg.direction);
      const res = await this.d.arrivals([leg.from.locationId], pattern);
      // A new leg started meanwhile (it polls its own stop): this answer is for the old one.
      if (run !== this.run || turn !== this.turn || this.stopKey !== asked) return;
      this.arrivals = liveArrivals(res);
      this.asked = this.d.unread?.(pattern) ?? 'read';
      if (this.asked === 'waiting') wait = UNREAD_POLL_MS;
      this.refreshRows(); // "a bus is pulling in" from these times, not the last poll's
      const key = this.stopKey;
      this.replan(res);
      // A quiet re-plan moved the trip to another stop: its times now, not in a poll's time.
      if (this.stopKey !== key && !again) return this.poll(run, true);
    } catch (e) {
      if (run !== this.run || turn !== this.turn) return;
      // Keep the last rows, with their age; their times go out to frequency on their own.
      this.asked = 'failed';
      // The feed waits after a failure (data/eta-gate): asked again as soon as that is over, when it is sooner.
      const ms = (e as { retryAfterMs?: unknown } | null)?.retryAfterMs;
      if (typeof ms === 'number') wait = Math.min(ARRIVALS_POLL_MS, Math.max(1000, ms));
    }
    if (run !== this.run || turn !== this.turn) return;
    const at = this.holding ? 0 : this.noneServed();
    if (!at) this.unservedPolls = 0;
    else if (at > this.unservedAt) this.unservedPolls++;
    this.unservedAt = at;
    this.refreshRows();
    this.publish();
    this.later(run, wait);
  }

  /** Before boarding, just unlocked where a bus may have taken the rider: the next positions tell. */
  private unplaced(s: TripState): boolean {
    return (s.stage === 'walk' || s.stage === 'wait') && s.unplaced != null && this.d.now() - this.wokeAt < WAKE_MS;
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
    // Just unlocked where the bus may have taken the rider: the next positions tell. From there, the plan would be another one.
    if (this.unplaced(s)) return;
    // Only from a fix good enough to say where the rider is (as tripFix takes them).
    if ((here.accuracy ?? 0) > TRIP.maxAccuracyM || now - here.at > REPLAN_FIX_MAX_AGE_MS) return;
    const isRide = (l: Leg): l is RideLeg => l.kind !== 'walk';
    // The bus that pulled in keeps its times until it is known whether the rider is on it.
    const pulling = this.rows.filter(r => r.time.kind === 'arriving');
    if (this.hold && !this.settle(here, false) && (this.hold?.passed || !pulling.length)) return this.sync();
    if (!(this.state?.stage === 'walk' || this.state?.stage === 'wait')) return;
    const rides = s.itinerary.legs.slice(s.bus).filter(isRide);
    const live = liveWait(liveArrivals(res), now);
    // One pulling in at the rider's stop is theirs, whatever the last few metres' walk would take.
    const wait: WaitProvider = (p, pos, readyAt, ctx) => {
      const w = live(p, pos, readyAt, ctx);
      const in_ = this.hold && pulling.some(r => r.routeId === p.routeId && r.direction === p.direction && r.boarding === pos);
      return in_ && w?.source !== 'live' ? { waitS: 0, source: 'live' } : w;
    };
    const again = (elsewhere: boolean) =>
      plan(this.d.network(), { from: here, to: s.destination, departAt: now }, { wait, walks: this.d.walks?.(), way: { rides, elsewhere } })
        .itineraries[0];
    const kept = again(false);
    const ride = kept?.legs.find(isRide);
    // The trip's own listed bus is still to come here, though too soon for a new plan to count on it, and the rider is at the stop or
    // about in time for it: not on to its next, hours later. The same once its live time is out, where the next is a listed one.
    const own = this.rows.find(r => r.routeId === leg.routeId && r.direction === leg.direction);
    const ownAt = own ? busAt(own.time, now) : null;
    const due =
      !!ride &&
      (leg.wait === 'timetable' || (leg.wait === 'live' && ride.wait === 'timetable')) &&
      ride.departAt > leg.departAt + SAME_BUS_MS &&
      (s.stage === 'wait' || ride.readyAt <= leg.departAt + SAME_BUS_MS) &&
      ownAt !== null &&
      Math.abs(ownAt - leg.departAt) <= SAME_BUS_MS;
    if (kept && !due) this.state = tripReplan(s, kept);
    // Not from a live time, or the word of the feed that none is coming, to a guess at a stop whose times nobody has read.
    else if (kept || this.noneServed() || this.rows.some(r => r.overdue)) return this.sync();
    if (ride?.wait !== 'live' && !this.rows.some(r => r.time.kind === 'arriving')) {
      const moved = again(true);
      const far = !kept && distM(here.lat, here.lon, leg.from.lat, leg.from.lon) > ACCESS_MAX_M;
      if (moved && (far || moved.arriveAt < (kept ?? s.itinerary).arriveAt - TRIP.replanGainMs)) this.state = tripReplan(s, moved);
    }
    this.sync();
  }

  private lastSeen(now: number): boolean {
    return !!this.detector && lastSeen(this.d.network(), this.detector.candidates, now, this.came, this.words, this.stopSince);
  }

  /** When the feed said that no bus of the ride ahead is coming; 0 when it does not. */
  private noneServed(): number {
    return this.detector ? noneServed(this.d.network(), this.detector.candidates, this.arrivals, this.d.now()) : 0;
  }
}
