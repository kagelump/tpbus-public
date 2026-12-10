// services/sched-regions: the page asking the data core for regions: the view (debounced, zoom-gated), a deep link (bounded wait for
// the catalog to have its region) and the re-ask after a worker restart.
import { describe, expect, it } from 'vitest';
import { REGION_LINK_WAIT_MS, REGION_VIEW_DEBOUNCE_MS, SchedRegions } from '../src/services/sched-regions';
import { MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';
import { manifest } from './fixtures/sched-regions';

function setup(o: { ensure?: (ids: string[]) => Promise<{ loaded: string[] }>; manifest?: () => Promise<unknown> } = {}) {
  const clock = new VirtualClock(0);
  const asked: string[][] = [];
  let laid: string[] = [];
  const listeners = new Set<() => void>();
  const svc = new SchedRegions({
    manifest: o.manifest ?? (async () => manifest()),
    ensure: async ids => {
      asked.push(ids);
      return o.ensure ? o.ensure(ids) : { loaded: ids };
    },
    laid: () => laid,
    onCatalog: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    scheduler: clock,
    log: new MemoryLog(clock),
  });
  const adopt = (regions: string[]) => {
    laid = regions;
    for (const fn of [...listeners]) fn();
  };
  return { clock, svc, asked, adopt, listeners };
}

describe('SchedRegions', () => {
  it('asks for the regions in view once the map has rested, from zoom 8 up', async () => {
    const s = setup();
    s.svc.viewChanged({ west: 120.1, south: 23.1, east: 120.2, north: 23.2 }, 12);
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS / 2);
    s.svc.viewChanged({ west: 120.9, south: 24.0, east: 121.0, north: 24.3 }, 12); // moved again: the first is dropped
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toEqual([['aaa', 'bbb']]);
    s.svc.viewChanged({ west: 120, south: 23, east: 122, north: 25 }, 7);
    await s.clock.advanceAsync(REGION_VIEW_DEBOUNCE_MS);
    await flushMicrotasks();
    expect(s.asked).toHaveLength(1);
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

  it('a link to a city or a shared coach asks for nothing; a missing manifest is no regions', async () => {
    const s = setup();
    await s.svc.ensureForLink(['tpe:R1', 'thb:R9']);
    expect(s.asked).toEqual([]);
    const none = setup({ manifest: async () => null });
    expect(await none.svc.ensureForIds(['aaa:L1'])).toEqual([]);
    expect(none.asked).toEqual([]);
  });

  it('asks again for the last regions when the catalog in use lacks them (a restarted worker)', async () => {
    const s = setup();
    await s.svc.ensureForIds(['aaa:L1', 'bbb:L1']);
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
  });
});
