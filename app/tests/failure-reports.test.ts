// app/failure-reports: recovered failures as named failures, once per outage, wired to the data client, intercity and place search.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failureReports, feedDown, reportedStorage, rethrow, wireAppFailures } from '../src/app/failure-reports';
import { HomeStore, HOME_STORAGE_KEY } from '../src/core/home-store';
import { InvalidFixError, LocateError, LocationOffError, NotAllowedError } from '../src/data/location';
import { namedFailureProperties } from '../src/measurement/exceptions';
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
  const page = new EventTarget();
  beforeEach(() => {
    Object.assign(gate, { seen: new Map() }); // one page's gate across tests
    vi.stubGlobal('document', page);
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  });
  afterEach(() => vi.unstubAllGlobals());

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
    const tracker = { onFailed: null as ((e: unknown) => void) | null };
    const tiles = { onDown: null as (() => void) | null, interrupted: vi.fn() };
    wireAppFailures({ data, intercity, placeSource, tracker, homeStore: { loadStatus: 'ok' }, tiles }, r);
    data.refreshProblem = { kind: 'rejected' };
    data.onRefreshProblem();
    data.refreshProblem = null;
    data.onRefreshProblem(); // recovered: painted, nothing reported
    data.onWorkerError();
    intercity.onFeedDown('kl', new Error('HTTP 502'));
    placeSource.onFailed(new SyntaxError('bad JSON'));
    tiles.onDown!();
    tiles.onDown!();
    for (const e of ['online', 'offline', 'visibilitychange']) page.dispatchEvent(new Event(e));
    expect(tiles.interrupted).toHaveBeenCalledTimes(3);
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
      ['static_data_failed', 'fetch', 'tiles'],
    ]);
  });

  /** The wiring with nothing but a location tracker and saved favourites. */
  function wired(loadStatus: HomeStore['loadStatus'] = 'ok') {
    const r = setup();
    const tracker = { onFailed: null as ((e: unknown) => void) | null };
    wireAppFailures(
      {
        data: { refreshProblem: null, onRefreshProblem: () => {}, onWorkerError: () => {} },
        intercity: { onFeedDown: () => {} },
        placeSource: { onFailed: () => {} },
        tracker,
        homeStore: { loadStatus },
        tiles: { onDown: null, interrupted: () => {} },
      },
      r,
    );
    rendererStartup.onFailed = null;
    return { ...r, locationFailed: (e: unknown) => tracker.onFailed!(e) };
  }

  it('reports a location request that found no fix once per outage, with its cause only', async () => {
    const r = wired();
    r.locationFailed(new LocateError(3, 'no location fix in time'));
    r.locationFailed(new LocateError(2, 'unavailable near 25.052, 121.544')); // the retry, the same outage
    await r.settle();
    expect(r.sent).toEqual([['location_failed', 'timeout']]);
    r.advance(FAILURE_QUIET_MS + 1);
    r.locationFailed(new InvalidFixError());
    await r.settle();
    r.advance(FAILURE_QUIET_MS + 1);
    r.locationFailed(new LocateError(2, 'unavailable near 25.052, 121.544'));
    await r.settle();
    expect(r.sent.slice(1)).toEqual([
      ['location_failed', 'invalid'],
      ['location_failed', 'unavailable'],
    ]);
  });

  it('does not report a refused permission or location switched off, and they do not hide a real failure after them', async () => {
    const r = wired();
    r.locationFailed(new NotAllowedError('denied'));
    r.locationFailed(new NotAllowedError('prompt'));
    r.locationFailed(new LocateError(1, 'location permission not granted'));
    r.locationFailed(new LocationOffError());
    await r.settle();
    expect(r.sent).toEqual([]);
    r.locationFailed(new LocateError(3, 'no location fix in time'));
    await r.settle();
    expect(r.sent).toEqual([['location_failed', 'timeout']]);
  });

  it('reports saved favourites that could not be read, never what they held', async () => {
    for (const [raw, cause] of [
      ['{"stops":{"1234"', 'corrupt'],
      ['{"version":999,"stops":{"1234":{}}}', 'unrecognized'],
    ] as const) {
      Object.assign(gate, { seen: new Map() });
      const store = new HomeStore({ getItem: k => (k === HOME_STORAGE_KEY ? raw : null), setItem: () => {} });
      const r = wired(store.loadStatus);
      await r.settle();
      expect(r.sent).toEqual([['storage_failed', cause]]);
    }
    for (const status of ['empty', 'ok', 'migrated'] as const) {
      const r = wired(status);
      await r.settle();
      expect(r.sent).toEqual([]);
    }
  });

  it('reports saved data that cannot be written or read, once, and still throws to the caller', async () => {
    const r = setup();
    const full = new DOMException('no room for tpbus.home', 'QuotaExceededError');
    const s = reportedStorage(
      () =>
        ({
          getItem: () => {
            throw new Error('unreadable');
          },
          setItem: () => {
            throw full;
          },
          removeItem: vi.fn(),
        }) as unknown as Storage,
      r.failed,
    )!;
    expect(() => s.setItem('tpbus.home', 'stop 1234')).toThrow(full);
    expect(() => s.setItem('tpbus.home', 'stop 1234')).toThrow(full);
    expect(() => s.getItem('tpbus.home')).toThrow('unreadable');
    s.removeItem('tpbus.home');
    await r.settle();
    expect(r.sent).toEqual([['storage_failed', 'quota']]);
    r.advance(FAILURE_QUIET_MS + 1);
    expect(() => s.getItem('tpbus.home')).toThrow('unreadable');
    await r.settle();
    expect(r.sent.at(-1)).toEqual(['storage_failed', 'other']);
    r.advance(FAILURE_QUIET_MS + 1);
    expect(reportedStorage(() => null, r.failed)).toBeNull(); // no storage at all
    await r.settle();
    expect(r.sent).toHaveLength(3);
  });

  it('reports a tile, storage or location outage once however long it lasts, and the next one again', async () => {
    const { failed, sent, advance, settle } = setup();
    for (let m = 0; m < 35; m++) {
      failed('tiles')(null);
      failed('storage')(new Error('x'));
      failed('location')('timeout');
      await settle();
      advance(60_000);
    }
    expect(sent.map(([code]) => code).sort()).toEqual(['location_failed', 'static_data_failed', 'storage_failed']);
    advance(FAILURE_QUIET_MS);
    failed('tiles')(null);
    await settle();
    expect(sent).toHaveLength(4);
  });

  it('sends the code, the cause and the fixed source, and nothing else', () => {
    const fields = (p: object) => Object.keys(p).sort();
    const data = namedFailureProperties('static_data_failed', 'fetch', 'tiles');
    expect(data).toMatchObject({ failure_source: 'tiles', $exception_list: [{ type: 'static_data_failed', value: 'fetch tiles' }] });
    const location = namedFailureProperties('location_failed', 'timeout');
    expect(location).toMatchObject({ $exception_list: [{ type: 'location_failed', value: 'timeout' }] });
    expect(fields(namedFailureProperties('storage_failed', 'quota'))).toEqual(fields(location));
    expect(fields(data)).toEqual([...fields(location), 'failure_source'].sort());
  });
});
