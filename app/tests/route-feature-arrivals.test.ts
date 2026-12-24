import { describe, expect, it } from 'vitest';
import {
  ROUTE_LIST_IDLE_MS,
  ROUTE_PROGRAMMATIC_SCROLL_MS,
  RouteArrivalsController,
  type ArrivalPoller,
  type ArrivalRefresh,
  type RouteArrivalsDeps,
} from '../src/features/route/arrivals';
import { buildRouteDetail, type RouteDetail } from '../src/core/route-detail';
import type { RouteFrame } from '../src/core/navigation';
import type { ArrivalsResult, ArrivalScope, Direction, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';
import { VirtualClock } from '../src/sim/virtual-clock';

// An R29-shaped route (route-loop.test): direction 0 runs A → B → T, and the loop L1 → L2 after T is listed at the start of direction 1,
// so a poll of direction 0 asks for the loop alongside.
const NAMES: Record<string, string> = { A: '起點', B: '中途', T: '終點', L1: '甲', L2: '乙', T2: '終點', B2: '中途', A2: '起點' };
const loc = (id: string, eastM: number, northM: number): StopLocation => ({
  id,
  name: NAMES[id]!,
  address: '',
  lat: 25 + northM / 111_195,
  lon: 121.5 + eastM / 100_779,
  bearing: '',
});
const visits = (direction: Direction, ids: string[]): RouteVisit[] =>
  ids.map((id, seq) => ({ routeId: 'tpe:R1', stopId: `tpe:S${direction}-${seq}`, direction, seq, locationId: id, name: NAMES[id]! }));
function r29(): StaticIndex {
  const locations = Object.fromEntries(
    [
      loc('A', 1000, 0),
      loc('B', 500, 0),
      loc('T', 0, 0),
      loc('L1', -50, -200),
      loc('L2', -300, -400),
      loc('T2', 100, 10),
      loc('B2', 500, 10),
      loc('A2', 1000, 10),
    ].map(l => [l.id, l]),
  );
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '紅29', departure: 'A', destination: 'T', operator: '' } },
    visitsByLocation: {},
    sequences: { 'tpe:R1:0': visits(0, ['A', 'B', 'T']), 'tpe:R1:1': visits(1, ['L1', 'L2', 'T2', 'B2', 'A2']) },
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}
const t0 = Date.UTC(2026, 11, 7, 4);
const reply = (direction: Direction, stopId: string, locationId: string, etaSeconds: number): ArrivalsResult =>
  ({
    provider: 'p',
    simulated: false,
    sourceUpdatedAt: t0,
    fetchedAt: t0,
    arrivals: [{ routeId: 'tpe:R1', direction, stopId, locationId, status: 'eta', etaSeconds }],
  }) as unknown as ArrivalsResult;
const frame = (direction: Direction = 0): RouteFrame => ({ kind: 'route', routeId: 'tpe:R1', direction }) as RouteFrame;

/** A poll loop that only records what it is asked and lets the test answer. */
class FakePoller implements ArrivalPoller {
  retryAt: number | null = null;
  log: string[] = [];
  refreshAnswer: ArrivalRefresh = 'started';
  constructor(
    readonly fetch: () => Promise<ArrivalsResult>,
    readonly onResult: (r: ArrivalsResult) => void,
    readonly onError: (e: unknown, meta: { retryAt: number }) => void,
    readonly onState: (s: { phase: string }) => void,
  ) {}
  setPaused(paused: boolean) {
    this.log.push(`paused:${paused}`);
  }
  start() {
    this.log.push('start');
  }
  stop() {
    this.log.push('stop');
  }
  refresh(): ArrivalRefresh {
    this.log.push('refresh');
    return this.refreshAnswer;
  }
  retryNow(): ArrivalRefresh {
    this.log.push('retryNow');
    return 'started';
  }
  /** Run one poll as the real loop does: fetch, then the result. */
  async poll() {
    this.onState({ phase: 'loading' });
    this.onResult(await this.fetch());
  }
}

