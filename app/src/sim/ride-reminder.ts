// A simulated get-off reminder runtime: the RideReminderBridge the native plugins expose, run in the page on the TypeScript reference
// matcher, with the native shells' decisions (RideReminderPolicy.kt / .swift, RideRuntime.terminal) ported as written. It exists so the
// alert path can be tested end to end without a device: a headless test drives it directly, the browser flow drives it under the real UI
// (`?fixture&ridesim` in dev builds), and the headless journey controller must pass the same scenario
// (tests/fixtures/ride-reminder-sequence.json). It is not a web reminder: nothing here runs in production builds.
//
// Below the ported policy, a few test controls set up what a flow needs around it (a refused permission, a notification tap, an old fix,
// a session kept across a page reload as the native runtime keeps it across a relaunch); none of them is a native decision.
import { Frame } from '../core/geometry/frame';
import { RideReminderMatcher, type RideMatch } from '../core/ride-reminder-matcher';
import {
  RIDE_REMINDER_VERSION,
  type RideOperationResult,
  type RideReason,
  type RideReminderBridge,
  type RideRouteSnapshot,
  type RideSessionConfig,
  type RideState,
  type RideStatus,
} from '../core/ride-reminder';
import type { SyncKv } from '../ports';
import * as policy from './ride-reminder-policy';

/** States in which a session still tracks toward the alert (RideReminderPolicy.activeStates). */
const PROGRESS_KEYS = ['lastPassedOccurrence', 'nextOccurrence', 'remainingStops', 'remainingDistanceM', 'estimatedSeconds'] as const;

/** One simulated location sample, placed by distance along the session's route. */
export interface SimulatedRideFix {
  /** Seconds on the scenario clock (strictly increasing within a session). */
  t: number;
  /** Metres along the route from its first coordinate. */
  alongM: number;
  /** Metres to the left (negative) or right of the route. */
  offsetM?: number;
  accuracyM?: number;
  speedMps?: number;
  /** Degrees; when omitted with a speed, the route's own heading at that point. */
  headingDegrees?: number;
  /** How old the fix is when the runtime takes it (ms of the device clock): the status's `lastFixAtMs` is that much earlier. */
  ageMs?: number;
}

/** One location fix by its coordinates and its time (ms), as a recorded device track holds it. */
export interface SimulatedRideLocation {
  lon: number;
  lat: number;
  timestampMs: number;
  accuracyM?: number;
  speedMps?: number;
  headingDegrees?: number;
  /** As `SimulatedRideFix.ageMs`. */
  ageMs?: number;
}

/** Where a session is kept across a page reload (`store`). */
const STORE_KEY = 'tpbus.rideSim.v1';
interface Stored {
  session?: { config: RideSessionConfig; status: RideStatus };
  refusal?: RideReason;
  /** A notification tap that launches the app (`tap` with `atLaunch`). */
  opened?: { sessionId: string; race: boolean };
}

interface Session {
  config: RideSessionConfig;
  status: RideStatus;
  matcher: RideReminderMatcher;
}

type Listener = (value: never) => void;

export class SimulatedRideReminder implements RideReminderBridge {
  private session?: Session;
  private readonly listeners = new Map<string, Set<Listener>>();
  /** Every status published, oldest first (a test's view of what the native plugin would have sent). */
  readonly published: RideStatus[] = [];
  /** The scenario clock's origin (ms); fix `t` seconds map to `epochMs + t * 1000` for the matcher. */
  private readonly epochMs = 1_800_000_000_000;

