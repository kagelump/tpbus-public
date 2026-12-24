// services/reminder-session: the page's mirror of the native get-off reminder (refactor step 5.1, from ui/ride-reminder.ts's
// RideReminderUi). The native runtime owns the session; this holds what the page last read of it, with the guards that keep a late
// answer from overwriting a newer one, and sends the explicit operations (start, stop, a destination change, Undo after End). It also
// names the bus the rider is on for the journey bar's plate, kept across a reload or relaunch.
//
// Bodies moved unchanged but for the seams: the clock and the plate's storage are ports, and what the page does on a change (paint, the
// route overlay) or on a notification tap comes in through `Deps`. The DOM (the bar, the route list's bells and problems, and the page's
// visibility events, which call `reconcile` and `pageHidden`) is features/journey/reminder-ui.ts since step 5.3; services/journey.ts
// builds this and runs the operations the journey's reducer asks for.

import type { Batch, SourceId } from '../core/prediction/types';
import { alertPlan, reminderActive, type AlertPlan } from '../core/journey';
import { journeyPlate, JourneyVehicleMatcher, restoredPlate, type SavedJourneyPlate } from '../core/journey-vehicle';
import {
  getRideCapabilities,
  rideDisplayedOccurrence,
  type RideOperationResult,
  type RideReason,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideSessionConfig,
  type RideStatus,
} from '../core/ride-reminder';
import type { RouteDetail } from '../core/route-detail';
import type { Direction } from '../core/types';
import type { Clock, SyncKv } from '../ports';

/** How long End can be undone. */
export const UNDO_MS = 6000;
/** The plate kept across a reload or relaunch of the app (core/journey-vehicle `restoredPlate`). */
/** Set once an alert has started on this phone (`worked`). */
export const WORKED_KEY = 'tpbus.reminder.worked';
export const PLATE_KEY = 'tpbus.journeyPlate.v1';
/** How often the held time is written while the plate shows. */
const PLATE_HELD_WRITE_MS = 15_000;

export interface ReminderSessionDeps {
  bridge: RideReminderBridge;
  clock: Clock;
  /** Where the plate is kept (localStorage live). */
  kv: SyncKv;
  /** A simulated bridge: no plate. */
  simulated?: boolean;
  /** A status was taken (or the session went): repaint and update what follows the destination. */
  changed(): void;
  /** A notification tap for the current session: show the route at the get-off stop (`occurrence` is the displayed occurrence). */
  open(routeId: string, direction: Direction, occurrence: number): void;
  /** Every status taken (measurement/reminder-telemetry `observe`). */
  observe?(status: RideStatus | null): void;
  /** A start (or Undo's restart) that native refused. */
  startFailed?(reason: RideReason): void;
}

export class ReminderSession {
  private _ready = false;
  private _stopSequence = false;
  private _roadGaps = false;
  private _proximity = false;
  private _capabilities: Awaited<ReturnType<typeof getRideCapabilities>>;
  private _status: RideStatus | null = null;
  private _snapshot: RideRouteSnapshot | undefined;
  private _busy = false;
  private generation = 0;
  private pendingOpen?: string;
  private reconciliations = Promise.resolve();
  /** After End: what Undo restarts, until when. */
  private _undo?: { route: RideRouteSnapshot; destination: number; until: number };
  /** Which bus the rider is on (core/journey-vehicle), for the bar's plate. One per session: a destination change is the same bus. */
  private vehicleMatch?: { sessionId: string; matcher: JourneyVehicleMatcher };
  /** When the named plate's held time was last written (`holdPlate`). */
  private plateWrittenAt = 0;

  constructor(private readonly d: ReminderSessionDeps) {}

  /** The bridge answered its capabilities (`connect`). */
  get ready() {
    return this._ready;
  }
  get caps() {
    return { stopSequence: this._stopSequence, roadGaps: this._roadGaps, proximity: this._proximity };
  }
  /** How the current session's alert comes. */
  get alertPlan(): AlertPlan {
    return alertPlan(this._capabilities, this._snapshot);
  }
  /** The native session's last status, null without one. */
  get status() {
    return this._status;
  }
  /** Its route snapshot, once read. */
  get snapshot() {
    return this._snapshot;
  }
  /** An operation is in flight. */
  get busy() {
    return this._busy;
  }
  /** After End: what Undo restarts, until when (`expireUndo` closes the window). */
  get undo() {
    return this._undo;
  }
  /** Close the Undo window once `now` reaches its end. */
  expireUndo(now: number) {
    if (this._undo && this._undo.until <= now) this._undo = undefined;
  }
  /** The bus the rider is on, when named for the current session. */
  get vehicle() {
    return this.vehicleMatch?.sessionId === this._status?.sessionId ? (this.vehicleMatch?.matcher.vehicle ?? null) : null;
  }
  /** The plate to show for the current session's bus. */
  get plate() {
    const vehicle = this.vehicle;
    return vehicle ? journeyPlate(vehicle) : undefined;
  }