function setup(o: { online?: boolean; geometryOnly?: boolean; canRepaint?: boolean } = {}) {
  const clock = new VirtualClock(t0);
  let index = r29();
  let current: RouteFrame | null = frame();
  let online = o.online ?? true;
  let input = false;
  const calls: string[] = [];
  const pollers: FakePoller[] = [];
  const pollerScopes: ArrivalScope[] = [];
  const fetches: { ids: string[]; scope: ArrivalScope }[] = [];
  let loopFails = false;
  const deps: RouteArrivalsDeps = {
    index: () => index,
    frame: () => current,
    geometryOnly: o.geometryOnly ?? false,
    online: () => online,
    fetch: async (ids, scope) => {
      fetches.push({ ids, scope });
      if (scope.direction === 1) {
        if (loopFails) throw new Error('loop down');
        return reply(1, 'tpe:S1-1', 'L2', 300);
      }
      return reply(0, 'tpe:S0-1', 'B', 120);
    },
    poller: (fetch, scope, onResult, onError, onState) => {
      const p = new FakePoller(fetch, onResult, onError, onState);
      pollerScopes.push(scope);
      pollers.push(p);
      return p;
    },
    refreshHighlight: () => calls.push('highlight'),
    updateArrivalCamera: () => calls.push('camera'),
    canRepaint: () => o.canRepaint ?? true,
    inputActive: () => input,
    render: () => calls.push('render'),
    clock,
    scheduler: clock,
  };
  const ctl = new RouteArrivalsController(deps);
  const detail = (): RouteDetail => buildRouteDetail(index, 'tpe:R1')!;
  return {
    ctl,
    clock,
    calls,
    pollers,
    pollerScopes,
    fetches,
    detail,
    setFrame: (f: RouteFrame | null) => (current = f),
    setIndex: (i: StaticIndex) => (index = i),
    setOnline: (v: boolean) => (online = v),
    setInput: (v: boolean) => (input = v),
    failLoop: () => (loopFails = true),
  };
}

