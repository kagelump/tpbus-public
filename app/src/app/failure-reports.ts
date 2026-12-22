// The app's recovered failures (a city's feed down, a data file that did not load, the data worker or map renderer failing, no
// location, saved data lost, the map's tile host down) as named failures, sent to PostHog error tracking in a release build. A feed's or file's cause and source are worked out in
// measurement/failures, loaded with the first one, so the launch bundle carries only these helpers. Moved out of bootstrap.ts so the app
// root stays within its size limit.
import type { ErrorArgs } from '../observability';
import type { FailureKind } from '../measurement/failures';
import type { HomeLoadStatus } from '../core/home-store';
import { tileIndex } from '../data/tile-cache';
import { rendererStartup } from '../measurement/startup-state';
import { FEED_DOWN_AFTER, type IntercityService } from '../services/intercity';
import { locateFailure } from '../ui/nearby';

export type Fail = (...args: ErrorArgs) => void;
export type Failed = (kind: FailureKind, source?: unknown, after?: number) => (e: unknown) => void;

/**
 * `fail(...)`: a named failure through the observability `current()` gives when it happens; `failed(kind, source, after)(error)`: the
 * named failure for a feed or data file that failed with `error`, once per outage (measurement/failures `FailureGate`; `after`: on the
 * after-th failure, when the caller does not wait for a run of failures itself).
 */
export function failureReports(current: () => { error: Fail }, now = () => Date.now()): { fail: Fail; failed: Failed } {
  const fail: Fail = (...a) => current().error(...a);
  const failed: Failed =
    (kind, source, after) =>
    (e, t = now()) =>
      void import('../measurement/failures').then(m => {
        const named = m.namedFailure(kind, e, source);
        if (named && m.gate.pass(kind, source, after, t)) fail(...named);
      });
  return { fail, failed };
}

/** For a promise's catch: report, then keep the rejection. */
export const rethrow =
  (report: (e: unknown) => void) =>
  (e: unknown): Promise<never> => (report(e), Promise.reject(e));

/** The app's `localStorage` (null without one): a read or write that throws is reported, then thrown on to the caller, which carries on
 *  without it. Which key it was, and what it held, stay here. */
export function reportedStorage(open: () => Storage | null, failed: Failed): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  const s = open();
  if (!s) failed('storage')(null);
  const tried = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      failed('storage')(e);
      throw e;
    }
  };
  return (
    s && {
      getItem: k => tried(() => s.getItem(k)),
      setItem: (k, v) => tried(() => s.setItem(k, v)),
      removeItem: k => tried(() => s.removeItem(k)),
    }
  );
}

/** A city's poll loop error callback that also reports its feed down on the FEED_DOWN_AFTER-th failure in a row: once per outage. */
export const feedDown =
  <M>(onError: (e: unknown, meta: M) => void, failed: Failed, city: unknown) =>
  (e: unknown, meta: M & { attempt: number }): void => {
    onError(e, meta);
    if (meta.attempt === FEED_DOWN_AFTER) failed('feed', city)(e);
  };

/**
 * The data client's, the intercity feeds', place search's and the map renderer's failures: a stop data update that failed or was refused,
 * a worker crash, an operator's feed down, a place file that did not load, a renderer down. Also a location request that found no fix,
 * saved favourites that could not be read, and the base map's tile host down.
 */
export function wireAppFailures(
  {
    data,
    intercity,
    placeSource,
    tracker,
    homeStore,
    tiles = tileIndex(),
  }: {
    data: { onRefreshProblem(): void; onWorkerError(): void; readonly refreshProblem: { kind: 'failed' | 'rejected' } | null };
    intercity: Pick<IntercityService, 'onFeedDown'>;
    placeSource: { onFailed: (e: unknown) => void };
    tracker: { onFailed: ((e: unknown) => void) | null };
    homeStore: { readonly loadStatus: HomeLoadStatus };
    tiles?: { onDown: (() => void) | null; interrupted(): void };
  },
  { fail, failed }: { fail: Fail; failed: Failed },
): void {
  intercity.onFeedDown = (feed, e) => failed('feed', feed)(e);
  placeSource.onFailed = failed('data', 'places');
  tracker.onFailed = e => failed('location')(locateFailure(e));
  tiles.onDown = () => failed('tiles')(null);
  const interrupted = () => tiles.interrupted();
  addEventListener('online', interrupted);
  addEventListener('offline', interrupted);
  document.addEventListener('visibilitychange', interrupted);
  if (homeStore.loadStatus === 'corrupt' || homeStore.loadStatus === 'unrecognized') failed('storage', 'home')(homeStore.loadStatus);
  const refreshProblem = data.onRefreshProblem.bind(data);
  data.onRefreshProblem = () => {
    refreshProblem();
    if (data.refreshProblem) fail('static_data_failed', data.refreshProblem.kind === 'rejected' ? 'payload' : 'fetch', 'stops');
  };
  data.onWorkerError = () => fail('worker_failed', 'crashed');
  rendererStartup.onFailed = () => fail('renderer_failed', 'internal');
}
