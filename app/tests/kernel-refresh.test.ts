// L3 kernel scenarios (step 4.8): refresh failure and recovery. The stop's arrivals failing on the first fetch and after a result, the
// retry countdown moving on the display clock without extra requests, going offline and back, and the stop catalog failing to load
// until Retry. Over the `?fixture` files, with the failures injected at the kernel's FakeHttp and FakePresence.
import { describe, expect, it } from 'vitest';
import type { Kernel } from '../src/app/kernel';
import type { Place } from '../src/core/types';
import { ETA, fixtureKernel, kernelFixtures, unloadedFixtureKernel } from './support/kernel';

const busiest = (k: Kernel): Place => {
  const visits = (p: Place) => p.locations.reduce((n, l) => n + (k.index().visitsByLocation[l.id]?.length ?? 0), 0);
  return [...k.places()!.places].sort((a, b) => visits(b) - visits(a))[0]!;
};
const retryInS = (k: Kernel) => Number(/約 (\d+) 秒後自動重試/.exec(k.stop()!.status ?? '')?.[1]);

describe('L3: refresh failure and recovery', () => {
  it('a first fetch that fails shows the retry countdown, which moves without fetching, then the stop recovers on its own', async () => {
    const k = await fixtureKernel();
    k.http.fail(ETA);
    k.actions.openStop(busiest(k).id);
    await k.settle();
    const s = k.stop()!;
    expect(s.result).toBeNull();
    expect(s.lastError).toMatch(/Failed to fetch/);
    expect(s.refresh).toMatchObject({ phase: 'error', retryAt: expect.any(Number) });
    const retryAt = s.refresh!.retryAt!;
    const first = retryInS(k);
    expect(first).toBeGreaterThan(0);
    expect(s.view.notices.map(n => n.kind)).toContain('err');
    // The countdown moves with the clock alone; nothing is fetched before the retry is due.
    await k.advance(Math.min(5_000, retryAt - k.clock.now() - 1_000));
    expect(retryInS(k)).toBeLessThan(first);
    expect(k.http.calls(ETA)).toHaveLength(1);
    // The feed is back; the retry at its deadline recovers.
    kernelBack(k);
    await k.advance(retryAt - k.clock.now() + 6_000);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    expect(k.stop()!.lastError).toBeNull();
    expect(k.stop()!.result!.arrivals.length).toBeGreaterThan(0);
    expect(k.stop()!.view.notices.map(n => n.kind)).not.toContain('err');
    k.dispose();
  });

  it('a failure after a result keeps the result on screen, says so, and the next poll replaces it', async () => {
    const k = await fixtureKernel();
    k.actions.openStop(busiest(k).id);
    await k.settle();
    const shown = k.stop()!.result;
    expect(shown).not.toBeNull();
    k.http.fail(ETA);
    await k.advance(75_000); // the next poll is due and fails
    expect(k.stop()!.refresh).toMatchObject({ phase: 'error' });
    expect(k.stop()!.result).toBe(shown); // the rows stay, ageing on their own clock
    expect(k.stop()!.status).toMatch(/^更新失敗/);
    kernelBack(k);
    await k.advance(k.stop()!.refresh!.retryAt! - k.clock.now() + 6_000);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    expect(k.stop()!.result).not.toBe(shown);
    k.dispose();
  });

  it('↻ during a backoff asks at once; pressed again within a moment it says it just tried', async () => {
    const k = await fixtureKernel();
    k.http.fail(ETA);
    k.actions.openStop(busiest(k).id);
    await k.settle();
    k.actions.refreshStop();
    expect(k.stop()!.refresh).toEqual({ phase: 'loading' });
    await k.settle();
    expect(k.stop()!.refresh).toMatchObject({ phase: 'error' });
    expect(k.http.calls(ETA)).toHaveLength(2);
    k.actions.refreshStop();
    expect(k.stop()!.refresh).toMatchObject({ phase: 'backoff', retryAt: expect.any(Number) });
    expect(k.stop()!.status).toMatch(/^剛剛試過，約 \d+ 秒後自動重試/);
    expect(k.http.calls(ETA)).toHaveLength(2);
    k.dispose();
  });

  it('offline, the stop and route polls fail and pause; back online they poll at once instead of waiting out the backoff', async () => {
    const k = await fixtureKernel();
    const p = busiest(k);
    k.actions.openStop(p.id);
    await k.settle();
    k.presence.goOffline();
    await k.advance(75_000);
    expect(k.stop()!.refresh).toMatchObject({ phase: 'error' });
    const retryAt = k.stop()!.refresh!.retryAt!;
    expect(k.demand().eta).toEqual({ stop: 'live', route: 'off' });
    const before = k.http.calls(ETA).length;
    k.presence.goOnline();
    expect(k.stop()!.refresh).toEqual({ phase: 'loading' });
    await k.settle();
    expect(k.clock.now()).toBeLessThan(retryAt);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    expect(k.http.calls(ETA).length).toBe(before + 1);
    // A route opened offline pauses its poll (core/live-demand routeEtaNeed) and polls when the connection returns.
    const routeId = k.index().visitsByLocation[k.stop()!.locationId]![0]!.routeId;
    k.presence.goOffline();
    k.actions.openRoute(routeId, { source: 'card' });
    expect(k.demand().eta).toEqual({ stop: 'off', route: 'paused' });
    await k.advance(120_000);
    expect(k.routeArrivals.poll?.arrivals).toBeNull();
    k.presence.goOnline();
    await k.settle();
    expect(k.routeArrivals.poll?.arrivals).not.toBeNull();
    expect(k.demand().eta.route).toBe('live');
    k.dispose();
  });

  it('the stop catalog failing to load stays failed until Retry, which loads it', async () => {
    const k = unloadedFixtureKernel();
    k.http.fail(/fixtures\/GetStop\.json$/, new Error('fixture GetStop: HTTP 503'));
    await expect(k.catalog.load()).rejects.toThrow(/GetStop/);
    expect(k.catalog.state.get()).toMatchObject({ status: 'failed', catalog: null });
    expect(k.places()).toBeNull();
    k.http.respond(/fixtures\/GetStop\.json$/, kernelFixtures().GetStop);
    await k.catalog.retry();
    expect(k.catalog.state.get()).toMatchObject({ status: 'ready', generation: 1 });
    k.actions.openStop(busiest(k).id);
    await k.settle();
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    k.dispose();
  });
});

/** The ETA feed answers again (the newest route wins). */
function kernelBack(k: Kernel) {
  k.http.respond(ETA, kernelFixtures().GetEstimateTime);
}
