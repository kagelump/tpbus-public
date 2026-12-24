// The Active Journey, pure (refactor step 5.3; app/docs/architecture/active-journey.md, "Pure pieces"): one journey at a time, the
// candidate routes it watches and the one the rider commits to (D9), the get-off reminder's lifecycle as the page sees it, the bell's
// start flow (the preflight's progress and the problem shown under a stop), and the rider estimate. `reduceJourney` takes an event and
// returns the next state and the effects; services/journey.ts runs those over the ports and the native reminder.
//
// It never starts a journey from a followed bus (D1: the follow view is features/follow and shares no state with this), never knows which
// screen is mounted (a route view is named only by its route, direction and language), and never decides the get-off alert: the native
// runtime and its matcher do; this mirrors their status.
//
// In the app the only start is the bell, which names its route: one candidate, committed by the rider at once. Step 5.4's scenario adds
// a plan (`candidates`, from core/journey-candidates) and a commitment before the bell; a session started on one of the plan's routes
// carries it on, the others retired. The candidate service's ranking comes later (separate work).
import { ALERT_ON_MS, countless, gpsOn, reminderActive } from './journey';
import type { VehicleKey } from './prediction/types';
import { reminderOutcome, type ReminderPlan, type ReminderProblem } from './plan-reminder';
import {
  rideDestinationChangeAllowed,
  rideDisplayedOccurrence,
  rideSnapshotIndex,
  type RideReason,
  type RideRouteSnapshot,
  type RideStatus,
} from './ride-reminder';
import type { RouteDetail } from './route-detail';
import { estimateRider, reminderEvidence, type Boarding, type Evidence, type RiderEstimate } from './rider-estimate';
import type { EstimateFreshness } from './freshness';
import type { Direction } from './types';

/** No `watching`: following a bus is not a journey (D1). Named apart from core/journey's `JourneyPhase`, the bar's phases. */
export type JourneyStage = 'idle' | 'planned' | 'onboard' | 'approaching' | 'arrived' | 'ended';

/** Why a journey ended. */
export type JourneyEnd = 'user' | 'arrived' | 'reminderTerminal' | 'routeGone' | 'expired';

/** A candidate route to the destination: its route, direction, and the displayed occurrences of the boarding and get-off stops. */
export interface CandidateKey {
  routeId: string;
  direction: Direction;
  /** Null when no boarding stop is known (the bell, from a route opened without a stop). */
  boarding: number | null;
  alighting: number;
}

export interface CandidateWatch {
  key: CandidateKey;
  /** Relevance first, then catchability (0 is first). */
  rank: number;
  catchability: 'likely' | 'tight' | 'missed' | 'unknown';
  /** From the shared fleet and arrivals data; empty when unknown. */
  nextVehicles: VehicleKey[];
  retired?: 'missed' | 'routeGone' | 'outranked' | 'committed';
}

/** The committed candidate: the trip the rider is on (or said they are). Occurrences are displayed ones. */
export interface Trip {
  routeId: string;
  direction: Direction;
  boarding: number | null;
  destination: number | null;
  snapshot?: RideRouteSnapshot;
}

/** A route view the rider is looking at, as the start flow knows it: no DOM, no screen. */
export interface RouteKey {
  routeId: string;
  direction: Direction;
  lang: string;
}

/** The key of one stop's start on a route view: a plan made for another route, direction or language is not this one. */
export const stopKey = (view: RouteKey, occurrence: number) => `${view.routeId}:${view.direction}:${occurrence}:${view.lang}`;

/** What the bell's preflight found for one stop, with what the session's config is built from. */
export interface StopPlan extends Pick<ReminderPlan, 'result' | 'verdict'> {
  key: string;
  occurrence: number;
  detail: RouteDetail;
  direction: Direction;
  /** The stop the route was opened from, for the boarding clue. */
  context?: number | null;
}