  /** Reads the capabilities and listens to the bridge; false when the bridge offers no reminder. Then `reconcile` reads the session. */
  async connect(): Promise<boolean> {
    const capabilities = await getRideCapabilities(this.d.bridge);
    if (!capabilities) return false;
    this._stopSequence = capabilities.stopSequence === true;
    this._roadGaps = capabilities.roadGaps === true;
    this._proximity = capabilities.proximity === true;
    this._capabilities = capabilities;
    this._ready = true;
    await this.d.bridge.addListener('statusChanged', status => {
      void this.receive(status);
    });
    await this.d.bridge.addListener('sessionOpened', () => {
      // The native event wakes the UI; the same one-shot slot serves both warm and cold launches.
      void this.reconcile();
    });
    return true;
  }

  /** The displayed occurrence of the active destination on this route view. */
  destination(detail: RouteDetail, direction: Direction): number | undefined {
    return this.matches(detail, direction) && this._status && this._snapshot
      ? rideDisplayedOccurrence(this._snapshot, this._status.destinationOccurrence)
      : undefined;
  }

  private matches(detail: RouteDetail, direction: Direction): boolean {
    const route = this._snapshot;
    const stops = detail.directions[direction].stops;
    const first = route?.journey?.firstOccurrence ?? 0;
    return (
      reminderActive(this._status) &&
      route?.routeId === detail.routeId &&
      route.direction === direction &&
      (route.prefixBounded || route.journey ? first + route.stops.length <= stops.length : route.stops.length === stops.length) &&
      route.stops.every((stop, k) => stop.stopId === stops[k + first]?.stopId)
    );
  }

  /** Read the native session again (at start, on a `sessionOpened` event, and when the page shows), and answer a pending tap. */
  reconcile() {
    this.reconciliations = this.reconciliations.then(async () => {
      try {
        const opened = await this.d.bridge.getOpenedSession();
        if (opened?.sessionId) this.pendingOpen = opened.sessionId;
        do {
          const generation = ++this.generation;
          const status = await this.d.bridge.getStatus();
          if (generation === this.generation) await this.receive(status, generation);
          if (generation === this.generation) {
            // Only a current native read can resolve a tap. A delayed event may refer to a replaced session.
            const requested = this.pendingOpen;
            this.pendingOpen = undefined;
            if (requested && requested === status?.sessionId && requested === this._status?.sessionId) this.openJourney();
            break;
          }
        } while (this.pendingOpen);
      } catch {
        // Keep an unread tap for the next reconciliation. A transport error cannot cancel a native ride.
      }
    });
    return this.reconciliations;
  }

  private async receive(status: RideStatus | null, generation = ++this.generation) {
    const previous = this._status;
    let snapshot = previous?.sessionId === status?.sessionId ? this._snapshot : undefined;
    if (status?.sessionId && !snapshot) {
      try {
        const route = await this.d.bridge.getRouteSnapshot({ sessionId: status.sessionId });
        if (route?.version === 1) snapshot = route;
      } catch {
        /* Status remains useful before the snapshot is available. */
      }
    }
    if (generation !== this.generation) return;
    if (
      previous &&
      status?.sessionId === previous.sessionId &&
      (status.destinationRevision < previous.destinationRevision || (!reminderActive(previous) && reminderActive(status)))
    )
      return;
    this._status = status?.sessionId ? status : null;
    this._snapshot = snapshot;
    this.d.observe?.(this._status);
    if (reminderActive(this._status)) this._undo = undefined;
    const ride = this._status;
    if (!ride || !reminderActive(ride) || ride.mode === 'proximity' || this.d.simulated) {
      // A ride that ended, or none: its plate is not kept. (No status at all yet is not an ending: a relaunch reads it first.)
      if (this.vehicleMatch || ride) this.writeSavedPlate(null);
      this.vehicleMatch = undefined;
    } else if (this.vehicleMatch?.sessionId !== ride.sessionId) {
      const matcher = new JourneyVehicleMatcher(ride.routeId, ride.direction);
      // The plate this ride had before the app reloaded or relaunched; another ride's is dropped.
      const saved = restoredPlate(this.readSavedPlate(), ride.sessionId, this.d.clock.now());
      if (saved) matcher.restore(saved.vehicle, saved.shown);
      else this.writeSavedPlate(null);
      this.vehicleMatch = { sessionId: ride.sessionId, matcher };
      this.plateWrittenAt = 0;
    }
    this.d.changed();
  }

  /** The route at the get-off stop. */
  openJourney() {
    const status = this._status,
      snapshot = this._snapshot;
    if (!status || !snapshot) return;
    this.d.open(status.routeId, status.direction, rideDisplayedOccurrence(snapshot, status.destinationOccurrence));
  }

