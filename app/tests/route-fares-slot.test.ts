// @vitest-environment happy-dom
// features/route/fares-slot.ts + features/route/fares.ts: nothing loads until "Route info" opens; then the city's fare feed is fetched
// once and the hidden placeholder filled; a failed download is asked again on the next open; fares off removes the placeholder.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SectionFareData } from '../src/core/fares/section-fare';
import type { RouteDetail } from '../src/core/route-detail';
import * as chunk from '../src/features/route/fares';
import { routeFaresSlot } from '../src/features/route/fares-slot';

const detail = {
  routeId: 'tpe:R1',
  fare: null,
  directions: [
    { direction: 0, available: true, stops: [{ occurrence: 0, stopId: 'tpe:S1', name: 'A' }] },
    { direction: 1, available: false, stops: [] },
  ],
} as unknown as RouteDetail;
const FEED: SectionFareData = {
  authority: 'tpe',
  source: { name: 'tpe' },
  routes: {
    'tpe:R1': { routeId: 'tpe:R1', branches: [{ branchId: 'tpe:P1', free: false, prices: { adult: { cash: 15, card: 15 } }, zones: [] }] },
  },
};
const index = () => ({ routes: { 'tpe:R1': { fareNotes: ['一段票'] } } }) as never;
const sheet = (open = false) => {
  document.body.innerHTML = `<details data-route-info ${open ? 'open' : ''}><summary>i</summary><div class="rd-fares" data-route-fares="0" hidden></div></details>`;
  return document.body;
};
const flush = () => new Promise(r => setTimeout(r, 0));
const openInfo = async (scope: ParentNode) => {
  const info = scope.querySelector('details')!;
  info.open = true;
  info.dispatchEvent(new Event('toggle'));
  await flush();
  await flush();
};

afterEach(() => chunk.resetFareFeeds());

describe('routeFaresSlot', () => {
  it('loads nothing until Route info opens, then fills the rows from one download', async () => {
    const fetchFeed = vi.fn(async () => FEED);
    const importChunk = vi.fn(async () => chunk);
    const hook = routeFaresSlot({ index, lang: () => 'en', hosts: { tpe: 'h/tpe', ntpc: 'h/ntpc' }, fetchFeed }, importChunk);
    const scope = sheet();
    hook(scope, detail);
    await flush();
    expect(importChunk).not.toHaveBeenCalled();
    expect(fetchFeed).not.toHaveBeenCalled();
    await openInfo(scope);
    const el = scope.querySelector<HTMLElement>('[data-route-fares]')!;
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain('1-section fare · NT$15 (adult)');
    expect(fetchFeed).toHaveBeenCalledWith('h/tpe', 'tpe');
    // A re-render that keeps the section open fills it again from the same download.
    const again = sheet(true);
    hook(again, detail);
    await flush();
    await flush();
    expect(again.querySelector('[data-route-fares]')!.textContent).toContain('NT$15');
    expect(fetchFeed).toHaveBeenCalledTimes(1);
  });

  it('stays hidden after a failed download and asks again on the next open', async () => {
    const fetchFeed = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(FEED);
    const hook = routeFaresSlot({ index, lang: () => 'zh-Hant', hosts: { tpe: 'h', ntpc: 'h' }, fetchFeed }, async () => chunk);
    const scope = sheet();
    hook(scope, detail);
    await openInfo(scope);
    const el = scope.querySelector<HTMLElement>('[data-route-fares]')!;
    expect(el.hidden).toBe(true);
    scope.querySelector('details')!.open = false;
    await openInfo(scope);
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain('一段票');
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it('fills a re-render made during the download from the same download, and a New Taipei route from its own feed', async () => {
    let resolve!: (f: SectionFareData) => void;
    const fetchFeed = vi.fn(() => new Promise<SectionFareData>(r => (resolve = r)));
    const ntpc = { ...detail, routeId: 'ntpc:R1' } as RouteDetail;
    const feed: SectionFareData = { ...FEED, authority: 'ntpc', routes: { 'ntpc:R1': { ...FEED.routes['tpe:R1']!, routeId: 'ntpc:R1' } } };
    const idx = () => ({ routes: { 'ntpc:R1': { fareNotes: ['一段票'] } } }) as never;
    const hook = routeFaresSlot({ index: idx, lang: () => 'en', hosts: { tpe: 'h/tpe', ntpc: 'h/ntpc' }, fetchFeed }, async () => chunk);
    const first = sheet(true);
    hook(first, ntpc);
    await flush();
    const old = first.querySelector<HTMLElement>('[data-route-fares]')!;
    const again = sheet(true); // the sheet re-renders while the feed downloads
    hook(again, ntpc);
    await flush();
    resolve(feed);
    await flush();
    await flush();
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect(fetchFeed).toHaveBeenCalledWith('h/ntpc', 'ntpc');
    expect(old.hidden).toBe(true);
    expect(again.querySelector<HTMLElement>('[data-route-fares]')!.hidden).toBe(false);
  });

  it('waits a minute after a failed download before re-renders ask again; opening asks at once', async () => {
    let t = 0;
    const fetchFeed = vi.fn().mockRejectedValue(new Error('offline'));
    const hook = routeFaresSlot(
      { index, lang: () => 'en', hosts: { tpe: 'h', ntpc: 'h' }, fetchFeed },
      async () => chunk,
      () => t,
    );
    hook(sheet(true), detail);
    await flush();
    await flush();
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    t = 30_000;
    hook(sheet(true), detail);
    await flush();
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    t = 61_000;
    hook(sheet(true), detail);
    await flush();
    await flush();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
    t = 62_000;
    const scope = sheet();
    hook(scope, detail);
    await openInfo(scope);
    expect(fetchFeed).toHaveBeenCalledTimes(3);
  });

  it('removes the placeholder where fares are off', () => {
    const scope = sheet(true);
    routeFaresSlot(null)(scope, detail);
    expect(scope.querySelector('[data-route-fares]')).toBeNull();
  });
});
