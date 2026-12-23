// Where a recovered failure happened and why, for the named failures the app reports (observability `ERROR_CAUSES`, sent to PostHog error
// tracking): a city's live feed that stopped answering, a data file that did not load, the device location, saved data, the base map's
// tile host. Loaded with the first failure, so the launch bundle carries none of it. Only bounded values leave here: an error's text is
// read to pick a cause, never sent.
import type { ErrorArgs, ErrorCause } from '../observability';
import type { HomeLoadStatus } from '../core/home-store';

/**
 * Where a failure happened, when it matters which one: each city's or operator's live feed (data/busfeeds `City`, core/intercity
 * `LiveFeed`, `kl` for Keelung's eBus), each data file the app loads, and the base map's `tiles`. A city here names a feed that failed,
 * never where the person is.
 */
export const FAILURE_SOURCES = [
  'tpe',
  'ntpc',
  'kl',
  'tn',
  'ty',
  'hz',
  'hq',
  'yl',
  'tc',
  'tb',
  'crowding',
  'stops',
  'places',
  'walk',
  'tiles',
  'other',
] as const;
export type FailureSource = (typeof FAILURE_SOURCES)[number];
/** A known source as itself; anything else (a new feed this bundle does not list) as `other`. */
export const failureSource = (s: unknown): FailureSource =>
  typeof s === 'string' && (FAILURE_SOURCES as readonly string[]).includes(s) ? (s as FailureSource) : 'other';

/**
 * The bounded cause of a failed download, from the error it threw (transport errors carry no type, so their text is read; the text
 * itself is never sent).
 */
export function fetchCause(e: unknown): 'offline' | 'timeout' | 'http' | 'rate_limited' | 'payload' | 'other' {
  const text = String((e as { name?: string })?.name ?? '') + ' ' + String((e as { message?: string })?.message ?? e);
  if (/\b429\b|rate.?limit|too many/i.test(text)) return 'rate_limited';
  if (/timeout|timed out|abort/i.test(text)) return 'timeout';
  if (/HTTP\s*\d{3}|status\s*\d{3}/i.test(text)) return 'http';
  if (/failed to fetch|network|offline|load failed|unable to open/i.test(text)) return 'offline';
  if (/json|parse|unexpected token|unusable|payload|invalid/i.test(text)) return 'payload';
  return 'other';
}

/** The `static_data_failed` cause of a data file that failed to load. */
export function loadCause(e: unknown): 'fetch' | 'payload' | 'other' {
  const c = fetchCause(e);
  return c === 'payload' ? 'payload' : c === 'other' ? 'other' : 'fetch';
}

/** Saved favourites: a load that lost the user's data is a storage failure. */
export const STORAGE_CAUSE: Readonly<Record<HomeLoadStatus, ErrorCause<'storage_failed'> | null>> = {
  empty: null,
  ok: null,
  migrated: null,
  unrecognized: 'unrecognized',
  corrupt: 'corrupt',
};

/**
 * Why a location request failed: ui/nearby's NearbyFailure (lint keeps measurement/ from importing ui/, so tests/outcomes.test.ts
 * checks that the two unions are equal). A refused permission, location services switched off and
 * an approximate location only are the person's choice, not failures.
 */
export type LocationFailure = 'denied' | 'off' | 'unavailable' | 'timeout' | 'unsupported' | 'invalid' | 'approximate';
export const LOCATION_CAUSE: Readonly<Record<LocationFailure, ErrorCause<'location_failed'> | null>> = {
  denied: null,
  off: null,
  unavailable: 'unavailable',
  timeout: 'timeout',
  unsupported: 'unsupported',
  invalid: 'invalid',
  approximate: null,
};

/** The `storage_failed` cause: how saved data was understood (a HomeLoadStatus), or what a read or write threw. */
const storageCause = (e: unknown) =>
  typeof e === 'string' ? STORAGE_CAUSE[e as HomeLoadStatus] : (e as { name?: unknown })?.name === 'QuotaExceededError' ? 'quota' : 'other';

/** What failed: a live feed (`feed_unavailable`), a data file or the map's tile host (`static_data_failed`), a request for the device
 *  location (`location_failed`; its error is a LocationFailure) or saved data (`storage_failed`). */
export type FailureKind = 'feed' | 'data' | 'tiles' | 'location' | 'storage';

/** The named failure for a `kind` that failed with `e` at `source`; null when it is not one (a refused location permission). */
export function namedFailure(kind: FailureKind, e: unknown, source: unknown): ErrorArgs | null {
  if (kind === 'feed') return ['feed_unavailable', fetchCause(e), failureSource(source)];
  if (kind === 'data') return ['static_data_failed', loadCause(e), failureSource(source)];
  if (kind === 'tiles') return ['static_data_failed', 'fetch', 'tiles'];
  if (kind === 'location') {
    const cause = LOCATION_CAUSE[e as LocationFailure];
    return cause && ['location_failed', cause];
  }
  const cause = storageCause(e);
  return cause && ['storage_failed', cause];
}

/** After a feed or file failure is reported, the same kind and source is not reported again for this long: one report per outage, however
 *  many watches, directions or reopened screens see it. */
export const FAILURE_QUIET_MS = 10 * 60_000;

/** Which failures are reported: the `after`-th of a kind and source within FAILURE_QUIET_MS, then none of it for FAILURE_QUIET_MS.
 *  A feed or file is told once per run of failures by its caller; the others tell each failure, so there the quiet time starts again with
 *  each one, and an outage of any length is reported once. */
export class FailureGate {
  private seen = new Map<string, { n: number; since: number; quietUntil: number }>();
  pass(kind: FailureKind, source: unknown, after = 1, t: number): boolean {
    const key = `${kind}:${String(source)}`;
    let s = this.seen.get(key);
    if (!s || (s.n > 0 && t - s.since > FAILURE_QUIET_MS)) this.seen.set(key, (s = { n: 0, since: t, quietUntil: s?.quietUntil ?? 0 }));
    if (t < s.quietUntil) {
      if (kind !== 'feed' && kind !== 'data') s.quietUntil = t + FAILURE_QUIET_MS;
      return false;
    }
    if (s.n === 0) s.since = t;
    if (++s.n < after) return false;
    s.n = 0;
    s.quietUntil = t + FAILURE_QUIET_MS;
    return true;
  }
}
/** The page's gate. */
export const gate = new FailureGate();
