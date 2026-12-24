// @vitest-environment happy-dom
// features/plan/telemetry and the picker's searches: plan_ended once per planner visit, trip_ended once per active trip, search_ended
// (mode plan_place) once per search in the start/destination box. Every event passes the catalog (cleanEvent).
import { describe, expect, it } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { cleanEvent } from '../src/analytics/catalog';
import { store } from '../src/core/store';
import type { TripState } from '../src/core/trip/trip';
import type { PlanView } from '../src/features/plan/controller';
import { PlanPicker } from '../src/features/plan/picker';
import { PlanVisit, TripRun, planResult, tripDuration, wirePlanTelemetry } from '../src/features/plan/telemetry';

const view = (o: Partial<PlanView>): PlanView =>
  ({ status: 'idle', problem: null, plan: null, rows: [], itineraries: [], selectedKey: null, withMetro: false, ...o }) as PlanView;
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` })) as PlanView['rows'];
const busItinerary = { legs: [{ kind: 'walk' }, { kind: 'bus' }, { kind: 'walk' }] } as TripState['itinerary'];
const tripState = (stage: TripState['stage'], itinerary = busItinerary) => ({ stage, itinerary }) as TripState;

describe('plan telemetry', () => {
  it("reads a plan view's result", () => {
    expect(planResult(view({ status: 'locating' }))).toBe('not_planned');
    expect(planResult(view({ status: 'blocked', problem: 'locationDenied' }))).toBe('blocked');
    expect(planResult(view({ status: 'ready', plan: { itineraries: [], empty: 'noRoute' } }))).toBe('no_route');
    expect(planResult(view({ status: 'live', plan: { itineraries: [] }, rows: rows(2) }))).toBe('options');
  });

  it('sums a visit: best result, most options, another option picked, live times, the MRT', () => {
    const v = new PlanVisit();
    const plan = { itineraries: [] } as unknown as PlanView['plan'];
    v.see(view({ status: 'blocked', problem: 'noLocation' }));
    v.see(view({ status: 'ready', plan, rows: rows(3), selectedKey: 'k0' }));
    v.see(
      view({
        status: 'live',
        plan,
        rows: rows(3),
        selectedKey: 'k2',
        withMetro: true,
        itineraries: [{ legs: [{ kind: 'rail' }] }] as PlanView['itineraries'],
      }),
    );
    const e = v.end('started');
    expect(e.properties).toEqual({
      outcome: 'started',
      result: 'options',
      problem: 'none',
      options: '2_4',
      changed_option: 'yes',
      live: 'yes',
      metro: 'yes',
    });
    expect(cleanEvent(e)).toEqual(e);
    // Live times reorder the rows but keep the first selection: no change by the rider.
    const kept = new PlanVisit();
    kept.see(view({ status: 'ready', plan, rows: rows(3), selectedKey: 'k0' }));
    kept.see(view({ status: 'live', plan, rows: [...rows(3)].reverse(), selectedKey: 'k0' }));
    expect(kept.end('left').properties).toMatchObject({ changed_option: 'no', live: 'yes' });
    const blocked = new PlanVisit();
    blocked.see(view({ status: 'blocked', problem: 'locationDenied' }));
    expect(blocked.end('left').properties).toMatchObject({ result: 'blocked', problem: 'location_denied', options: '0' });
  });

  it('sums a trip: furthest stage, boarding, replans, rides, rail, duration', () => {
    const t = new TripRun(tripState('walk'), 0);
    t.see(tripState('wait'));
    const rail = { legs: [{ kind: 'rail' }] } as TripState['itinerary'];
    t.see(tripState('wait', rail)); // replanned onto the MRT
    t.see(tripState('ride', rail));
    t.see(tripState('finalWalk', rail));
    const e = t.end(20 * 60_000);
    expect(e.properties).toEqual({
      outcome: 'ended',
      start: 'now',
      furthest: 'final_walk',
      boarded: 'yes',
      replans: '1',
      rides: '1',
      rail: 'yes',
      duration: '15_30m',
    });
    expect(cleanEvent(e)).toEqual(e);
    expect([NaN, 0, 299_999, 300_000, 3_600_000].map(tripDuration)).toEqual(['under_5m', 'under_5m', 'under_5m', '5_15m', '60m_plus']);
  });

  it('sends plan_ended when the plan is left or its trip starts, and trip_ended when the trip ends', () => {
    const events: AnalyticsEvent[] = [];
    const screen = store({ mounted: 'map' });
    const planView = store(view({}));
    const tripView = store<unknown>(null);
    let trip: TripState | null = null;
    const picker = { onSearchEnded: null as PlanPicker['onSearchEnded'] };
    let t = 0;
    wirePlanTelemetry(
      {
        controller: { view: planView },
        trip: {
          view: tripView,
          get trip() {
            return trip;
          },
        },
        picker,
      },
      { track: e => void events.push(e) },
      screen,
      () => t,
    );
    screen.set({ mounted: 'plan' });
    planView.set(view({ status: 'ready', plan: { itineraries: [] }, rows: rows(1), selectedKey: 'k0' }));
    screen.set({ mounted: 'map' });
    expect(events).toMatchObject([{ name: 'plan_ended', properties: { outcome: 'left' } }]);

    screen.set({ mounted: 'plan' });
    trip = tripState('walk');
    tripView.set({});
    t = 120_000;
    trip = tripState('arrived');
    tripView.set({ a: 1 });
    trip = null;
    tripView.set(null);
    expect(events.slice(1).map(e => e.name)).toEqual(['plan_ended', 'trip_ended']);
    expect(events[1]!.properties).toMatchObject({ outcome: 'started' });
    expect(events[2]!.properties).toMatchObject({ outcome: 'arrived', furthest: 'arrived', boarded: 'no', duration: 'under_5m' });
    // The trip ended on the plan screen: leaving it is not a new visit; opening it again is.
    screen.set({ mounted: 'map' });
    expect(events).toHaveLength(3);
    screen.set({ mounted: 'plan' });
    screen.set({ mounted: 'map' });
    expect(events.at(-1)).toMatchObject({ name: 'plan_ended', properties: { outcome: 'left' } });
    picker.onSearchEnded?.({ mode: 'plan_place', outcome: 'abandoned', chosen: 'none', rank: 'none', last: 'empty', saw_empty: 'yes' });
    expect(events.at(-1)!.name).toBe('search_ended');
    for (const e of events) expect(cleanEvent(e)).toEqual(e);
  });

  it('counts a plan looked at while a trip runs, and the trip it is replaced by', () => {
    const events: AnalyticsEvent[] = [];
    const screen = store({ mounted: 'plan' });
    const tripView = store<unknown>(null);
    let trip: TripState | null = null;
    const plan = { showsTrip: false, tripId: 0 };
    const parts = {
      controller: { view: store(view({})) },
      trip: {
        view: tripView,
        get trip() {
          return trip;
        },
      },
      screen: plan,
      picker: { onSearchEnded: null },
    };
    wirePlanTelemetry(parts, { track: e => void events.push(e) }, screen);
    const start = () => {
      plan.showsTrip = true;
      plan.tripId++;
      if (trip) tripView.set((trip = null));
      trip = tripState('walk');
      tripView.set({});
    };
    const sent = () => events.splice(0).map(e => [e.name, (e.properties as { outcome?: string }).outcome]);
    start();
    expect(sent()).toEqual([['plan_ended', 'started']]);
    // Back: the trip goes on behind the map.
    plan.showsTrip = false;
    screen.set({ mounted: 'map' });
    screen.set({ mounted: 'plan' });
    expect(sent()).toEqual([]);
    // "Plan again", then back to the same trip: nothing was started.
    plan.showsTrip = true;
    tripView.set({});
    expect(sent()).toEqual([['plan_ended', 'left']]);
    plan.showsTrip = false;
    tripView.set({});
    screen.set({ mounted: 'map' });
    expect(sent()).toEqual([['plan_ended', 'left']]);
    screen.set({ mounted: 'plan' });
    start();
    expect(sent()).toEqual([
      ['trip_ended', 'ended'],
      ['plan_ended', 'started'],
    ]);
  });

  it('sends nothing without analytics', () => {
    const picker = { onSearchEnded: null };
    wirePlanTelemetry(
      { controller: { view: store(view({})) }, trip: { view: store(null), trip: null }, picker },
      undefined,
      store({ mounted: 'plan' }),
    );
    expect(picker.onSearchEnded).toBeNull();
  });
});

describe('plan picker searches', () => {
  function picker() {
    const el = document.createElement('div');
    document.body.append(el);
    const ended: unknown[] = [];
    const picks: unknown[] = [];
    const p = new PlanPicker(el, {
      lang: () => 'zh-Hant',
      stops: q => (q === '市府' ? [{ place: { id: 'p1', name: '市府', lat: 25, lon: 121.5, locations: [] }, starts: true }] : []),
      storage: null,
      pick: (_end, e) => void picks.push(e),
      mapMode: () => {},
      cancel: () => {},
      center: () => ({ lat: 25, lon: 121.5 }),
      nameAt: () => ({ name: '', sub: '' }),
    });
    p.onSearchEnded = r => void ended.push(r);
    const type = (q: string) => {
      el.querySelector<HTMLInputElement>('.pk-input')!.value = q;
      p.render();
    };
    return { el, p, ended, picks, type };
  }

  it('one search per typed query: chosen with its rank, or abandoned with what the list showed', () => {
    const { el, p, ended, type } = picker();
    p.show('to', true);
    p.hide(); // opened and closed without typing: no search
    expect(ended).toEqual([]);
    p.show('to', true);
    type('xyz');
    type('市府');
    el.querySelector<HTMLElement>('.pk-row[data-r="0"]')!.click();
    expect(ended).toEqual([{ mode: 'plan_place', outcome: 'chose', chosen: 'stop', rank: '1', last: 'results', saw_empty: 'yes' }]);
    p.show('from', true);
    type('xyz');
    el.querySelector<HTMLElement>('.pk-back')!.click();
    expect(ended[1]).toEqual({ mode: 'plan_place', outcome: 'abandoned', chosen: 'none', rank: 'none', last: 'empty', saw_empty: 'yes' });
    p.hide();
    expect(ended).toHaveLength(2);
  });

  it('a row picked after the box was cleared is not a search result', () => {
    const { el, p, ended, type } = picker();
    p.show('to', true);
    type('市府');
    type('');
    el.querySelector<HTMLElement>('.pk-row[data-r="0"]')!.click();
    expect(ended).toEqual([{ mode: 'plan_place', outcome: 'other', chosen: 'none', rank: 'none', last: 'none', saw_empty: 'no' }]);
  });

  it('asks for an MRT network that is not there once, not on every keystroke', async () => {
    const el = document.createElement('div');
    document.body.append(el);
    let asked = 0;
    const p = new PlanPicker(el, {
      lang: () => 'zh-Hant',
      stops: () => [],
      metro: async () => (asked++, null),
      storage: null,
      pick: () => {},
      mapMode: () => {},
      cancel: () => {},
      center: () => ({ lat: 25, lon: 121.5 }),
      nameAt: () => ({ name: '', sub: '' }),
    });
    p.show('to', true);
    for (const q of ['市', '市府', '市政府']) {
      el.querySelector<HTMLInputElement>('.pk-input')!.value = q;
      p.render();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(asked).toBe(1);
  });
});
