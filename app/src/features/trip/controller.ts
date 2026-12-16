// features/trip/controller: the active trip's session, headless (Ryan's v2 design of 2026-12-11). It holds core/trip's state and
// feeds it: the rider's fixes, the live arrivals at the stop the rider is walking to or waiting at (every ARRIVALS_POLL_MS), and the bus
// feed while the rider may have boarded (core/trip/boarding). Before boarding it re-plans quietly on each arrivals refresh: the same stop
// updates its times, and another way takes over only when it arrives TRIP.replanGainMs sooner and no listed bus is pulling in. No DOM.
import { store, type ReadStore } from '../../core/store';
import type { Lang } from '../../core/i18n';
import { liveArrivals, liveWait, type LiveArrival } from '../../core/planner/live';
import type { TransitNetwork } from '../../core/planner/network';
import { plan, type Itinerary, type PlannerWalks, type RideLeg } from '../../core/planner/router';
import type { Batch, SourceId } from '../../core/prediction/types';
import { BoardingDetector } from '../../core/trip/boarding';
import { busRows, tripCandidates, type BusRow } from '../../core/trip/buses';
import { currentBus, startTrip, tripBoarded, tripFix, tripReplan, TRIP, type TripFix, type TripState } from '../../core/trip/trip';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import type { PlanDestination } from '../plan/model';
import { tripView, type TripView } from './model';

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
}

/** How often the stop's arrivals are read while walking or waiting. */
export const ARRIVALS_POLL_MS = 20_000;
/** A quiet re-plan starts only from a fix this fresh. */
export const REPLAN_FIX_MAX_AGE_MS = 60_000;
/** How long "到了" stays before the trip closes itself. */
export const ARRIVED_CLOSE_MS = 60_000;

export class TripController {
  private readonly s = store<TripView | null>(null);
  readonly view: ReadStore<TripView | null> = this.s;
  private state: TripState | null = null;
  private rows: BusRow[] = [];
  private arrivals: LiveArrival[] = [];
  private detector: BoardingDetector | null = null;
  /** The stop and get-off stop the detector and rows are for. */
  private stopKey = '';
  private unsubFix: (() => void) | null = null;
  private cancelPoll: (() => void) | null = null;
  private cancelClose: (() => void) | null = null;
  private run = 0;

  constructor(private readonly d: TripControllerDeps) {}

  get active(): boolean {
    return this.state !== null;
  }

  /** The trip's state, for tests and the debug hook. */
  get trip(): TripState | null {
    return this.state;
  }

  start(destination: PlanDestination, itinerary: Itinerary): void {
    this.end();
    const run = ++this.run;
    this.state = startTrip({ name: destination.name, lat: destination.lat, lon: destination.lon }, itinerary, this.d.fix());
    this.unsubFix = this.d.onFix(f => this.onFix(f));
    this.sync();
    void this.poll(run);
  }

  end(): void {
    this.run++;
    this.unsubFix?.();
    this.cancelPoll?.();
    this.cancelClose?.();
    this.unsubFix = this.cancelPoll = this.cancelClose = null;
    this.state = null;
    this.detector = null;
    this.stopKey = '';
    this.rows = [];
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
    this.set(tripFix(s, f, this.d.network()));
    if (this.feeds().join() !== before) this.d.feedsChanged?.();
  }

  private set(next: TripState): void {
    const prev = this.state;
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
    const waiting = s && (s.stage === 'walk' || s.stage === 'wait');
    this.rows = leg && waiting && this.detector ? busRows(this.d.network(), this.detector.candidates, this.arrivals, this.d.now()) : [];
  }

  private publish(): void {
    const s = this.state;
    this.s.set(s ? tripView(s, this.rows, this.d.index(), this.d.lang()) : null);
  }

  /** Read the stop's arrivals, re-plan quietly, and come back in ARRIVALS_POLL_MS while walking or waiting. */
  private async poll(run: number, again = false): Promise<void> {
    this.cancelPoll?.();
    this.cancelPoll = null;
    const s = this.state;
    const leg = s && currentBus(s);
    if (!s || !leg || leg.kind !== 'bus' || !(s.stage === 'walk' || s.stage === 'wait')) {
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
    this.refreshRows();
    this.publish();
    this.cancelPoll = this.d.after(ARRIVALS_POLL_MS, () => void this.poll(run));
  }

  /** Before boarding: the best way from here now. Same stop and get-off stop: fresher times. Another way: only when clearly sooner. */
  private replan(res: ArrivalsResult): void {
    const s = this.state;
    const here = this.d.fix();
    const leg = s && currentBus(s);
    if (!s || !here || !leg || !(s.stage === 'walk' || s.stage === 'wait')) return;
    const now = this.d.now();
    // Only from a fix good enough to say where the rider is (as tripFix takes them).
    if ((here.accuracy ?? 0) > TRIP.maxAccuracyM || now - here.at > REPLAN_FIX_MAX_AGE_MS) return;
    const p = plan(
      this.d.network(),
      { from: here, to: s.destination, departAt: now },
      {
        wait: liveWait(liveArrivals(res), now),
        walks: this.d.walks?.(),
      },
    );
    const first = (it: Itinerary) => it.legs.find((l): l is RideLeg => l.kind !== 'walk');
    const same = p.itineraries.filter(it => {
      const b = first(it);
      return b && b.from.locationId === leg.from.locationId && b.to.locationId === leg.to.locationId;
    });
    const soonest = (list: Itinerary[]) => list.reduce<Itinerary | null>((a, it) => (!a || it.arriveAt < a.arriveAt ? it : a), null);
    const best = soonest(p.itineraries.filter(it => first(it)));
    const keep = soonest(same);
    const pulling = this.rows.some(r => r.time.kind === 'arriving');
    // Another way only when clearly sooner than staying (the fresh estimate from this stop, else the trip's own) and no bus is pulling in.
    const stay = keep?.arriveAt ?? s.itinerary.arriveAt;
    if (best && best !== keep && best.arriveAt < stay - TRIP.replanGainMs && !pulling) this.state = tripReplan(s, best);
    else if (keep) this.state = tripReplan(s, keep);
    this.sync();
  }
}
