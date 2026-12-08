// L3 kernel scenarios (step 4.8): opening a stop, its arrivals on the virtual clock, the ↻ button, and leaving it. The page's data core,
// catalog, arrivals service, router and stop session run headlessly over the `?fixture` files (tests/support/kernel.ts).
import { describe, expect, it } from 'vitest';
import type { Kernel } from '../src/app/kernel';
import type { Place } from '../src/core/types';
import { systemBackConsumable } from '../src/core/navigation';
import { ETA, fixtureKernel } from './support/kernel';

/** Places with at least two boarding sides, busiest first (by route visits). */
function busyPlaces(k: Kernel): Place[] {
  const visits = (p: Place) => p.locations.reduce((n, l) => n + (k.index().visitsByLocation[l.id]?.length ?? 0), 0);
  return [...k.places()!.places].filter(p => p.locations.length > 1).sort((a, b) => visits(b) - visits(a));
}
const busiestSide = (k: Kernel, p: Place) =>
  [...p.locations].sort((a, b) => (k.index().visitsByLocation[b.id]?.length ?? 0) - (k.index().visitsByLocation[a.id]?.length ?? 0))[0]!.id;

describe('L3: opening a stop', () => {
  it('opens on its busiest side, loads its arrivals through the data core and shows them with the source clock', async () => {
    const k = await fixtureKernel();
    const [p] = busyPlaces(k);
    expect(k.http.calls(ETA)).toHaveLength(0); // nothing polls on the free map
    k.actions.openStop(p!.id);
    expect(k.router.mounted).toBe('stop');
    expect(k.router.nav.stack.map(f => f.kind)).toEqual(['map']);
    expect(k.stop()).toMatchObject({ placeId: p!.id, locationId: busiestSide(k, p!), result: null, refresh: { phase: 'loading' } });
    expect(k.stop()!.status).toBe('正在更新到站時間…');
    await k.settle();
    const s = k.stop()!;
    expect(s.refresh).toEqual({ phase: 'ok' });
    expect(s.lastError).toBeNull();
    expect(s.result!.arrivals.length).toBeGreaterThan(0);
    expect(s.view.timed.length + s.view.statuses.length).toBeGreaterThan(0);
    expect(s.status).toMatch(/^已更新 · 資料時間 \d\d:\d\d/); // the fixture's clock is its receipt time
    expect(k.http.calls(ETA)).toHaveLength(1);
    expect(k.demand().eta).toEqual({ stop: 'live', route: 'off' });
    k.dispose();
  });

  it('polls again on the feed cadence, about 65 s after the source clock', async () => {
    const k = await fixtureKernel();
    k.actions.openStop(busyPlaces(k)[0]!.id);
    await k.settle();
    expect(k.http.calls(ETA)).toHaveLength(1);
    await k.advance(60_000);
    expect(k.http.calls(ETA)).toHaveLength(1);
    await k.advance(15_000);
    expect(k.http.calls(ETA)).toHaveLength(2);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    k.dispose();
  });

  it('↻ fetches without overlapping a request; inside the feed reuse window the answer is the recent download', async () => {
    const k = await fixtureKernel();
    k.actions.openStop(busyPlaces(k)[0]!.id);
    k.actions.refreshStop(); // the first poll is still in flight: no second request
    expect(k.stop()!.refresh).toEqual({ phase: 'loading' });
    await k.settle();
    expect(k.http.calls(ETA)).toHaveLength(1);
    k.actions.refreshStop();
    expect(k.stop()!.refresh).toEqual({ phase: 'loading' });
    await k.settle();
    expect(k.stop()!.refresh).toEqual({ phase: 'reused' });
    expect(k.stop()!.status).toMatch(/^使用近期取得的資料/);
    expect(k.http.calls(ETA)).toHaveLength(1);
    k.dispose();
  });

  it('a second stop never shows the first stop’s arrivals while its own first poll is in flight', async () => {
    const k = await fixtureKernel();
    const [a, b] = busyPlaces(k);
    k.actions.openStop(a!.id);
    await k.settle();
    expect(k.stop()!.result).not.toBeNull();
    k.http.hang(ETA); // B's first download never answers
    await k.advance(30_000); // past the gate's reuse window, so B downloads
    k.actions.openStop(b!.id);
    expect(k.router.nav.stack.map(f => f.kind)).toEqual(['map', 'stop']);
    expect(k.stop()).toMatchObject({ placeId: b!.id, result: null, lastError: null, refresh: { phase: 'loading' } });
    k.dispose();
  });

  it('opens a named side, and Back returns to the map, stops the watch and releases system Back', async () => {
    const k = await fixtureKernel();
    const p = busyPlaces(k)[0]!;
    const other = p.locations.find(l => l.id !== busiestSide(k, p))!.id;
    k.actions.openStop(p.id, other);
    await k.settle();
    expect(k.stop()!.locationId).toBe(other);
    expect(k.router.nav.current).toMatchObject({ kind: 'stop', locationId: other, tab: other });
    k.actions.back();
    expect(k.router.mounted).toBe('map');
    expect(k.stop()).toBeNull();
    expect(k.stopArrivals.polling).toBe(false);
    expect(k.demand().eta.stop).toBe('off');
    expect(systemBackConsumable({ screen: k.router.nav.current.kind, stackDepth: k.router.nav.stack.length })).toBe(false);
    const downloads = k.http.calls(ETA).length;
    await k.advance(5 * 60_000);
    expect(k.http.calls(ETA)).toHaveLength(downloads);
    k.dispose();
  });

  it('a stop frame for a place the catalog does not have redirects to the free map', async () => {
    const k = await fixtureKernel();
    const camera = { center: [121.5, 25.0] as [number, number], zoom: 14, pitch: 0, bearing: 0 };
    k.router.push({
      kind: 'stop',
      placeId: 'place:tpe:nowhere',
      locationId: null,
      camera,
      freeCamera: camera,
      detent: 'half',
      cardsScrollTop: 0,
      cardsScrollLeft: 0,
    });
    k.router.show(k.router.nav.current, 'navigate');
    expect(k.router.mounted).toBe('map');
    expect(k.router.nav).toEqual({ current: { kind: 'map', camera }, stack: [] });
    expect(k.stopArrivals.polling).toBe(false);
    k.dispose();
  });
});
