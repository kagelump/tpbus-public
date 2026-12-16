// app/failure-reports: recovered failures as named failures, once per outage, wired to the data client, intercity and place search.
import { beforeEach, describe, expect, it } from 'vitest';
import { failureReports, feedDown, rethrow, wireAppFailures } from '../src/app/failure-reports';
import { FAILURE_QUIET_MS, gate } from '../src/measurement/failures';
import { rendererStartup } from '../src/measurement/startup-state';
import { FEED_DOWN_AFTER } from '../src/services/intercity';
import type { ErrorArgs } from '../src/observability';

function setup() {
  const sent: ErrorArgs[] = [];
  let t = 0;
  const r = failureReports(
    () => ({ error: (...a: ErrorArgs) => void sent.push(a) }),
    () => t,
  );
  return { ...r, sent, advance: (ms: number) => (t += ms), settle: () => new Promise(res => setTimeout(res, 0)) };
}

describe('failure reports', () => {
  beforeEach(() => void Object.assign(gate, { seen: new Map() })); // one page's gate across tests

  it('reports a feed once per outage, however many watches see it, and again after the quiet time', async () => {
    const { failed, sent, advance, settle } = setup();
    for (let i = 0; i < 5; i++) failed('feed', 'tb')(new Error('tb: HTTP 503'));
    failed('feed', 'tpe')(new TypeError('Failed to fetch'));
    await settle();
    expect(sent).toEqual([
      ['feed_unavailable', 'http', 'tb'],
      ['feed_unavailable', 'offline', 'tpe'],
    ]);
    advance(FAILURE_QUIET_MS + 1);
    failed('feed', 'tb')(new Error('timed out'));
    await settle();
    expect(sent.at(-1)).toEqual(['feed_unavailable', 'timeout', 'tb']);
  });

  it('waits for a run of failures when asked (crowding), and starts the count over after a long gap', async () => {
    const { failed, sent, advance, settle } = setup();
    failed('feed', 'crowding', 3)(new Error('x'));
    failed('feed', 'crowding', 3)(new Error('x'));
    advance(FAILURE_QUIET_MS + 1); // two blips long ago
    failed('feed', 'crowding', 3)(new Error('x'));
    failed('feed', 'crowding', 3)(new Error('x'));
    await settle();
    expect(sent).toEqual([]);
    failed('feed', 'crowding', 3)(new Error('x'));
    await settle();
    expect(sent).toEqual([['feed_unavailable', 'other', 'crowding']]);
  });

  it('does not read a line number as an HTTP status', async () => {
    const { failed, sent, settle } = setup();
    failed('data', 'walk')(new Error('Data worker failed: oops (worker.js:412:10)'));
    await settle();
    expect(sent).toEqual([['static_data_failed', 'other', 'walk']]);
  });

  it("reports a city's poll loop down on its third failure in a row, and still calls the loop's own handler", async () => {
    const { failed, sent, settle } = setup();
    const seen: number[] = [];
    const onError = feedDown((_e, meta: { retryAt: number }) => void seen.push(meta.retryAt), failed, 'ntpc');
    for (let attempt = 1; attempt <= FEED_DOWN_AFTER + 1; attempt++) onError(new Error('HTTP 500'), { attempt, retryAt: attempt });
    await settle();
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(sent).toEqual([['feed_unavailable', 'http', 'ntpc']]);
  });

  it('keeps a rejection after reporting it', async () => {
    const { failed, sent, settle } = setup();
    await expect(Promise.reject(new Error('HTTP 404')).catch(rethrow(failed('data', 'walk')))).rejects.toThrow('HTTP 404');
    await settle();
    expect(sent).toEqual([['static_data_failed', 'fetch', 'walk']]);
  });

  it('wires the data client, intercity, place search and the renderer', async () => {
    const r = setup();
    let painted = 0;
    const data = {
      refreshProblem: null as { kind: 'failed' | 'rejected' } | null,
      onRefreshProblem: () => void painted++,
      onWorkerError: () => {},
    };
    const intercity: Parameters<typeof wireAppFailures>[0]['intercity'] = { onFeedDown: () => {} };
    const placeSource = { onFailed: (_e: unknown) => {} };
    wireAppFailures({ data, intercity, placeSource }, r);
    data.refreshProblem = { kind: 'rejected' };
    data.onRefreshProblem();
    data.refreshProblem = null;
    data.onRefreshProblem(); // recovered: painted, nothing reported
    data.onWorkerError();
    intercity.onFeedDown('kl', new Error('HTTP 502'));
    placeSource.onFailed(new SyntaxError('bad JSON'));
    rendererStartup.state(true, { phase: 'failed', basemap: 'unavailable' });
    rendererStartup.state(true, { phase: 'ready', basemap: 'usable' });
    rendererStartup.onFailed = null;
    await r.settle();
    expect(painted).toBe(2);
    expect(r.sent).toEqual([
      ['static_data_failed', 'payload', 'stops'],
      ['worker_failed', 'crashed'],
      ['renderer_failed', 'internal'],
      ['feed_unavailable', 'http', 'kl'],
      ['static_data_failed', 'payload', 'places'],
    ]);
  });
});
