// services/sched-regions: the page asking the data core for regions: the pinned ones (favourites, open route or stop) in every ask, the
// view's (debounced, zoom-gated, capped), a deep link (bounded wait for the catalog to have its region, no listener left behind) and
// the re-ask after a worker restart.
import { describe, expect, it } from 'vitest';
import { REGION_LINK_WAIT_MS, REGION_VIEW_DEBOUNCE_MS, SchedRegions } from '../src/services/sched-regions';
import { MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';
import { manifest } from './fixtures/sched-regions';

const inAaa = { west: 120.1, south: 23.1, east: 120.2, north: 23.2 };
const inBbb = { west: 121.1, south: 24.5, east: 121.2, north: 24.6 };

function setup(
  o: { ensure?: (ids: string[]) => Promise<{ loaded: string[] }>; manifest?: () => Promise<unknown>; onSettled?: () => void } = {},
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
