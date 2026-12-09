// features/stop/controller (step 6.1): the open stop's session, headless, through its Deps with a scripted watch. bootstrap.ts and the L3
// kernel hold the same controller; the session over the real data core is tests/kernel-*.test.ts.
import { describe, expect, it } from 'vitest';
import { StopController, type StopControllerDeps } from '../src/features/stop/controller';
import type { ArrivalsResult, Place } from '../src/core/types';
import { VirtualClock } from '../src/sim';

type Handlers = Parameters<StopControllerDeps['watch']>[1];
const place = (id: string, ...locs: string[]): Place =>
  ({ id, name: id, lat: 25, lon: 121.5, locations: locs.map(l => ({ id: l, lat: 25, lon: 121.5 })) }) as unknown as Place;
const index = { visitsByLocation: { a1: [{ routeId: 'tpe:1' }], a2: [{ routeId: 'tpe:1' }, { routeId: 'tpe:2' }], b1: [] } } as never;
const result = (): ArrivalsResult =>
  ({ arrivals: [], sourceUpdatedAt: 1, fetchedAt: 1, provider: 'fixture', simulated: true, fromReuse: false }) as ArrivalsResult;

function setup() {
  const watches: { h: Handlers; log: string[] }[] = [];
  const renders: string[] = [];
  const c = new StopController({
    index: () => index,
    watch: (_request, h) => {
      const w = { h, log: [] as string[] };
      watches.push(w);
      return {
        retryAt: null,
        start: () => void w.log.push('start'),
        stop: () => void w.log.push('stop'),
        setPaused: p => void w.log.push(`paused:${p}`),
        refresh: () => 'started',
        retryNow: () => 'started',
      };
    },
    render: why => void renders.push(why),
    clock: new VirtualClock(),
  });
  return { c, watches, renders };
}

describe('StopController', () => {
  it('enters a stop on the frame’s side, else the side kept for the same stop, else the busiest', () => {
    const { c } = setup();
    expect(c.place).toBeNull();
    const a = place('A', 'a1', 'a2');
    expect(c.enter(a, null)).toEqual({ same: false, locationId: 'a2' });
    expect(c).toMatchObject({ place: a, selLoc: 'a2' });
    expect(c.enter(a, 'a1')).toEqual({ same: true, locationId: 'a1' });
    expect(c.enter(a, null)).toEqual({ same: true, locationId: 'a1' });
    expect(c.enter(place('B', 'b1'), null)).toEqual({ same: false, locationId: 'b1' });
  });

  it('drops Stop A’s arrivals when Stop B enters, and keeps them for the same stop', () => {
    const s = setup();
    const a = place('A', 'a1');
    s.c.enter(a, null);
    s.c.arrivals.start(a);
    s.watches[0]!.h.onResult(result(), { unchanged: false });
    expect(s.c.arrivals.result).not.toBeNull();
    s.c.enter(a, null);
    expect(s.c.arrivals.result).not.toBeNull();
    s.c.enter(place('B', 'b1'), null);
    expect(s.c.arrivals.result).toBeNull();
    expect(s.c.arrivals.refresh).toBeNull();
  });

  it('answers only for the mounted place', () => {
    const s = setup();
    const a = place('A', 'a1');
    s.c.enter(a, null);
    s.c.arrivals.start(a);
    s.c.enter(place('B', 'b1'), null); // B mounted, A's watch still answering
    s.watches[0]!.h.onResult(result(), { unchanged: false });
    expect(s.c.arrivals.result).toBeNull();
    expect(s.renders).toEqual([]);
  });

  it('selects another side of the open stop only', () => {
    const { c } = setup();
    expect(c.selectSide('a1')).toBe(false);
    expect(c.selLoc).toBeNull();
    c.enter(place('A', 'a1', 'a2'), 'a1');
    expect(c.selectSide('a1')).toBe(false);
    expect(c.selectSide('a2')).toBe(true);
    expect(c.selLoc).toBe('a2');
  });

  it('leaves a closing stop with its side and results, and releases everything', () => {
    const s = setup();
    const a = place('A', 'a1');
    s.c.enter(a, null);
    s.c.arrivals.start(a);
    s.watches[0]!.h.onResult(result(), { unchanged: false });
    s.c.leave();
    expect(s.watches[0]!.log).toEqual(['start', 'stop']);
    expect(s.c).toMatchObject({ place: null, selLoc: 'a1' });
    expect(s.c.arrivals.polling).toBe(false);
    expect(s.c.arrivals.result).not.toBeNull();
    s.c.release();
    expect(s.c).toMatchObject({ place: null, selLoc: null });
    expect(s.c.arrivals.result).toBeNull();
  });
});