  /** `store` keeps the session (and a refused permission) across a page reload, as the native runtime keeps it across a relaunch. */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly store?: SyncKv,
  ) {
    this.restore();
  }

  getCapabilities = async () => ({ version: RIDE_REMINDER_VERSION, backgroundTracking: true });
  getStatus = async () => {
    if (this.lateRead) {
      this.lateRead = false;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    this.reads.status++;
    return this.session ? { ...this.session.status } : null;
  };
  getRouteSnapshot = async ({ sessionId }: { sessionId: string }) => {
    if (this.bridgeMs) await new Promise(resolve => setTimeout(resolve, this.bridgeMs));
    return this.session?.status.sessionId === sessionId ? this.session.config.route : null;
  };
  getOpenedSession = async () => {
    await this.launchGate;
    const opened = this.opened;
    this.opened = undefined;
    if (opened) this.save();
    if (opened?.race) {
      // A status for a session that replaced this one arrives while the page reads the slot, and the status read answers late.
      this.lateRead = true;
      setTimeout(() => {
        const status = this.session?.status;
        if (status) this.emit('statusChanged', { ...status, sessionId: 'replaced-session', destinationName: 'Replaced stop' });
      }, 0);
    }
    return opened ? { sessionId: opened.sessionId } : null;
  };
  /** The rider opened Settings: a refused permission is given (`refuseStart`). */
  openSettings = async () => {
    this.refusal = undefined;
    this.save();
  };

  addListener(event: 'statusChanged', callback: (status: RideStatus) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'sessionOpened', callback: (opened: { sessionId: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'leaveOpened', callback: () => void): Promise<{ remove(): Promise<void> }>;
  async addListener(event: string, callback: Listener) {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set.add(callback));
    return { remove: async () => void set.delete(callback) };
  }

  async start(config: RideSessionConfig): Promise<RideOperationResult> {
    this.starts.push(config);
    this.checkExpiry();
    if (this.refusal) return { reason: this.refusal };
    if (policy.startConflicts(this.current(), config.replaceSessionId, config.sessionId)) return { reason: 'session-conflict' };
    let matcher: RideReminderMatcher;
    try {
      matcher = new RideReminderMatcher(config.route, config.destinationOccurrence, config.boardingOccurrence);
    } catch (error) {
      return { reason: (error as Error).message === 'invalid-destination' ? 'invalid-destination' : 'unsupported-snapshot' };
    }
    // As on Android and iOS, the replaced session is dropped without a status of its own: the new one supersedes it.
    const { route } = config;
    this.session = {
      config,
      matcher,
      status: {
        sessionId: config.sessionId,
        destinationRevision: 0,
        routeId: route.routeId,
        direction: route.direction,
        routeName: route.routeName,
        destinationOccurrence: config.destinationOccurrence,
        destinationName: route.stops[config.destinationOccurrence]!.name,
        expiresAtMs: config.expiresAtMs,
        state: 'acquiring',
        confidence: 'low',
        notificationSubmission: 'none',
      },
    };
    if (this.bridgeMs) setTimeout(() => this.publish(), 0);
    else this.publish();
    return { status: { ...this.session.status } };
  }

  async stop({ sessionId }: { sessionId: string }): Promise<RideOperationResult> {
    this.checkExpiry();
    const session = this.session;
    if (!session || policy.stopConflicts(this.current(), sessionId)) return { reason: 'session-conflict' };
    this.end(session, 'cancelled');
    return { status: { ...session.status } };
  }

  async updateDestination(request: { sessionId: string; destinationRevision: number; occurrence: number }): Promise<RideOperationResult> {
    this.checkExpiry();
    const session = this.session;
    // RideReminderPolicy.destinationChangeRejection
    if (
      !session ||
      !policy.active(session.status.state) ||
      session.status.sessionId !== request.sessionId ||
      session.status.destinationRevision !== request.destinationRevision
    )
      return { reason: 'session-conflict' };
    if (!(request.occurrence >= 1 && request.occurrence < session.config.route.stops.length)) return { reason: 'invalid-destination' };
    if (!session.matcher.updateDestination(request.occurrence, this.scenarioNow)) return { reason: 'destination-passed' };
    const { status } = session;
    clearProgress(status);
    Object.assign(status, {
      destinationOccurrence: request.occurrence,
      destinationName: session.config.route.stops[request.occurrence]!.name,
      destinationRevision: status.destinationRevision + 1,
      state: 'acquiring',
      confidence: 'low',
      reason: undefined,
    } satisfies Partial<RideStatus>);
    this.publish();
    return { status: { ...status } };
  }

  /** The scenario clock's latest reading (ms), so a destination change is judged against the last fix's time. */
  private scenarioNow = this.epochMs;
  /** When the last fix came, by `now`. */
  private fixedAt = 0;

  /** Feeds one location sample to the active session, as the platform location client would. Returns the status after it. */
  fix(sample: SimulatedRideFix): RideStatus | null {
    const route = this.session?.config.route;
    if (!route) return this.locate({ lon: 0, lat: 0, timestampMs: this.epochMs + sample.t * 1_000 });
    const [lon, lat, routeHeading] = pointAlong(route, sample.alongM, sample.offsetM ?? 0);
    return this.locate({
      lon,
      lat,
      timestampMs: this.epochMs + sample.t * 1_000,
      accuracyM: sample.accuracyM,
      speedMps: sample.speedMps,
      headingDegrees: sample.speedMps === undefined ? undefined : (sample.headingDegrees ?? routeHeading),
      ageMs: sample.ageMs,
    });
  }

  /**
   * Feeds one location fix by its coordinates and time (a recorded session's device track, sim/device-track.ts) to the active session.
   * Returns the status after it.
   */
  locate(sample: SimulatedRideLocation): RideStatus | null {
    this.checkExpiry();
    const session = this.session;
    if (!session || !policy.active(session.status.state)) return session ? { ...session.status } : null;
    const { timestampMs } = sample;
    this.scenarioNow = timestampMs;
    this.fixedAt = this.now();
    const match = session.matcher.accept(
      {
        longitude: sample.lon,
        latitude: sample.lat,
        timestampMs,
        accuracyM: sample.accuracyM ?? 8,
        speedMps: sample.speedMps,
        headingDegrees: sample.headingDegrees,
      },
      timestampMs,
    );
    this.apply(session, match, sample.ageMs ?? 0);
    return { ...session.status };
  }

  /** Ends an active session whose expiry has come (RideReminderPolicy.expired). */
  checkExpiry(): void {
    const session = this.session;
    if (session && policy.expired(session.status.state, session.status.expiresAtMs, this.now())) this.end(session, 'expired');
    else this.checkSilence();
  }

  /** The alert that goes out once no good fix has come for long (the native runtimes' `alertInSilence`, on a timer there). */
  private checkSilence(): void {
    const session = this.session;
    if (!session || !policy.active(session.status.state) || session.status.lastFixAtMs === undefined) return;
    const match = session.matcher.silent(this.scenarioNow + this.now() - this.fixedAt);
    if (match) this.apply(session, match);
  }

  private apply(session: Session, match: RideMatch, ageMs = 0): void {
    const { status } = session;
    // The native runtimes' decisions (sim/ride-reminder-policy, checked against the same fixture as RideReminderPolicy.swift and .kt).
    const packed = policy.packMatch(match);
    if (policy.setAside(packed)) return; // a stale fix changes nothing
    const o = policy.outcome(packed);
    if ('missed' in o) return this.end(session, 'missed', 'destination-passed');
    if ('alert' in o) {
      if (!policy.mayAlert(status.notificationSubmission)) return; // one alert per session
      status.alert = o.alert;
      return this.end(session, 'alerted', undefined, 'submitted');
    }
    const { state, reason, confidence, values } = o.progress;
    clearProgress(status);
    status.state = state;
    status.reason = reason ?? undefined;
    status.confidence = confidence;
    status.lastFixAtMs = this.now() - ageMs;
    if (values.remainingStops !== undefined) {
      status.lastPassedOccurrence = values.lastPassedOccurrence;
      status.nextOccurrence = values.nextOccurrence;
      status.remainingStops = values.remainingStops;
      status.remainingDistanceM = values.remainingDistanceM === undefined ? undefined : Math.round(values.remainingDistanceM);
    }
    this.publish();
  }

  /** The session on hand, as the policy's conflict checks read it. */
  /** The ended sessions the page asked to clear, in order. */
  readonly cleared: string[] = [];
  async clearEnded({ sessionId }: { sessionId: string }): Promise<void> {
    this.cleared.push(sessionId);
  }

  private current() {
    const s = this.session?.status;
    return s ? { id: s.sessionId, active: policy.active(s.state) } : null;
  }

  /** RideRuntime.terminal: the end state, low confidence, no progress. */
  private end(session: Session, state: RideState, reason?: RideReason, submission?: RideStatus['notificationSubmission']): void {
    const { status } = session;
    status.state = state;
    status.reason = reason;
    status.confidence = 'low';
    status.endedAtMs = this.now();
    if (submission) status.notificationSubmission = submission;
    clearProgress(status);
    if (session === this.session) this.publish();
  }

  private publish(): void {
    const status = { ...this.session!.status };
    this.published.push(status);
    this.save();
    this.emit('statusChanged', status);
  }

  private emit(event: 'statusChanged', status: RideStatus): void;
  private emit(event: 'sessionOpened', opened: { sessionId: string }): void;
  private emit(event: string, value: object): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (value: object) => void)({ ...value });
  }

  // ---- Test controls (not native decisions).

  /** Every start asked for, refused or not, oldest first. */
  readonly starts: RideSessionConfig[] = [];
  private refusal?: RideReason;
  private opened?: { sessionId: string; race: boolean };
  private lateRead = false;
  /** Held by a launch tap until `releaseLaunch`. */
  private launchGate?: Promise<void>;
  /** `nativeOrder`: how long the bridge takes; 0 answers at once, event first. */
  private bridgeMs = 0;
  private openLaunch?: () => void;
  /** Status reads answered (`getStatus`), so a flow can wait for a reconciliation. */
  readonly reads = { status: 0 };

  /**
   * A start in the native shells' order: the status event follows the answer, and the snapshot takes `ms` over the bridge, so the page
   * reads the event's status before it has taken the answer's.
   */
  nativeOrder(ms: number): void {
    this.bridgeMs = ms;
  }

  /** Start refuses with `reason` (a permission the rider has not given) until the rider opens Settings. */
  refuseStart(reason: RideReason): void {
    this.refusal = reason;
    this.save();
  }

  /**
   * A tap on a session's notification while the app runs: the opened-session slot holds it and `sessionOpened` fires. With `race`, a
   * status for another session arrives while the page reads the slot, and the status read that follows answers late.
   */
  tap(sessionId: string, { race = false, atLaunch = false }: { race?: boolean; atLaunch?: boolean } = {}): void {
    this.opened = { sessionId, race };
    if (atLaunch) this.save();
    else this.emit('sessionOpened', { sessionId });
  }

  /**
   * With `atLaunch`, the tap is kept for the next page load (a cold launch from the notification), and that page's first read of the
   * slot waits for `releaseLaunch`, so a flow can first put its test route back into the index.
   */
  releaseLaunch(): void {
    this.openLaunch?.();
  }

  private save(): void {
    if (!this.store) return;
    const stored: Stored = {
      ...(this.session ? { session: { config: this.session.config, status: this.session.status } } : {}),
      ...(this.refusal ? { refusal: this.refusal } : {}),
      ...(this.opened ? { opened: this.opened } : {}),
    };
    try {
      this.store.setItem(STORE_KEY, JSON.stringify(stored));
    } catch {
      /* storage unavailable: the session ends with the page */
    }
  }

  /** The kept session, with a fresh matcher (its fixes are not kept), and a refused permission. */
  private restore(): void {
    let stored: Stored | null;
    try {
      stored = JSON.parse(this.store?.getItem(STORE_KEY) ?? 'null') as Stored | null;
    } catch {
      return;
    }
    this.refusal = stored?.refusal;
    if (stored?.opened) {
      this.opened = stored.opened;
      this.launchGate = new Promise(resolve => (this.openLaunch = resolve));
    }
    const kept = stored?.session;
    if (!kept) return;
    try {
      const matcher = new RideReminderMatcher(kept.config.route, kept.status.destinationOccurrence, kept.config.boardingOccurrence);
      this.session = { config: kept.config, status: kept.status, matcher };
    } catch {
      /* a session the matcher no longer takes is not kept */
    }
  }
}