/** Something the rider must see or decide under a stop before the alert can start (core/plan-reminder `reminderOutcome`). */
export interface JourneyProblem extends ReminderProblem {
  key: string;
  occurrence: number;
  plan?: StopPlan;
  /** Retry is checking the stop data again. */
  checking?: boolean;
}

/** The native session as last read: its status, its route snapshot once read, and the plate of the bus the rider is on. */
export interface JourneyReminder {
  sessionId: string;
  revision: number;
  status: RideStatus;
  snapshot?: RideRouteSnapshot;
  plate?: string;
  /** When the session ended, as well as this run knows (`endedAt`). */
  endedAt?: number;
}

export interface JourneyState {
  stage: JourneyStage;
  /** D9: every top viable route to the destination, ranked. Retired ones stay, so a missed bus can fall back to the next. */
  candidates: CandidateWatch[];
  trip: Trip | null;
  boarding: Boarding;
  reminder: JourneyReminder | null;
  /** Inferred, with provenance (the `display` purpose); never written back into location state. */
  position: RiderEstimate;
  ended?: JourneyEnd;
  /** Evidence beyond the reminder's own status, by id (none is fed yet). */
  evidence: Evidence[];
  /** The session whose final state the rider closed: the bar stays hidden for it. */
  dismissed?: string;
  /** After the alert, the rider was clearly past or away from the get-off stop (core/ride-left): the bar says so once, until this time. */
  leftUntil?: number;
  /** The session a trip set (features/trip/alert): the trip's screen and pill show it, the journey bar does not. */
  owned?: string;
  /** The route view the rider is looking at, if any. */
  view: RouteKey | null;
  /** The stop whose bell is starting (the preflight, then the native start). */
  starting?: string;
  problem: JourneyProblem | null;
  /** A native operation (start, a destination change, End, Undo) is in flight. */
  busy: boolean;
}

export type JourneyEvent =
  /** The route view the rider is looking at, or none. A problem for another route, direction or language goes. */
  | { type: 'view'; view: RouteKey | null }
  /** The language changed: a problem's words are stale, and the view's stops are keyed in the new one. */
  | { type: 'language'; lang: string }
  /** A bell tap on displayed `occurrence` of the current view; `related` is the active session's get-off stop on it, if any. */
  | { type: 'bell'; occurrence: number; related?: number; retry?: boolean }
  /** The preflight answered (`plan`) or threw. */
  | { type: 'planned'; key: string; occurrence: number; plan: StopPlan }
  | { type: 'planFailed'; key: string; occurrence: number }
  /** A trip sets the alert for its ride, whatever route view is open; a refusal is its promise's answer (`{ reason }`, else `{ sessionId }`), no stop's problem. */
  | { type: 'tripStart'; plan: StopPlan; route: RideRouteSnapshot }
  | { type: 'own'; sessionId?: string }
  /** The rider confirmed the draft under the stop. */
  | { type: 'confirm' }
  /** The rider picked a service in the problem's selection. */
  | { type: 'chooseService'; pathId: string }
  /** The native start answered; `reason` when it refused. */
  | { type: 'started'; key: string; occurrence: number; plan: StopPlan; reason?: RideReason }
  /** End (the bar's, or the filled bell's), and Undo after it. */
  | { type: 'end' }
  | { type: 'undo' }
  /** A native operation other than a start finished. */
  | { type: 'operated' }
  /** The page's mirror of the native session changed. */
  | { type: 'reminder'; status: RideStatus | null; snapshot?: RideRouteSnapshot; plate?: string }
  /** The rider closed a final state on the bar. */
  | { type: 'dismiss' }
  /** After the alert, the rider's position is clearly past or away from the get-off stop; `riding`: at a bus's speed, so perhaps carried past it. */
  | { type: 'left'; riding?: boolean }
  /** From the candidate service (D9). */
  | { type: 'candidates'; list: CandidateWatch[] }
  | { type: 'commit'; candidate: CandidateKey; evidence: 'user' | 'reminderMatch' | 'autoDetect' }
  | { type: 'evidence'; evidence: Evidence }
  /** Time passed: the estimate may have gone stale. */
  | { type: 'tick' };

