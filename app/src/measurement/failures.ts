// Where a recovered failure happened and why, for the named failures the app reports (observability `ERROR_CAUSES`, sent to PostHog error
// tracking): a city's live feed that stopped answering, a data file that did not load. Loaded with the first failure, so the launch
// bundle carries none of it. Only bounded values leave here: an error's text is read to pick a cause, never sent.
import type { ErrorArgs } from '../observability';

/**
 * Where a failure happened, when it matters which one: each city's or operator's live feed (data/busfeeds `City`, core/intercity
 * `LiveFeed`, `kl` for Keelung's eBus), and each data file the app loads. A city here names a feed that failed, never where the person is.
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
  if (/HTTP\s*\d{3}|status\s*\d{3}|\b[45]\d\d\b/i.test(text)) return 'http';
  if (/failed to fetch|network|offline|load failed|unable to open/i.test(text)) return 'offline';
  if (/json|parse|unexpected token|unusable|payload|invalid/i.test(text)) return 'payload';
  return 'other';
}

/** The `static_data_failed` cause of a data file that failed to load. */
export function loadCause(e: unknown): 'fetch' | 'payload' | 'other' {
  const c = fetchCause(e);
  return c === 'payload' ? 'payload' : c === 'other' ? 'other' : 'fetch';
}

/** What failed: a live feed (`feed_unavailable`) or a data file (`static_data_failed`). */
export type FailureKind = 'feed' | 'data';

/** The named failure for a `kind` that failed with `e` at `source`. */
export function namedFailure(kind: FailureKind, e: unknown, source: unknown): ErrorArgs {
  return kind === 'feed'
    ? ['feed_unavailable', fetchCause(e), failureSource(source)]
    : ['static_data_failed', loadCause(e), failureSource(source)];
}
