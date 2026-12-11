// features/plan/controller and view: the planner sheet's session (headway plan first, then the live pass) and its HTML.
import { describe, expect, it } from 'vitest';
import { PlanController, type PlanView } from '../src/features/plan/controller';
import { planSheetHtml } from '../src/features/plan/view';
import type { OptionRow } from '../src/features/plan/model';
import type { ArrivalsResult, RouteService, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const T0 = Date.UTC(2026, 11, 9, 2, 0); // Wednesday 10:00 in Taipei
const ALL_DAY: RouteService = { first: '05:30', last: '23:00', peakHeadway: '0408', offPeakHeadway: '1020', note: null };
const at = (x: number) => ({ lat: 25, lon: 121.5 + x / 100_900 });

/** One route east along four stops 600 m apart. */
function index(): StaticIndex {
  const ids = ['A', 'B', 'C', 'D'];
  const locations: Record<string, StopLocation> = {};
  ids.forEach((id, i) => (locations[`tpe:${id}`] = { id: `tpe:${id}`, name: `${id}站`, address: '', bearing: '', ...at(i * 600) }));
  const seq: RouteVisit[] = ids.map((id, i) => ({
    routeId: 'tpe:R',
    direction: 0,
    stopId: `tpe:R:${i}`,
    seq: i,
    locationId: `tpe:${id}`,
    name: `${id}站`,
  }));
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: { 'tpe:R': { id: 'tpe:R', name: '綠1', departure: '', destination: '', operator: '', service: { 0: ALL_DAY } } },
    sequences: { 'tpe:R:0': seq },
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

const DEST = { name: '目的地', ...at(1850) };
const ORIGIN = { ...at(-50), kind: 'you' as const };

function controller(arrivals: (ids: string[]) => Promise<ArrivalsResult>) {
  const idx = index();
  return new PlanController({ index: () => idx, lang: () => 'zh-Hant', now: () => T0, arrivals });
}

describe('PlanController', () => {
  it('shows the headway plan at once, then the live one, asking only for the stops near the origin', async () => {
    let asked: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller(async ids => {
      asked = ids;
      await gate;
      return {
        provider: 'test',
        simulated: true,
        sourceUpdatedAt: T0,
        arrivals: [{ routeId: 'tpe:R', stopId: 'tpe:R:0', status: 'eta', etaSeconds: 240 } as never],
      } as unknown as ArrivalsResult;
    });
    const done = c.start(DEST, ORIGIN);
    const first = c.view.get();
    expect(first.status).toBe('ready');
    expect(first.rows[0]!.firstBusLive).toBe(false);
    expect(asked).toEqual(['tpe:A', 'tpe:B']);
    release();
    await done;
    const v = c.view.get();
    expect(v.status).toBe('live');
    expect(v.rows[0]!.firstBusText).toBe('綠1 4 分後到站 · A站');
    expect(v.steps.some(s => s.kind === 'ride')).toBe(true);
    expect(v.selectedKey).toBe(v.rows[0]!.key);
  });

  it('keeps the headway plan when the live arrivals fail', async () => {
    const c = controller(() => Promise.reject(new Error('offline')));
    await c.start(DEST, ORIGIN);
    expect(c.view.get().status).toBe('ready');
    expect(c.view.get().rows.length).toBeGreaterThan(0);
  });

  it('drops a superseded run, and forgets everything on release', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const c = controller(async () => {
      await gate;
      return { provider: 't', simulated: true, sourceUpdatedAt: T0, arrivals: [] } as unknown as ArrivalsResult;
    });
    const run = c.start(DEST, ORIGIN);
    c.release();
    release();
    await run;
    expect(c.view.get().status).toBe('idle');
  });
});

const ROW: OptionRow = {
  key: 'k',
  label: null,
  labelText: '',
  minutes: 10,
  durationText: '約 10 分',
  arriveText: '10:10 到',
  chips: [],
  detailText: '',
  firstBusText: null,
  firstBusLive: false,
  guessText: null,
  longWalkText: null,
};

describe('planSheetHtml', () => {
  const base: PlanView = {
    destination: DEST,
    origin: ORIGIN,
    status: 'loading',
    plan: null,
    rows: [],
    itineraries: [],
    hidden: 0,
    showAll: false,
    selectedKey: null,
    steps: [],
  };
  it('says where the plan starts from and that it is planning', () => {
    const html = planSheetHtml(base, 'zh-Hant');
    expect(html).toContain('目的地');
    expect(html).toContain('從你的位置出發');
    expect(html).toContain('規劃路線中');
    expect(planSheetHtml({ ...base, origin: { ...ORIGIN, kind: 'map' } }, 'en')).toContain('From the map centre');
  });
  it('explains an empty plan, and marks the shown option', async () => {
    expect(planSheetHtml({ ...base, status: 'ready', plan: { itineraries: [], empty: 'noStopsNearDestination' } }, 'en')).toContain(
      'No bus stops near this place.',
    );
    const c = controller(() => Promise.reject(new Error('x')));
    await c.start(DEST, ORIGIN);
    const html = planSheetHtml(c.view.get(), 'zh-Hant');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('綠1');
    expect(html).toContain('時間皆為估計');
    // The selected option's timeline and its Start hand-off.
    expect(html).toContain('class="pl-steps"');
    expect(html).toMatch(/class="pl-start"[^>]*>開始 · 在A站等 綠1</);
  });
  it('offers the similar options it hid', () => {
    const v = { ...base, status: 'ready' as const, plan: { itineraries: [] }, rows: [ROW], hidden: 2 };
    expect(planSheetHtml(v, 'zh-Hant')).toContain('另有 2 個相近選項');
    expect(planSheetHtml({ ...v, showAll: true }, 'zh-Hant')).not.toContain('相近選項');
  });
  it('escapes the place name', () => {
    expect(planSheetHtml({ ...base, destination: { ...DEST, name: '<b>x</b>' } }, 'en')).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});
