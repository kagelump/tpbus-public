// The app's recovered failures (a city's feed down, a data file that did not load, the data worker or map renderer failing) as named
// failures, sent to PostHog error tracking in a release build. A feed's or file's cause and source are worked out in
// measurement/failures, loaded with the first one, so the launch bundle carries only these helpers. Moved out of bootstrap.ts so the app
// root stays within its size limit.
import type { ErrorArgs } from '../observability';
import type { FailureKind } from '../measurement/failures';
import { rendererStartup } from '../measurement/startup-state';
import { FEED_DOWN_AFTER, type IntercityService } from '../services/intercity';

export type Fail = (...args: ErrorArgs) => void;
export type Failed = (kind: FailureKind, source: unknown, after?: number) => (e: unknown) => void;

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
      void import('../measurement/failures').then(m => m.gate.pass(kind, source, after, t) && fail(...m.namedFailure(kind, e, source)));
  return { fail, failed };
}

/** For a promise's catch: report, then keep the rejection. */
export const rethrow =
  (report: (e: unknown) => void) =>
  (e: unknown): Promise<never> => (report(e), Promise.reject(e));

/** A city's poll loop error callback that also reports its feed down on the FEED_DOWN_AFTER-th failure in a row: once per outage. */
export const feedDown =
  <M>(onError: (e: unknown, meta: M) => void, failed: Failed, city: unknown) =>
  (e: unknown, meta: M & { attempt: number }): void => {
    onError(e, meta);
    if (meta.attempt === FEED_DOWN_AFTER) failed('feed', city)(e);
  };

/**
 * The data client's, the intercity feeds', place search's and the map renderer's failures: a stop data update that failed or was refused,
 * a worker crash, an operator's feed down, a place file that did not load, a renderer down.
 */
export function wireAppFailures(
  {
    data,
    intercity,
    placeSource,
  }: {
    data: { onRefreshProblem(): void; onWorkerError(): void; readonly refreshProblem: { kind: 'failed' | 'rejected' } | null };
    intercity: Pick<IntercityService, 'onFeedDown'>;
    placeSource: { onFailed: (e: unknown) => void };
  },
  { fail, failed }: { fail: Fail; failed: Failed },
): void {
  intercity.onFeedDown = (feed, e) => failed('feed', feed)(e);
  placeSource.onFailed = failed('data', 'places');
  const refreshProblem = data.onRefreshProblem.bind(data);
  data.onRefreshProblem = () => {
    refreshProblem();
    if (data.refreshProblem) fail('static_data_failed', data.refreshProblem.kind === 'rejected' ? 'payload' : 'fetch', 'stops');
  };
  data.onWorkerError = () => fail('worker_failed', 'crashed');
  rendererStartup.onFailed = () => fail('renderer_failed', 'internal');
}
