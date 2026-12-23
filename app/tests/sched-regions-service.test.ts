// services/sched-regions: the page asking the data core for regions: the pinned ones (favourites, open route or stop) in every ask, the
// view's (debounced, zoom-gated, capped), a deep link (bounded wait for the catalog to have its region, no listener left behind) and
// the re-ask after a worker restart.
import { describe, expect, it } from 'vitest';
import {
  REGION_LINK_WAIT_MS,
  REGION_RETRY_MIN_MS,
  REGION_RETRY_SHOWN_MS,
  REGION_VIEW_DEBOUNCE_MS,
  SchedRegions,
} from '../src/services/sched-regions';
import { MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';
import { manifest } from './fixtures/sched-regions';

const inAaa = { west: 120.1, south: 23.1, east: 120.2, north: 23.2 };
const inBbb = { west: 121.1, south: 24.5, east: 121.2, north: 24.6 };

function setup(
  o: {
    ensure?: (ids: string[]) => Promise<{ loaded: string[]; none?: boolean }>;
    manifest?: () => Promise<unknown>;
    onSettled?: () => void;
    onArriving?: () => void;
  } = {},
) {
  const clock = new VirtualClock(0);
  const asked: string[][] = [];
  let laid: string[] = [];
  const pinned: string[] = [];
  const listeners = new Set<() => void>();
  const svc = new SchedRegions({
    manifest: o.manifest ?? (async () => manifest()),
    ensure: async ids => {
      asked.push(ids);
      return o.ensure ? o.ensure(ids) : { loaded: ids };
    },
    laid: () => laid,
    pinnedIds: () => pinned,
    onCatalog: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    scheduler: clock,
    log: new MemoryLog(clock),
    onSettled: o.onSettled,
    onArriving: o.onArriving,
  });
  const adopt = (regions: string[]) => {
    laid = regions;
    for (const fn of [...listeners]) fn();
  };
  const rest = async (b: typeof inAaa, zoom = 12) => {
    svc.viewChanged(b, zoom);
    await clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
  };
  return { clock, svc, asked, adopt, listeners, pinned, rest };
}

describe('SchedRegions', () => {
  it('asks for the regions in view once the map has rested, from zoom 8 up', async () => {
    const s = setup();
    s.svc.viewChanged(inBbb, 12);
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS / 2);
    await s.rest(inAaa); // moved again: the first is dropped
    expect(s.asked).toEqual([['aaa']]);
    await s.rest({ west: 120, south: 23, east: 122, north: 25 }, 7);
    expect(s.asked).toHaveLength(1);
  });

  it('asks for the region under the centre when the bounds are still those of the place the map came from', async () => {
    const s = setup();
    s.svc.viewChanged(inAaa, 12, [121.15, 24.55]); // the web map: a move's end is heard before its bounds
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toEqual([['bbb']]);
  });

  it('asks for the regions around the place the sheet ranks from, with the map elsewhere', async () => {
    const s = setup();
    await s.rest(inAaa);
    s.adopt(['aaa']);
    expect(s.svc.arriving).toBe(false);
    s.svc.near({ lat: 24.55, lon: 121.15 });
    expect(s.svc.arrivingNear).toBe(true);
    expect(s.svc.arriving).toBe(true); // at once: the sheet that is painting says loading, not that there are none
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toEqual([['aaa'], ['bbb', 'aaa']]);
    s.adopt(['aaa', 'bbb']);
    s.svc.near({ lat: 24.56, lon: 121.15 }); // laid: nothing to ask
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    expect([s.asked.length, s.svc.arriving]).toEqual([2, false]);
    s.svc.near(null);
    await s.rest(inAaa);
    expect(s.asked[2]).toEqual(['aaa']);
  });

  it('a new place in a region that did not load leaves it to the retry', async () => {
    const s = setup({ ensure: async () => ({ loaded: [] }) });
    await s.rest(inAaa);
    s.svc.near({ lat: 23.15, lon: 120.15 });
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toHaveLength(1);
    expect(s.svc.arriving).toBe(false);
    await s.rest(inBbb); // nor does a pan elsewhere ask for it again
    expect(s.asked[1]).toEqual(['bbb']);
  });

  it('is loading while an ask for a region not yet laid is in flight, and says when none is any more', async () => {
    const answers: Array<(v: { loaded: string[] }) => void> = [];
    let settled = 0;
    const s = setup({ ensure: () => new Promise(r => answers.push(r)), onSettled: () => void settled++ });
    expect(s.svc.loading).toBe(false);
    await s.rest(inAaa);
    expect(s.svc.loading).toBe(true);
    s.adopt(['aaa']); // laid already (the index came first): nothing left to wait for
    expect(s.svc.loading).toBe(false);
    s.adopt([]);
    await s.rest(inAaa);
    expect(s.svc.loading).toBe(true);
    answers.shift()!({ loaded: ['aaa'] });
    await flushMicrotasks();
    expect(settled).toBe(0); // one ask still out
    answers.shift()!({ loaded: ['aaa'] });
    await flushMicrotasks();
    expect(s.svc.loading).toBe(false);
    expect(settled).toBe(1);
  });

  it('says stops may arrive from boot until the first ask is answered, then whenever the view rests over a region not laid', async () => {
    const answers: Array<(v: { loaded: string[] }) => void> = [];
    let settled = 0,
      arriving = 0;
    const s = setup({
      ensure: () => new Promise(r => answers.push(r)),
      onSettled: () => void settled++,
      onArriving: () => void arriving++,
    });
    expect(s.svc.arriving).toBe(true); // nothing asked yet
    await s.svc.refresh(); // names no region: nothing is on its way
    expect([s.svc.arriving, settled]).toEqual([false, 1]);
    s.svc.viewChanged(inAaa, 12); // waiting out the debounce already counts
    expect([s.svc.arriving, arriving]).toEqual([true, 1]);
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.svc.arriving).toBe(true);
    s.adopt(['aaa']);
    answers.shift()!({ loaded: ['aaa'] });
    await flushMicrotasks();
    expect([s.svc.arriving, settled]).toEqual([false, 2]);
    s.svc.viewChanged(inAaa, 13); // laid already
    expect([s.svc.arriving, arriving]).toEqual([false, 2]); // the rest and the ask
  });

  it('says stops are arriving when the ask goes out, if the manifest could not be read before', async () => {
    let online = false,
      arriving = 0;
    const s = setup({
      manifest: async () => (online ? manifest() : Promise.reject(new Error('offline'))),
      onArriving: () => void arriving++,
    });
    await s.rest(inBbb);
    online = true;
    arriving = 0;
    await s.rest(inAaa);
    expect([s.asked, arriving]).toEqual([[['aaa']], 1]);
  });

  it('a region that did not load: says so for places in it, retries with a growing wait, and stops once it loads', async () => {
    let up = false,
      settled = 0;
    const s = setup({ ensure: async ids => ({ loaded: up ? ids : [] }), onSettled: () => void settled++ });
    const inside = { lat: 23.15, lon: 120.15 };
    await s.rest(inAaa);
    expect([s.svc.failedAt(inside), s.svc.arriving, settled]).toEqual([true, false, 1]);
    expect(s.svc.failedAt({ lat: 24.55, lon: 121.15 })).toBe(false); // another region
    const asks: number[] = [];
    for (let i = 0; i < 7; i++) {
      await s.clock.advanceAsync(REGION_RETRY_MIN_MS);
      await flushMicrotasks();
      asks.push(s.asked.length);
    }
    expect(asks).toEqual([2, 2, 3, 3, 3, 3, 4]); // after 5, 10 and 20 s more
    up = true;
    const tried = s.svc.retry(); // the rider, or the connection back
    expect(s.svc.arriving).toBe(true); // shown as running, however fast the answer
    await flushMicrotasks();
    s.adopt(['aaa']);
    expect(s.svc.arriving).toBe(true);
    await s.clock.advanceAsync(REGION_RETRY_SHOWN_MS);
    await tried;
    expect([s.svc.failedAt(inside), s.svc.arriving]).toEqual([false, false]);
    const n = s.asked.length;
    await s.clock.advanceAsync(3_600_000);
    await s.svc.retry();
    expect(s.asked).toHaveLength(n);
  });

  it('asks for other regions neither put a retry off nor lengthen its wait', async () => {
    const s = setup({ ensure: async ids => ({ loaded: ids.filter(id => id !== 'aaa') }) });
    await s.rest(inAaa);
    for (let i = 0; i < 4; i++) {
      await s.clock.advanceAsync(1000);
      await s.rest(inBbb);
    }
    expect(s.asked.filter(ids => ids.includes('aaa'))).toHaveLength(2); // the view's, and the retry 5 s later
  });

  it('data with no regions (the fixture) has none missing', async () => {
    const s = setup({ ensure: async () => ({ loaded: [], none: true }) });
    await s.rest(inAaa);
    await s.clock.advanceAsync(3_600_000);
    expect([s.asked.length, s.svc.failedAt({ lat: 23.15, lon: 120.15 })]).toEqual([1, false]);
  });

  it('retries a manifest that could not be read, and says stops may be missing anywhere in Taiwan meanwhile', async () => {
    let online = false;
    const s = setup({ manifest: async () => (online ? manifest() : Promise.reject(new Error('offline'))) });
    await s.rest(inAaa);
    expect([s.svc.failedAt({ lat: 23.15, lon: 120.15 }), s.svc.failedAt({ lat: 35.68, lon: 139.76 })]).toEqual([true, false]);
    online = true;
    await s.clock.advanceAsync(REGION_RETRY_MIN_MS);
    await flushMicrotasks();
    expect(s.asked).toEqual([['aaa']]);
    s.adopt(['aaa']);
    expect(s.svc.failedAt({ lat: 23.15, lon: 120.15 })).toBe(false);

    // Read again with no region in view: whoever said stops may be missing is told at once.
    let settled = 0;
    online = false;
    const sea = setup({
      manifest: async () => (online ? manifest() : Promise.reject(new Error('offline'))),
      onSettled: () => void settled++,
    });
    await sea.svc.refresh();
    online = true;
    settled = 0;
    await sea.clock.advanceAsync(REGION_RETRY_MIN_MS);
    await flushMicrotasks();
    expect([settled, sea.svc.arriving]).toEqual([1, false]);
  });

  it('before the map reports its bounds, asks for the region under the centre', async () => {
    const s = setup();
    s.svc.viewChanged(null, 15.5, [120.15, 23.15]);
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toEqual([['aaa']]);
  });

  it('stops saying stops may arrive once an ask or the manifest failed', async () => {
    const s = setup({ ensure: async () => Promise.reject(new Error('offline')) });
    await s.rest(inAaa);
    expect(s.svc.arriving).toBe(false);
    const none = setup({ manifest: async () => Promise.reject(new Error('offline')) });
    await none.rest(inAaa);
    expect(none.svc.arriving).toBe(false);
  });

  it('names the pinned regions (a favourite, the open route) in every ask, so panning away never drops them', async () => {
    const s = setup();
    s.pinned.push('aaa:L1', 'tpe:L1');
    await s.rest(inBbb);
    expect(s.asked.at(-1)).toEqual(['aaa', 'bbb']);
    s.pinned.splice(0, 2, 'thb:R9'); // a coach route open: its region by the manifest's shared map
    await s.rest(inAaa);
    expect(s.asked.at(-1)).toEqual(['bbb', 'aaa']);
  });

  it('a deep link waits for its region to reach the catalog, and no longer than the bound', async () => {
    const s = setup();
    let done = false;
    void s.svc.ensureForLink(['place:aaa:L1']).then(() => (done = true));
    await flushMicrotasks();
    expect(s.asked).toEqual([['aaa']]);
    expect(done).toBe(false);
    s.adopt(['aaa']);
    await flushMicrotasks();
    expect(done).toBe(true);
    expect(s.listeners.size).toBe(0);

    const slow = setup({ ensure: () => new Promise(() => {}) });
    let gaveUp = false;
    void slow.svc.ensureForLink(['aaa:R1']).then(() => (gaveUp = true));
    await slow.clock.advanceAsync(REGION_LINK_WAIT_MS);
    await flushMicrotasks();
    expect(gaveUp).toBe(true);
  });

  it('a link whose ask answers after the bound leaves no catalog listener behind', async () => {
    let answer!: (r: { loaded: string[] }) => void;
    const s = setup({ ensure: () => new Promise(r => (answer = r)) });
    const link = s.svc.ensureForLink(['thb:R9']);
    await flushMicrotasks();
    expect(s.asked).toEqual([['bbb']]);
    await s.clock.advanceAsync(REGION_LINK_WAIT_MS);
    await link;
    answer({ loaded: ['bbb'] });
    await flushMicrotasks();
    expect(s.listeners.size).toBe(0);
  });

  it('a link to a city id asks for nothing; a missing manifest is no regions', async () => {
    const s = setup();
    await s.svc.ensureForLink(['tpe:R1', 'thb:R404']);
    expect(s.asked).toEqual([]);
    const none = setup({ manifest: async () => null });
    none.pinned.push('aaa:L1');
    await none.svc.refresh();
    expect(none.asked).toEqual([]);
  });

  it('asks again for the last regions when the catalog in use lacks them (a restarted worker), also after a failed ask', async () => {
    const s = setup();
    s.pinned.push('aaa:L1', 'bbb:L1');
    await s.svc.refresh();
    s.adopt(['aaa', 'bbb']);
    s.svc.catalogChanged();
    expect(s.asked).toHaveLength(1);
    s.adopt([]);
    s.svc.catalogChanged();
    await flushMicrotasks();
    expect(s.asked).toEqual([
      ['aaa', 'bbb'],
      ['aaa', 'bbb'],
    ]);

    let fail = true;
    const f = setup({ ensure: async ids => (fail ? Promise.reject(new Error('timed out')) : { loaded: ids }) });
    f.pinned.push('aaa:L1');
    expect(await f.svc.refresh()).toEqual({ loaded: [] });
    fail = false;
    f.svc.catalogChanged();
    await flushMicrotasks();
    expect(f.asked).toEqual([['aaa'], ['aaa']]);
  });
});