export type JourneyEffect =
  /** Run the preflight of `occurrence` on the current view (`fresh`: not from the cache). */
  | { type: 'plan'; key: string; occurrence: number; fresh: boolean }
  /** Start (or replace) the native session for `route`; `index` overrides the destination's snapshot index (a chosen service window). */
  | { type: 'reminder.start'; key: string; plan: StopPlan; route: RideRouteSnapshot; index?: number; own?: true }
  | { type: 'reminder.update'; index: number }
  | { type: 'reminder.stop'; sessionId: string }
  | { type: 'reminder.undo' }
  /** What the shared subscriptions must cover. */
  | { type: 'demand'; candidates: CandidateKey[] };

const none = (now: number): RiderEstimate => ({ progressM: null, nextOccurrence: null, confidence: 'none', provenance: [], at: now });

/**
 * How long an ended ride's final card stays in the bar unclosed. The native session keeps its final state on disk and hands it back at each
 * start, so without a limit a ride that ended days ago shows again at every launch. The Live Activity's own final card lasts ten minutes.
 */
export const FINAL_CARD_MS = 15 * 60_000;

/**
 * An ended session's final card is out of date: it ended over FINAL_CARD_MS ago. The status has no end time, so the end is taken as no
 * later than the last fix the matcher used, or the session's expiry when it had none (a session never runs past its expiry).
 */
export function finalCardStale(status: RideStatus, now: number): boolean {
  if (!stageOf(status).ended) return false; // still running
  const endedBy = endedAt(status);
  return Number.isFinite(endedBy) && now - endedBy > finalCardMs(status);
}

/** `endedAtMs` alone would not do: native ends a ride whose process died only at the next launch, which may be days later. */
const endedAt = (status: RideStatus) => Math.min(status.endedAtMs ?? Infinity, status.expiresAtMs, status.lastFixAtMs ?? Infinity);

/**
 * FINAL_CARD_MS, or longer when the alert came far before the stop, so the card never goes while the bus is still on its way: twice the
 * time the alert expected, or the way left at 10 km/h, an hour at most. Android's notification has the same limit (`alertNoticeMs`).
 */
export function finalCardMs(status: RideStatus): number {
  if (status.state !== 'alerted') return FINAL_CARD_MS;
  return Math.max(FINAL_CARD_MS, Math.min(3_600_000, Math.max(2000 * (status.alertSeconds ?? 0), 360 * (status.alertDistanceM ?? 0))));
}

/** How long the bar says the rider has left the stop before it goes. */
export const LEFT_CARD_MS = 8_000;
/** The same when the rider is moving at a bus's speed. */
export const CARRIED_CARD_MS = 120_000;

/**
 * When the bar's final card goes by itself, or null. "Get off next" and "Destination passed" are out of date `finalCardMs` after the ride
 * ended, and soon after the rider is seen to have left. "Tracking stopped" and "Expired" stay: they say that no alert came.
 */
function cardUntil(s: JourneyState): number | null {
  const r = s.reminder;
  if (!r || r.sessionId === s.dismissed || r.endedAt === undefined || (r.status.state !== 'alerted' && r.status.state !== 'missed'))
    return null;
  return Math.min(r.endedAt + finalCardMs(r.status), s.leftUntil ?? Infinity);
}

export const idleJourney = (now: number): JourneyState => ({
  stage: 'idle',
  candidates: [],
  trip: null,
  boarding: 'unknown',
  reminder: null,
  position: none(now),
  evidence: [],
  view: null,
  problem: null,
  busy: false,
});

const sameKey = (a: CandidateKey, b: CandidateKey) =>
  a.routeId === b.routeId && a.direction === b.direction && a.boarding === b.boarding && a.alighting === b.alighting;