  /** Start (or replace) the native session; returns the result so a refusal can be shown where it was asked. */
  async start(config: RideSessionConfig): Promise<RideOperationResult | undefined> {
    const result = await this.operate(() => this.d.bridge.start(config));
    if (result && 'reason' in result) this.d.startFailed?.(result.reason);
    if (result && 'status' in result) this.save(WORKED_KEY, '1');
    // Turned off since: the next trip asks the rider first again, or the phone could ask by itself.
    else if (result?.reason === 'permission-notification') this.save(WORKED_KEY, null);
    return result;
  }

  /**
   * An alert has been set on this phone and none refused for notifications since: setting one again asks the rider nothing, as far as the
   * page can know (the phone does not tell it when notifications are turned off, so the first start after that may still ask).
   */
  get worked(): boolean {
    try {
      return this.d.kv.getItem(WORKED_KEY) !== null || reminderActive(this._status);
    } catch {
      return false;
    }
  }

  private save(key: string, value: string | null): void {
    try {
      if (value === null) this.d.kv.removeItem(key);
      else this.d.kv.setItem(key, value);
    } catch {
      /* storage unavailable: the rider is asked again next time */
    }
  }

  /** Move the active session's destination to snapshot index `index`. */
  updateDestination(index: number): Promise<RideOperationResult | undefined> {
    return this.operate(() =>
      this.d.bridge.updateDestination({
        sessionId: this._status!.sessionId,
        destinationRevision: this._status!.destinationRevision,
        occurrence: index,
      }),
    );
  }

  /** End the active session; true when it ended and Undo can restart it for UNDO_MS. */
  async end(): Promise<boolean> {
    const status = this._status,
      route = this._snapshot;
    if (!status || !reminderActive(status) || this._busy) return false;
    const result = await this.operate(() => this.d.bridge.stop({ sessionId: status.sessionId }));
    if (result && 'status' in result && route) {
      this._undo = { route, destination: status.destinationOccurrence, until: this.d.clock.now() + UNDO_MS };
      return true;
    }
    return false;
  }

  /** Restart the ride End stopped, with the config `make` builds from it; false when there is nothing to undo. */
  async undoEnd(make: (undo: { route: RideRouteSnapshot; destination: number }) => RideSessionConfig): Promise<boolean> {
    const undo = this._undo;
    if (!undo || this._busy) return false;
    this._undo = undefined;
    await this.start(make(undo));
    return true;
  }

  /** Run one native operation and take its status. */
  private async operate(run: () => Promise<RideOperationResult>): Promise<RideOperationResult | undefined> {
    this._busy = true;
    let result: RideOperationResult;
    try {
      result = await run();
    } catch {
      result = { reason: 'start-failed' };
    } finally {
      this._busy = false;
    }
    if ('status' in result) await this.receive(result.status);
    return result;
  }

  /** One of the rider's location fixes, for finding which bus they are on. */
  riderSample(fix: { lat: number; lon: number; at: number; accuracy?: number | null }) {
    this.vehicleMatch?.matcher.rider(fix);
  }

  /** The city whose live bus feed the plate needs polled now: while the rider rides and no bus is named yet; otherwise null. */
  vehicleFeed(now = this.d.clock.now()): SourceId | null {
    const match = this.vehicleMatch;
    if (!match || !match.matcher.wantsReports(now)) return null;
    const source = match.matcher.routeId.split(':', 1)[0];
    return source === 'tpe' || source === 'ntpc' ? source : null;
  }

  /** One poll of a city's live bus feed; true when the plate's matcher took it (the bar repaints). */
  vehicleReports(batch: Batch): boolean {
    const match = this.vehicleMatch;
    if (!match?.matcher.batch(batch)) return false;
    if (match.matcher.vehicle) this.holdPlate(this.d.clock.now(), true);
    else this.writeSavedPlate(null); // dropped: the rider got off, or it was the wrong bus
    return true;
  }

  /** The page went out of view or away: the last moment the app watched the bus. */
  pageHidden() {
    this.holdPlate(this.d.clock.now(), true);
  }

  /**
   * Keep the named plate for a reload or relaunch of the app, stamped with when the app last held it while running (core/journey-vehicle
   * `restoredPlate` decides from that gap whether it shows again at once). Written at most every PLATE_HELD_WRITE_MS unless `force`.
   */
  holdPlate(now: number, force = false) {
    const match = this.vehicleMatch,
      vehicle = match?.matcher.vehicle;
    if (!match || !vehicle || (!force && now - this.plateWrittenAt < PLATE_HELD_WRITE_MS)) return;
    this.plateWrittenAt = now;
    this.writeSavedPlate({ sessionId: match.sessionId, vehicle, heldAt: now });
  }

  private readSavedPlate(): unknown {
    try {
      const raw = this.d.kv.getItem(PLATE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  private writeSavedPlate(plate: SavedJourneyPlate | null) {
    try {
      if (plate) this.d.kv.setItem(PLATE_KEY, JSON.stringify(plate));
      else this.d.kv.removeItem(PLATE_KEY);
    } catch {
      /* storage unavailable: the plate is only lost on the next reload */
    }
  }
}
