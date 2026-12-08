// A simulated get-off reminder runtime: the RideReminderBridge the native plugins expose, run in the page on the TypeScript reference
// matcher, with the native shells' decisions (RideReminderPolicy.kt / .swift, RideRuntime.terminal) ported as written. It exists so the
// alert path can be tested end to end without a device: a headless test drives it directly, the browser flow drives it under the real UI
// (`?fixture&ridesim` in dev builds), and the headless journey controller must pass the same scenario
// (tests/fixtures/ride-reminder-sequence.json). It is not a web reminder: nothing here runs in production builds.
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

/** States in which a session still tracks toward the alert (RideReminderPolicy.activeStates). */
const ACTIVE: ReadonlySet<RideState> = new Set(['acquiring', 'tracking', 'approaching', 'uncertain']);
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

  constructor(private readonly now: () => number = Date.now) {}

  getCapabilities = async () => ({ version: RIDE_REMINDER_VERSION, backgroundTracking: true });
  getStatus = async () => (this.session ? { ...this.session.status } : null);
  getRouteSnapshot = async ({ sessionId }: { sessionId: string }) =>
    this.session?.status.sessionId === sessionId ? this.session.config.route : null;
  getOpenedSession = async () => null;
  openSettings = async () => {};

  addListener(event: 'statusChanged', callback: (status: RideStatus) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'sessionOpened', callback: (opened: { sessionId: string }) => void): Promise<{ remove(): Promise<void> }>;
  async addListener(event: string, callback: Listener) {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set.add(callback));
    return { remove: async () => void set.delete(callback) };
  }

  async start(config: RideSessionConfig): Promise<RideOperationResult> {
    this.checkExpiry();
    const current = this.session;
    const active = current && ACTIVE.has(current.status.state) ? current.status.sessionId : undefined;
    // RideReminderPolicy.startConflicts: name the active session being replaced (or none), and never the session on hand again.
    if (active !== config.replaceSessionId || current?.status.sessionId === config.sessionId) return { reason: 'session-conflict' };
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
    this.publish();
    return { status: { ...this.session.status } };
  }

  async stop({ sessionId }: { sessionId: string }): Promise<RideOperationResult> {
    this.checkExpiry();
    const session = this.session;
    // RideReminderPolicy.stopConflicts: only the active session it names.
    if (!session || session.status.sessionId !== sessionId || !ACTIVE.has(session.status.state)) return { reason: 'session-conflict' };
    this.end(session, 'cancelled');
    return { status: { ...session.status } };
  }

  async updateDestination(request: { sessionId: string; destinationRevision: number; occurrence: number }): Promise<RideOperationResult> {
    this.checkExpiry();
    const session = this.session;
    // RideReminderPolicy.destinationChangeRejection
    if (
      !session ||
      !ACTIVE.has(session.status.state) ||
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

  /** Feeds one location sample to the active session, as the platform location client would. Returns the status after it. */
  fix(sample: SimulatedRideFix): RideStatus | null {
    this.checkExpiry();
    const session = this.session;
    if (!session || !ACTIVE.has(session.status.state)) return session ? { ...session.status } : null;
    const timestampMs = this.epochMs + sample.t * 1_000;
    this.scenarioNow = timestampMs;
    const [longitude, latitude, routeHeading] = pointAlong(session.config.route, sample.alongM, sample.offsetM ?? 0);
    const match = session.matcher.accept(
      {
        longitude,
        latitude,
        timestampMs,
        accuracyM: sample.accuracyM ?? 8,
        speedMps: sample.speedMps,
        headingDegrees: sample.speedMps === undefined ? undefined : (sample.headingDegrees ?? routeHeading),
      },
      timestampMs,
    );
    this.apply(session, match);
    return { ...session.status };
  }

  /** Ends an active session whose expiry has come (RideReminderPolicy.expired). */
  checkExpiry(): void {
    const session = this.session;
    if (session && ACTIVE.has(session.status.state) && session.status.expiresAtMs <= this.now()) this.end(session, 'expired');
  }

  private apply(session: Session, match: RideMatch): void {
    const { status } = session;
    // RideReminderPolicy.setAside: a stale fix changes nothing.
    if (match.state === 'uncertain' && match.reason === 'location-stale') return;
    if (match.state === 'missed') return this.end(session, 'missed', 'destination-passed');
    if ('alert' in match && match.alert) {
      // RideReminderPolicy.mayAlert: one alert per session.
      if (status.notificationSubmission !== 'none') return;
      status.alert = match.alert === 'next-stop' ? 'next' : 'qualified';
      return this.end(session, 'alerted', undefined, 'submitted');
    }
    clearProgress(status);
    status.state = match.state;
    status.reason = 'reason' in match ? match.reason : undefined;
    // RideReminderPolicy.outcome: high only for a reliable match; medium when the progress is known; otherwise low.
    status.confidence = 'confidence' in match ? match.confidence : 'low';
    status.lastFixAtMs = this.now();
    if ('remainingStops' in match) {
      status.lastPassedOccurrence = match.lastPassedOccurrence;
      status.nextOccurrence = match.nextOccurrence;
      status.remainingStops = match.remainingStops;
      status.remainingDistanceM = Math.round(match.remainingDistanceM);
    }
    this.publish();
  }

  /** RideRuntime.terminal: the end state, low confidence, no progress. */
  private end(session: Session, state: RideState, reason?: RideReason, submission?: RideStatus['notificationSubmission']): void {
    const { status } = session;
    status.state = state;
    status.reason = reason;
    status.confidence = 'low';
    if (submission) status.notificationSubmission = submission;
    clearProgress(status);
    if (session === this.session) this.publish();
  }

  private publish(): void {
    const status = { ...this.session!.status };
    this.published.push(status);
    for (const listener of this.listeners.get('statusChanged') ?? []) (listener as (status: RideStatus) => void)({ ...status });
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