/** The live candidates the shared subscriptions must cover: the trip's and every one not retired. */
function demanded(s: JourneyState): CandidateKey[] {
  // A journey that ended (or arrived) watches nothing, though its final state may still show.
  if (s.stage === 'ended' || s.stage === 'arrived') return [];
  return s.candidates.filter(c => !c.retired || c.retired === 'committed').map(c => c.key);
}

/** The reminder's state as the journey's stage, and the end it means. */
function stageOf(status: RideStatus): { stage: JourneyStage; ended?: JourneyEnd } {
  switch (status.state) {
    case 'acquiring':
      return { stage: 'planned' };
    case 'tracking':
    case 'uncertain':
      return { stage: 'onboard' };
    case 'approaching':
      return { stage: 'approaching' };
    case 'alerted':
      return { stage: 'arrived', ended: 'reminderTerminal' };
    case 'cancelled':
      // Always a rider's stop, in the app or the notification's Stop action.
      return { stage: 'ended', ended: 'user' };
    default:
      return { stage: 'ended', ended: 'reminderTerminal' };
  }
}

/** The rider estimate for the display purpose: the reminder's matched position and any other evidence. */
function positionOf(s: JourneyState, now: number): RiderEstimate {
  const match = s.reminder ? reminderEvidence(s.reminder.status) : null;
  const evidence = match ? [match, ...s.evidence] : s.evidence;
  if (!evidence.length) return none(now);
  return estimateRider({ evidence, boarding: s.boarding, purpose: 'display', now });
}

/**
 * The journey a native session gives: a new session starts one on its route (committed: the rider asked for it), the same one updates
 * it, none (or a final one the rider closed) leaves none. The mirror itself (`reminder`) is kept whatever the journey is.
 */
function withReminder(s: JourneyState, status: RideStatus | null, snapshot?: RideRouteSnapshot, plate?: string): JourneyState {
  if (!status?.sessionId) {
    // Still no session: a plan made before the bell stays (a reconcile finding nothing must not erase it).
    if (!s.reminder && s.stage === 'idle') return s;
    // The session went: no journey.
    return { ...s, stage: 'idle', candidates: [], trip: null, boarding: 'unknown', reminder: null, ended: undefined, evidence: [] };
  }
  const reminder: JourneyReminder = {
    sessionId: status.sessionId,
    revision: status.destinationRevision,
    status,
    ...(snapshot ? { snapshot } : {}),
    ...(plate ? { plate } : {}),
    ...(s.reminder?.sessionId === status.sessionId ? { endedAt: s.reminder.endedAt } : {}),
  };
  if (s.dismissed === status.sessionId && !reminderActive(status))
    return { ...s, stage: 'idle', candidates: [], trip: null, boarding: 'unknown', reminder, ended: undefined, evidence: [] };
  const destination = snapshot ? rideDisplayedOccurrence(snapshot, status.destinationOccurrence) : null;
  const same = s.reminder?.sessionId === status.sessionId && s.stage !== 'idle';
  const { stage, ended } = stageOf(status);
  // The matcher tracking the rider along the route, with high confidence, confirms they are aboard.
  const matched = (status.state === 'tracking' || status.state === 'approaching') && status.confidence === 'high';
  const boarding: Boarding = matched || (same && s.boarding === 'confirmed') ? 'confirmed' : 'assumed';
  const onRoute = (c: CandidateWatch) => c.key.routeId === status.routeId && c.key.direction === status.direction;
  const onTrip = (c: CandidateWatch) => onRoute(c) && (destination === null || c.key.alighting === destination);
  // A new session on one of the journey's live candidates (the committed one first, or a bell on another) carries the journey on: that
  // one is committed and the others stay, retired. Before the session's snapshot is read its get-off stop is unknown, so only the
  // committed candidate, or the one live candidate on its route, is taken. Otherwise a new session starts afresh (the bell's own route
  // is its only candidate).
  const live = !same && s.stage === 'idle' ? s.candidates.filter(c => (!c.retired || c.retired === 'committed') && onTrip(c)) : [];
  const plan =
    live.find(c => c.retired === 'committed') ?? (destination !== null || live.length === 1 ? live.find(c => !c.retired) : undefined);
  const kept = same || plan ? s.candidates : [];
  // The committed candidate keeps its key while its route and get-off stop are the session's, and its boarding stop while its route is.
  const prior = plan ?? (destination === null ? undefined : kept.find(c => c.retired === 'committed' && onTrip(c)));
  const before = kept.find(c => c.retired === 'committed' && onRoute(c));
  const committed: CandidateWatch | null = prior
    ? { ...prior, retired: 'committed' }
    : destination === null
      ? null
      : {
          key: { routeId: status.routeId, direction: status.direction, boarding: before?.key.boarding ?? null, alighting: destination },
          rank: before?.rank ?? 0,
          catchability: before?.catchability ?? 'unknown',
          nextVehicles: before?.nextVehicles ?? [],
          retired: 'committed',
        };
  // A destination change keeps the journey and its other candidates (live ones stay live); the committed one follows the new stop. A
  // plan carried on retires the candidates it did not take.
  const others = plan
    ? kept.filter(c => c !== prior).map(c => (c.retired && c.retired !== 'committed' ? c : { ...c, retired: 'outranked' as const }))
    : kept.filter(c => c.retired !== 'committed');
  const trip: Trip = {
    routeId: status.routeId,
    direction: status.direction,
    boarding: committed?.key.boarding ?? null,
    destination,
    ...(snapshot ? { snapshot } : {}),
  };
  return {
    ...s,
    stage,
    ended,
    reminder,
    trip,
    boarding,
    candidates: committed ? [committed, ...others] : others,
    evidence: same ? s.evidence : [],
  };
}