describe('RouteArrivalsController: the poll', () => {
  it('starts one poll per route and direction: paused while offline, then started; the same frame again is a no-op', () => {
    const t = setup({ online: false });
    t.ctl.start(frame(), t.detail());
    expect(t.pollers).toHaveLength(1);
    expect(t.pollers[0]!.log).toEqual(['paused:true', 'start']);
    expect(t.ctl.current(frame())).toMatchObject({ routeId: 'tpe:R1', direction: 0, arrivals: null, phase: 'loading' });
    t.ctl.start(frame(), t.detail());
    expect(t.pollers).toHaveLength(1);
    // Another direction replaces it, stopping the old loop first.
    t.ctl.start(frame(1), t.detail());
    expect(t.pollers).toHaveLength(2);
    expect(t.pollers[0]!.log.at(-1)).toBe('stop');
    expect(t.ctl.current(frame(0))).toBeNull();
    expect(t.ctl.current(frame(1))?.poller).toBe(t.pollers[1]);
    // Each watch carries its route's own scope, which dates a result with no rows by the route's city.
    expect(t.pollerScopes).toEqual([
      { routeId: 'tpe:R1', direction: 0 },
      { routeId: 'tpe:R1', direction: 1 },
    ]);
  });

  it('the geometry-only fixture and a route with no located stop stop the old poll and start none', () => {
    for (const empty of [true, false]) {
      const t = setup({ geometryOnly: !empty });
      t.ctl.start(frame(1), t.detail());
      const d = t.detail();
      const detail = empty ? { ...d, directions: [{ ...d.directions[0], stops: [] }, d.directions[1]] } : d;
      t.ctl.start(frame(0), detail as RouteDetail);
      if (!empty)
        expect(t.pollers).toHaveLength(0); // geometry only: never polled at all
      else {
        expect(t.pollers[0]!.log.at(-1)).toBe('stop');
        expect(t.pollers).toHaveLength(1);
      }
      expect(t.ctl.poll).toBeNull();
    }
  });

  it('a result sets the arrivals, then the highlight, the arrival camera and the repaint run in that order', async () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    await t.pollers[0]!.poll();
    const poll = t.ctl.current(frame())!;
    expect(poll.phase).toBeUndefined();
    expect(poll.retryAt).toBeNull();
    expect(poll.arrivals?.byOccurrence[1]).toMatchObject({ status: 'eta', etaSeconds: 120 });
    expect(poll.arrivals?.loopByOccurrence?.[1]).toMatchObject({ status: 'eta', etaSeconds: 300 });
    expect(t.calls).toEqual(['highlight', 'camera', 'render']);
    // The main and the loop requests go out together.
    expect(t.fetches.map(f => f.scope.direction)).toEqual([0, 1]);
  });

  it('a failed loop request keeps the previous loop rows and says so', async () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    await t.pollers[0]!.poll();
    const first = t.ctl.current(frame())!.arrivals!;
    t.failLoop();
    await t.pollers[0]!.poll();
    const second = t.ctl.current(frame())!.arrivals!;
    expect(second.loopFailed).toBe(true);
    expect(second.loopByOccurrence).toEqual(first.loopByOccurrence);
  });

  it('an error shows the retry countdown; the next attempt shows loading, or beside kept arrivals that it is retrying', async () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    const p = t.pollers[0]!;
    p.onState({ phase: 'loading' }); // the first attempt: already loading, nothing to repaint
    expect(t.calls).toEqual([]);
    p.onError(new Error('down'), { retryAt: t0 + 30_000 });
    expect(t.ctl.current(frame())).toMatchObject({ phase: 'error', retryAt: t0 + 30_000 });
    expect(t.calls).toEqual(['render']);
    p.onState({ phase: 'loading' });
    expect(t.ctl.current(frame())).toMatchObject({ phase: 'loading', retryAt: null });
    expect(t.calls).toEqual(['render', 'render']);
    await p.poll();
    p.onError(new Error('down'), { retryAt: t0 + 60_000 });
    t.calls.length = 0;
    p.onState({ phase: 'loading' }); // arrivals are on screen: they stay, under a note
    expect(t.ctl.current(frame())).toMatchObject({ phase: 'retrying', retryAt: null });
    expect(t.calls).toEqual(['render']);
  });

  it('a replaced poll, another frame or a new index is not current: its answers are dropped', async () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    const old = t.pollers[0]!;
    t.ctl.stop();
    t.ctl.start(frame(), t.detail());
    await old.poll();
    old.onError(new Error('late'), { retryAt: 1 });
    expect(t.calls).toEqual([]);
    expect(t.ctl.current(frame())?.arrivals).toBeNull();
    // The frame moved on to the other direction: the poll's answers no longer apply.
    t.setFrame(frame(1));
    await t.pollers[1]!.poll();
    expect(t.calls).toEqual([]);
    // A new index makes the poll stale, and the same frame starts a fresh one.
    t.setFrame(frame());
    t.setIndex(r29());
    expect(t.ctl.current(frame())).toBeNull();
    t.ctl.start(frame(), t.detail());
    expect(t.pollers).toHaveLength(3);
  });

  it('retry: nothing offline or with no current poll; one pressed again too soon leaves the note as it is', () => {
    const t = setup();
    t.ctl.retry();
    t.ctl.start(frame(), t.detail());
    const p = t.pollers[0]!;
    t.setOnline(false);
    t.ctl.retry();
    expect(p.log).not.toContain('refresh');
    t.setOnline(true);
    t.ctl.retry();
    expect(p.log.at(-1)).toBe('refresh');
    expect(t.calls).toEqual([]); // started: the poller's own state callbacks paint
    p.refreshAnswer = 'backoff';
    t.ctl.retry();
    expect(t.calls).toEqual([]);
  });

  it('a connection change pauses or resumes the poll, retrying at once when back online', () => {
    const t = setup();
    t.ctl.connection(true); // no poll: nothing to do
    t.ctl.start(frame(), t.detail());
    const p = t.pollers[0]!;
    t.ctl.connection(false);
    t.ctl.connection(true);
    expect(p.log.slice(2)).toEqual(['paused:true', 'paused:false', 'retryNow']);
  });
});