function clearProgress(status: RideStatus): void {
  for (const key of PROGRESS_KEYS) delete status[key];
}

/** The point `alongM` metres along the route (clamped to its ends), `offsetM` to the right, and the route's heading there in degrees. */
export function pointAlong(route: RideRouteSnapshot, alongM: number, offsetM = 0): [longitude: number, latitude: number, heading: number] {
  const [originLon, originLat] = route.coordinates[0]!;
  const frame = new Frame(originLat, originLon);
  const points = route.coordinates.map(([lon, lat]) => [frame.x(lon), frame.y(lat)] as const);
  let remaining = Math.max(0, alongM);
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!,
      [bx, by] = points[i]!;
    const length = Math.hypot(bx - ax, by - ay);
    if (remaining > length && i < points.length - 1) {
      remaining -= length;
      continue;
    }
    const f = length ? Math.min(1, remaining / length) : 0;
    const ux = length ? (bx - ax) / length : 0,
      uy = length ? (by - ay) / length : 0;
    const x = ax + (bx - ax) * f + uy * offsetM,
      y = ay + (by - ay) * f - ux * offsetM;
    const heading = ((((Math.atan2(ux, uy) * 180) / Math.PI) % 360) + 360) % 360;
    return [frame.lon(x), frame.lat(y), heading];
  }
  return [originLon, originLat, 0];
}
