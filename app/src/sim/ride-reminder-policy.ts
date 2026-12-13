// The get-off reminder's decisions as the simulator makes them, in the native runtimes' terms: a matcher result packed as
// RideMatchResult (native/ride-reminder/matcher.h), and the same rules as RideReminderPolicy.swift and RideReminderPolicy.kt. All three
// are checked against one fixture, tests/fixtures/ride-reminder/decisions.json, so a decision cannot drift on one platform alone.
import type { RideMatch } from '../core/ride-reminder-matcher';
import type { RideReason, RideState, RideStatus } from '../core/ride-reminder';

/** RideMatchResult: [state, reason, alert, lastPassed, next, remaining, highConfidence (0/1), distance, estimatedSeconds]; -1 unknown. */
export type PackedMatch = readonly [number, number, number, number, number, number, number, number, number];

const STATES = ['acquiring', 'uncertain', 'tracking', 'approaching', 'missed'] as const;
const REASONS = [undefined, 'location-stale', 'location-inaccurate', 'off-route', 'ambiguous', 'implausible-motion'] as const;
const ALERTS = [undefined, 'next-stop', 'qualified'] as const;
const ACTIVE: ReadonlySet<string> = new Set<RideState>(['acquiring', 'tracking', 'approaching', 'uncertain']);

/** The TypeScript matcher's answer, packed as the C matcher returns it (the TypeScript matcher gives no time estimate). */
export function packMatch(m: RideMatch): PackedMatch {
  const reason = 'reason' in m ? REASONS.indexOf(m.reason) : 0;
  if (!('remainingStops' in m)) return [STATES.indexOf(m.state), reason, 0, -1, -1, -1, 0, -1, -1];
  return [
    STATES.indexOf(m.state),
    reason,
    ALERTS.indexOf(m.alert),
    m.lastPassedOccurrence ?? -1,
    m.nextOccurrence ?? -1,
    m.remainingStops,
    m.confidence === 'high' ? 1 : 0,
    m.remainingDistanceM,
    -1,
  ];
}

/** A fix the matcher set aside as stale: it changes nothing. */
export const setAside = (r: PackedMatch) => r[1] === 1;

/** A later fix that leaves an earlier alert standing: tracking or approaching, with nothing wrong with the fix. */
export const keepsAlert = (r: PackedMatch) => (r[0] === 2 || r[0] === 3) && r[1] === 0;

/**
 * Which of one delivery's results decides it, or null when none counts: the latest one, unless an earlier fix raised the alert and the
 * latest is still a confident match on the route (`keepsAlert`).
 */
export function decisive(results: readonly PackedMatch[]): number | null {
  let last = -1;
  for (let i = results.length - 1; i >= 0; i--)
    if (!setAside(results[i]!)) {
      last = i;
      break;
    }
  if (last < 0) return null;
  for (let i = last; i >= 0; i--) {
    const r = results[i]!;
    if (setAside(r)) continue;
    if (r[2] > 0) return i;
    if (!keepsAlert(r)) return last;
  }
  return last;
}

export type ProgressValues = Partial<
  Record<'lastPassedOccurrence' | 'nextOccurrence' | 'remainingStops' | 'remainingDistanceM' | 'estimatedSeconds', number>
>;
export type Outcome =
  | { missed: true }
  | { alert: 'next' | 'qualified' }
  | { progress: { state: RideState; reason: RideReason | null; confidence: RideStatus['confidence']; values: ProgressValues } };

/** What a fix's result does to the session: the destination passed, an alert, or the status to publish. */
export function outcome(r: PackedMatch): Outcome {
  if (r[0] === 4) return { missed: true };
  if (r[2] > 0) return { alert: r[2] === 1 ? 'next' : 'qualified' };
  const values: ProgressValues = {};
  const keys = [
    [3, 'lastPassedOccurrence'],
    [4, 'nextOccurrence'],
    [5, 'remainingStops'],
    [7, 'remainingDistanceM'],
    [8, 'estimatedSeconds'],
  ] as const;
  for (const [i, key] of keys) if (r[i] >= 0) values[key] = r[i];
  const confidence = r[6] === 1 ? 'high' : r[5] >= 0 ? 'medium' : 'low';
  return { progress: { state: STATES[r[0]]!, reason: REASONS[r[1]] ?? null, confidence, values } };
}

/** One alert per session: only while none was handed to the system. */
export const mayAlert = (submission: RideStatus['notificationSubmission'] | undefined) => submission === 'none';

export const active = (state: string | null | undefined) => !!state && ACTIVE.has(state);

/** An active session whose expiry has come ends as expired. */
export const expired = (state: string | null | undefined, expiresAtMs: number, now: number) => active(state) && expiresAtMs <= now;

interface Current {
  id: string;
  active: boolean;
}
/** A start conflicts unless it names the active session it replaces (or none when nothing is active) and is not the session on hand again. */
export const startConflicts = (current: Current | null, replaceSessionId: string | null | undefined, sessionId: string) =>
  (current?.active ? current.id : undefined) !== (replaceSessionId ?? undefined) || current?.id === sessionId;

/** A stop (cancel) applies only to the active session it names. */
export const stopConflicts = (current: Current | null, sessionId: string) => !current || !current.active || current.id !== sessionId;