describe('RouteArrivalsController: the list-idle repaint', () => {
  it('defers a repaint while the list is busy and runs it once the list has been idle for ROUTE_LIST_IDLE_MS', () => {
    const t = setup();
    t.ctl.noteListActivity();
    expect(t.ctl.listBusy()).toBe(true);
    t.ctl.repaint();
    expect(t.calls).toEqual([]);
    t.clock.advance(ROUTE_LIST_IDLE_MS - 1);
    t.ctl.noteListActivity(); // more scrolling re-arms the window
    t.clock.advance(ROUTE_LIST_IDLE_MS - 1);
    expect(t.calls).toEqual([]);
    t.clock.advance(1);
    expect(t.ctl.listBusy()).toBe(false);
    expect(t.calls).toEqual(['render']);
    // Idle with nothing deferred: the timer repaints nothing.
    t.ctl.noteListActivity();
    t.clock.advance(ROUTE_LIST_IDLE_MS);
    expect(t.calls).toEqual(['render']);
  });

  it('a finger defers the repaint too; a sheet frame flushes it once the finger and the list are both still', () => {
    const t = setup();
    t.setInput(true);
    t.ctl.repaint();
    t.ctl.flushPending();
    expect(t.calls).toEqual([]);
    t.setInput(false);
    t.ctl.noteListActivity();
    t.ctl.flushPending();
    expect(t.calls).toEqual([]);
    t.clock.advance(ROUTE_LIST_IDLE_MS);
    expect(t.calls).toEqual(['render']);
    t.ctl.flushPending(); // nothing pending any more
    expect(t.calls).toEqual(['render']);
  });

  it('nothing repaints, and nothing is deferred, while a repaint cannot run (not mounted, hidden, card motion)', () => {
    const t = setup({ canRepaint: false });
    t.ctl.noteListActivity();
    t.ctl.repaint();
    t.clock.advance(ROUTE_LIST_IDLE_MS);
    expect(t.calls).toEqual([]);
  });

  it('stopping the poll drops a deferred repaint but keeps the list busy', () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    t.ctl.noteListActivity();
    t.ctl.repaint();
    t.ctl.stop();
    expect(t.ctl.listBusy()).toBe(true);
    t.clock.advance(ROUTE_LIST_IDLE_MS);
    expect(t.calls).toEqual([]);
  });

  it('back from a pause, the old times say new ones are coming; an ordinary refresh changes nothing', async () => {
    const t = setup();
    t.ctl.start(frame(), t.detail());
    const [p] = t.pollers;
    await p!.poll();
    t.calls.length = 0;
    t.clock.advance(20_000);
    p!.onState({ phase: 'loading' });
    expect(t.ctl.poll!.phase).toBeUndefined();
    expect(t.calls).toEqual([]);
    t.clock.advance(10 * 60_000); // the phone was locked
    p!.onState({ phase: 'loading' });
    expect(t.ctl.poll!.phase).toBe('refreshing');
    expect(t.calls).toEqual(['render']);
    p!.onResult(await p!.fetch());
    expect(t.ctl.poll!.phase).toBeUndefined();
  });

  it('a scroll within ROUTE_PROGRAMMATIC_SCROLL_MS of a programmatic scroll is not the person’s', () => {
    const t = setup();
    t.ctl.noteProgrammaticScroll();
    t.ctl.noteListScroll();
    expect(t.ctl.listBusy()).toBe(false);
    t.clock.advance(ROUTE_PROGRAMMATIC_SCROLL_MS);
    t.ctl.noteListScroll(); // exactly at the end of the window: still the app's
    expect(t.ctl.listBusy()).toBe(false);
    t.clock.advance(1);
    t.ctl.noteListScroll();
    expect(t.ctl.listBusy()).toBe(true);
  });
});