/** The effect that keeps the shared subscriptions on the live candidates, when they changed. */
function demandChange(before: JourneyState, after: JourneyState): JourneyEffect[] {
  const a = demanded(before),
    b = demanded(after);
  return a.length === b.length && a.every((k, i) => sameKey(k, b[i]!)) ? [] : [{ type: 'demand', candidates: b }];
}

export function reduceJourney(s: JourneyState, e: JourneyEvent, now: number): { state: JourneyState; effects: JourneyEffect[] } {
  const done = (state: JourneyState, effects: JourneyEffect[] = []) => ({ state, effects });
  switch (e.type) {
    case 'view': {
      const problem = s.problem;
      const keep = !!problem && !!s.view && !!e.view && stopKey(e.view, problem.occurrence) === problem.key;
      return done({ ...s, view: e.view, problem: keep ? problem : null });
    }
    case 'language':
      return done({ ...s, view: s.view && { ...s.view, lang: e.lang }, problem: null });
    case 'bell': {
      const { occurrence, related } = e;
      if (!Number.isFinite(occurrence) || s.busy || s.starting || !s.view) return done(s);
      const reminder = s.reminder;
      if (occurrence === related) {
        // The filled bell: turn the alert off.
        if (!reminder || !reminderActive(reminder.status)) return done(s);
        return done({ ...s, busy: true }, [{ type: 'reminder.stop', sessionId: reminder.sessionId }]);
      }
      // The same ride, a stop it may move to: change the destination in place.
      if (related !== undefined && reminder?.snapshot) {
        const index = rideSnapshotIndex(reminder.snapshot, occurrence);
        if (rideDestinationChangeAllowed(reminder.snapshot, index)) return done({ ...s, busy: true }, [{ type: 'reminder.update', index }]);
      }
      const key = stopKey(s.view, occurrence);
      const problem = e.retry && s.problem ? { ...s.problem, checking: true } : s.problem;
      return done({ ...s, starting: key, problem }, [{ type: 'plan', key, occurrence, fresh: !!e.retry }]);
    }
    case 'planned': {
      const { key, occurrence, plan } = e;
      const starting = s.starting === key ? undefined : s.starting;
      // The rider moved on while the stop data loaded: a later tap starts again.
      if (!s.view || stopKey(s.view, occurrence) !== key) return done({ ...s, starting });
      const outcome = reminderOutcome(plan, occurrence);
      if ('start' in outcome) {
        // Another operation (Confirm under another stop, End) got there first: this tap is dropped, as a tap while busy is.
        if (s.busy) return done({ ...s, starting });
        return done({ ...s, problem: null, busy: true }, [{ type: 'reminder.start', key, plan, route: outcome.start }]);
      }
      return done({ ...s, starting, problem: { key, occurrence, plan, ...outcome.problem } });
    }
    case 'planFailed':
      return done({
        ...s,
        starting: s.starting === e.key ? undefined : s.starting,
        problem: { key: e.key, occurrence: e.occurrence, reason: 'start-failed' },
      });
    case 'tripStart':
      if (s.busy) return done(s);
      return done({ ...s, busy: true }, [{ type: 'reminder.start', key: e.plan.key, plan: e.plan, route: e.route, own: true }]);
    case 'own':
      return done({ ...s, owned: e.sessionId });
    case 'confirm': {
      const problem = s.problem;
      if (!problem?.plan || !problem.draft || s.busy) return done(s);
      const index = problem.selection ? problem.draft.stops.length - 1 : undefined;
      return done({ ...s, problem: null, starting: problem.plan.key, busy: true }, [
        {
          type: 'reminder.start',
          key: problem.plan.key,
          plan: problem.plan,
          route: problem.draft,
          ...(index !== undefined ? { index } : {}),
        },
      ]);
    }
    case 'chooseService': {
      const problem = s.problem;
      if (!problem?.selection) return done(s);
      const choice = problem.selection.choices.find(c => c.option.pathId === e.pathId);
      return done({
        ...s,
        problem: { ...problem, selection: { ...problem.selection, chosen: choice?.option.pathId }, draft: choice?.snapshot },
      });
    }
    case 'started': {
      // A start (refused or not) brings back a final state the rider had closed, as the bar has always done.
      const next: JourneyState = {
        ...s,
        busy: false,
        starting: s.starting === e.key ? undefined : s.starting,
        dismissed: undefined,
        problem: e.reason ? { key: e.key, occurrence: e.occurrence, plan: e.plan, reason: e.reason } : s.problem,
      };
      const r = next.reminder;
      if (!s.dismissed || !r) return done(next);
      // A refused start leaves the old session: one that ended long ago, or whose stop the rider has left, stays closed.
      if (s.leftUntil !== undefined || finalCardStale(r.status, now)) return done({ ...next, dismissed: r.sessionId });
      const state = withReminder(next, r.status, r.snapshot, r.plate);
      return done({ ...state, position: positionOf(state, now) }, demandChange(s, state));
    }
    case 'end': {
      const reminder = s.reminder;
      if (!reminder || !reminderActive(reminder.status) || s.busy) return done(s);
      return done({ ...s, busy: true }, [{ type: 'reminder.stop', sessionId: reminder.sessionId }]);
    }
    case 'undo':
      return s.busy ? done(s) : done({ ...s, busy: true }, [{ type: 'reminder.undo' }]);
    case 'operated':
      return done({ ...s, busy: false });
    case 'reminder': {
      // A final state the rider never closed, from a ride that ended long ago, is closed for them: only when this run first sees the
      // session already ended (the one native hands back at start). A ride seen running here keeps its final card, however old its last fix.
      const id = e.status?.sessionId;
      const stale = id && s.reminder?.sessionId !== id && finalCardStale(e.status!, now) ? id : undefined;
      const prior = s.reminder?.sessionId === id ? s.reminder : undefined;
      const next = withReminder(stale ? { ...s, dismissed: stale } : s, e.status, e.snapshot, e.plate);
      const state = { ...next, position: positionOf(next, now) };
      if (!prior) state.leftUntil = undefined;
      // An older binary gives no end time: a ride seen running here ended when this run first saw it ended.
      if (state.reminder && stageOf(state.reminder.status).ended)
        state.reminder.endedAt = state.reminder.status.endedAtMs ?? (prior ? (prior.endedAt ?? now) : endedAt(state.reminder.status));
      return done(state, demandChange(s, state));
    }
    case 'dismiss': {
      const r = s.reminder;
      if (!r) return done(s);
      // The bar's final state closed: a journey whose reminder is over goes with it (an active one stays).
      const next = withReminder({ ...s, dismissed: r.sessionId }, r.status, r.snapshot, r.plate);
      const state = { ...next, position: positionOf(next, now) };
      return done(state, demandChange(s, state));
    }
    case 'left':
      if (s.reminder?.status.state !== 'alerted' || s.leftUntil !== undefined) return done(s);
      // Carried past the stop, the rider may look up only later. Not for long: they may as well have changed to another bus.
      return done({ ...s, leftUntil: now + (e.riding ? CARRIED_CARD_MS : LEFT_CARD_MS) });
    case 'candidates': {
      // The list replaces the live candidates. Retired ones stay retired, listed or not (the committed one is the trip), so a missed
      // bus can fall back to the next.
      const retired = s.candidates.filter(c => c.retired);
      const candidates = e.list
        .filter(c => !retired.some(r => sameKey(r.key, c.key)))
        .concat(retired)
        .sort((a, b) => a.rank - b.rank);
      const state = { ...s, candidates };
      return done(state, demandChange(s, state));
    }
    case 'commit': {
      const chosen = s.candidates.find(c => sameKey(c.key, e.candidate));
      if (!chosen) return done(s);
      const candidates = s.candidates.map(c =>
        c === chosen
          ? { ...c, retired: 'committed' as const }
          : c.retired && c.retired !== 'committed'
            ? c
            : { ...c, retired: 'outranked' as const },
      );
      const k = e.candidate;
      const trip: Trip = { routeId: k.routeId, direction: k.direction, boarding: k.boarding, destination: k.alighting };
      const boarding: Boarding = e.evidence === 'reminderMatch' ? 'confirmed' : s.boarding === 'unknown' ? 'assumed' : s.boarding;
      const state = { ...s, candidates, trip, boarding };
      return done({ ...state, position: positionOf(state, now) }, demandChange(s, state));
    }
    case 'evidence': {
      const state = { ...s, evidence: [...s.evidence.filter(x => x.id !== e.evidence.id), e.evidence] };
      return done({ ...state, position: positionOf(state, now) });
    }
    case 'tick': {
      const until = cardUntil(s);
      if (until !== null && until <= now) return reduceJourney(s, { type: 'dismiss' }, now);
      return done({ ...s, position: positionOf(s, now) });
    }
  }
}

/** When the estimate next changes without an event (its deciding evidence ages out), or null. */
export function journeyDeadline(s: JourneyState, now: number, f: EstimateFreshness): number | null {
  const match = s.reminder ? reminderEvidence(s.reminder.status) : null;
  const evidence = match ? [match, ...s.evidence] : s.evidence;
  const until = cardUntil(s);
  let next = until === null ? null : Math.max(until, now);
  // The words of a ride with no stop count, or of a GPS alert, hold only while its fix is fresh (`journeyView`).
  const status = s.reminder?.status;
  if (status && (countless(status, now) || gpsOn(status, now))) next = Math.min(next ?? Infinity, status.lastFixAtMs! + ALERT_ON_MS + 1);
  // Any piece of evidence crossing one of its limits may change the estimate: recompute then.
  for (const e of evidence) {
    const limits =
      e.kind === 'reminderMatch'
        ? [f.reminderMs]
        : e.kind === 'busPrediction'
          ? [f.busMs, f.busCorroboratedMs]
          : e.kind === 'deviceFix'
            ? [f.deviceMs]
            : [];
    for (const limit of limits) {
      const t = e.observedAt + limit + 1;
      if (t > now && (next === null || t < next)) next = t;
    }
  }
  return next;
}
