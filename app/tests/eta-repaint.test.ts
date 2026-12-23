// @vitest-environment happy-dom
// An ETA tick repaints the stop cards, the home sheet and the route rows in place (ui/patch-html): with the same cards or rows, no
// container is rebuilt with innerHTML, the stop sheet's card layout (fitCards) is not chosen again, and no side's "to X" label is
// worked out again (core/label's cache). Rebuilding and re-laying out every card on each tick was the 50-250 ms `eta_apply` and
// `stop_sheet` work on a phone at a big stop; the DOM a patch leaves must be the one a rebuild would.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchHtml } from '../src/ui/patch-html';
import { patchRouteSheet, renderRouteSheetHtml } from '../src/ui/route-detail';
import { buildRouteDetail } from '../src/core/route-detail';
import { nextStopLabel } from '../src/core/label';
import { StopSheetView, type StopSheetViewDeps } from '../src/features/stop/view';
import { StopController, type StopControllerDeps } from '../src/features/stop/controller';
import { HomePanel } from '../src/features/home/view';
import { RecentsStore, serializeRecents, RECENTS_STORAGE_KEY } from '../src/core/recents';
import { Router } from '../src/shell/router';
import { VirtualClock } from '../src/sim';
import type { Arrival, ArrivalsResult, Place, StaticIndex, StopLocation } from '../src/core/types';
import type { NavigationFrame } from '../src/core/navigation';

// ---- innerHTML writes, by element id
let owner: object;
let setter: (this: Element, v: string) => void;
const rebuilds = new Map<string, number>();
beforeEach(() => {
  let p: object | null = Element.prototype;
  while (p && !Object.getOwnPropertyDescriptor(p, 'innerHTML')) p = Object.getPrototypeOf(p);
  owner = p!;
  const d = Object.getOwnPropertyDescriptor(owner, 'innerHTML')!;
  setter = d.set!;
  Object.defineProperty(owner, 'innerHTML', {
    ...d,
    set(this: Element, v: string) {
      if (this.id) rebuilds.set(this.id, (rebuilds.get(this.id) ?? 0) + 1);
      setter.call(this, v);
    },
  });
  rebuilds.clear();
});
afterEach(() => {
  const d = Object.getOwnPropertyDescriptor(owner, 'innerHTML')!;
  Object.defineProperty(owner, 'innerHTML', { ...d, set: setter });
});

// ---- data: one stop with two sides, a route at each, and a counter of the label scans (reads of a route's stop sequence)
const loc = (id: string, lat: number): StopLocation => ({ id, name: '站', address: '', lat, lon: 121.5, bearing: 'W' });
const A1 = loc('tpe:a1', 25.03),
  A2 = loc('tpe:a2', 25.0301),
  NEXT = loc('tpe:n', 25.04);
const PLACE = { id: 'A', name: '甲站', lat: 25.03, lon: 121.5, locations: [A1, A2] } as unknown as Place;
const ROUTES = ['tpe:r1', 'tpe:r2', 'tpe:r3'];
let scans = 0;
function makeIndex(): StaticIndex {
  const visits: Record<string, unknown[]> = {
    [A1.id]: ROUTES.map(routeId => ({ routeId, stopId: `${routeId}:s1`, direction: 0, seq: 0, locationId: A1.id, name: '站' })),
    [A2.id]: [{ routeId: 'tpe:r1', stopId: 'tpe:r1:s9', direction: 1, seq: 0, locationId: A2.id, name: '站' }],
    [NEXT.id]: [],
  };
  const sequences = Object.fromEntries(
    ROUTES.map(r => [
      `${r}:0`,
      [
        { routeId: r, stopId: `${r}:s1`, locationId: A1.id, name: '站', direction: 0, seq: 0 },
        { routeId: r, stopId: `${r}:s2`, locationId: NEXT.id, name: '乙站', direction: 0, seq: 1 },
      ],
    ]),
  );
  return {
    builtAt: 1,
    locations: { [A1.id]: A1, [A2.id]: A2, [NEXT.id]: NEXT },
    routes: Object.fromEntries(ROUTES.map(id => [id, { id, name: id.slice(5), departure: '起', destination: '迄' }])),
    sequences: new Proxy(sequences, {
      get: (t, k) => {
        if (typeof k === 'string' && k in t) scans++;
        return t[k as string];
      },
    }),
    visitsByLocation: visits,
  } as unknown as StaticIndex;
}
const arrival = (routeId: string, etaSeconds: number): Arrival => ({
  key: `${routeId}:${A1.id}`,
  routeId,
  stopId: `${routeId}:s1`,
  routeName: routeId.slice(5),
  destination: '迄',
  nextStop: null,
  locationId: A1.id,
  direction: 0,
  status: 'eta',
  etaSeconds,
});
const result = (etas: number[], at: number): ArrivalsResult =>
  ({
    arrivals: ROUTES.map((r, i) => arrival(r, etas[i]!)),
    sourceUpdatedAt: at,
    fetchedAt: at,
    provider: 'fixture',
    simulated: true,
    fromReuse: false,
  }) as unknown as ArrivalsResult;

describe('patchHtml', () => {
  it('morph: another shape keeps every element that is still there, and ends as the new markup', () => {
    const box = document.createElement('div');
    const card = (k: string, body: string) => `<div class="slot"><button data-focus-key="${k}">${body}</button></div>`;
    const steps = [
      `<div class="track">${card('a', '<b>1</b><i>x</i>')}${card('b', '<b>2</b>')}</div><p class="hint">h</p>`,
      `<p class="note">old</p><div class="track">${card('a', '<b>1</b>')}${card('b', 'none')}</div><p class="hint">h</p>`, // a note, fewer times
      `<div class="track on">${card('a', '<b>1</b><b>3</b><i>y</i>')}${card('b', '<b>2</b>')}${card('c', '')}</div>`, // it goes, a card comes
    ];
    patchHtml(box, steps[0]!, { morph: true });
    const kept = ['a', 'b'].map(k => box.querySelector(`[data-focus-key="${k}"]`)),
      track = box.querySelector('.track');
    for (const html of steps.slice(1)) {
      expect(patchHtml(box, html, { morph: true })).toBe(false);
      expect(box.innerHTML).toBe(html);
      expect(['a', 'b'].map(k => box.querySelector(`[data-focus-key="${k}"]`))).toEqual(kept);
      expect(box.querySelector('.track')).toBe(track);
    }
    expect(patchHtml(box, steps[2]!, { morph: true })).toBe(true); // the same again
    // Another card in the same place is another element.
    patchHtml(box, `<div class="track">${card('z', '')}</div>`, { morph: true });
    expect(box.querySelector('button')).not.toBe(kept[0]);
    expect(kept[0]!.isConnected).toBe(false);
  });
  it('patches text and attributes in place when the shape is the same, and rebuilds when it is not', () => {
    document.body.innerHTML = '<div id="box"></div>';
    const box = document.getElementById('box')!;
    expect(patchHtml(box, '<button data-focus-key="k1" aria-label="1 分">1<b>分</b></button>')).toBe(false); // empty: built
    const button = box.querySelector('button')!;
    button.focus();
    rebuilds.clear();
    expect(patchHtml(box, '<button data-focus-key="k1" class="soon" aria-label="2 分">2<b>分</b></button>')).toBe(true);
    expect(rebuilds.get('box')).toBeUndefined();
    expect(box.querySelector('button')).toBe(button); // the same element, still focused
    expect(document.activeElement).toBe(button);
    expect(box.innerHTML).toBe('<button data-focus-key="k1" aria-label="2 分" class="soon">2<b>分</b></button>');
    // Another card (a new focus key) or another element is a new shape: rebuilt as before.
    expect(patchHtml(box, '<button data-focus-key="k2">2<b>分</b></button>')).toBe(false);
    expect(patchHtml(box, '<button data-focus-key="k2">2<i>分</i></button>')).toBe(false);
    expect(rebuilds.get('box')).toBe(2);
  });

  it('keeps the classes and attributes other code owns, and leaves skipped nodes in place', () => {
    document.body.innerHTML = '<div id="box"></div>';
    const box = document.getElementById('box')!;
    patchHtml(box, '<div class="buses"><details><summary>a</summary></details><p>1</p></div>');
    box.querySelector('.buses')!.classList.add('dense');
    box.querySelector('details')!.setAttribute('open', '');
    box.querySelector('p')!.insertAdjacentHTML('beforeend', '<span class="mark">!</span>');
    expect(
      patchHtml(box, '<div class="buses"><details><summary>a</summary></details><p>2</p></div>', {
        keepClasses: ['dense'],
        keepAttrs: ['open'],
        skip: '.mark',
      }),
    ).toBe(true);
    expect(box.innerHTML).toBe(
      '<div class="buses dense"><details open=""><summary>a</summary></details><p>2<span class="mark">!</span></p></div>',
    );
  });

  it('the route sheet: patched only on a tick, keeping a ride’s bell and marks', () => {
    document.body.innerHTML = '<div id="route-sheet"></div>';
    const scope = document.getElementById('route-sheet')!;
    const rows = (eta: string) =>
      `<ol class="rd-stop-list"><li class="rd-li" data-occurrence="1"><button class="rd-stop" data-focus-key="rd:1"><span class="rd-name">站</span><span class="rd-eta">${eta}</span></button></li></ol>`;
    expect(patchRouteSheet(scope, false, rows('3 分'))).toBe(false);
    const li = scope.querySelector('li')!;
    li.classList.add('rr-has-bell'); // features/journey's bell, added after each render
    li.insertAdjacentHTML('beforeend', '<div class="rr-bell-slot"><button>🔔</button></div>');
    rebuilds.clear();
    expect(patchRouteSheet(scope, true, rows('2 分'))).toBe(true);
    expect(rebuilds.get('route-sheet')).toBeUndefined();
    expect(scope.querySelector('li')).toBe(li);
    expect(li.className).toBe('rd-li rr-has-bell');
    expect(li.querySelector('.rr-bell-slot')).not.toBeNull();
    expect(scope.querySelector('.rd-eta')!.textContent).toBe('2 分');
    expect(patchRouteSheet(scope, false, rows('1 分'))).toBe(false); // not a tick: rebuilt as before
  });

  it('the route sheet in a failure: a tick 10 s later patches the note but changes no live region text (no re-announcement)', () => {
    const at = Date.UTC(2026, 11, 3, 4);
    const v = (seq: number, locationId: string, direction: 0 | 1) => ({
      routeId: 'tpe:R1',
      stopId: `tpe:S${seq}${direction}`,
      direction,
      seq,
      locationId,
      name: locationId,
    });
    const index = {
      builtAt: 0,
      locations: { [A1.id]: A1, [NEXT.id]: NEXT },
      routes: { 'tpe:R1': { id: 'tpe:R1', name: '1', departure: '起', destination: '迄' } },
      visitsByLocation: {},
      sequences: { 'tpe:R1:0': [v(0, A1.id, 0), v(1, NEXT.id, 0)], 'tpe:R1:1': [v(0, NEXT.id, 1), v(1, A1.id, 1)] },
    } as unknown as StaticIndex;
    const detail = buildRouteDetail(index, 'tpe:R1')!;
    document.body.innerHTML = '<div id="route-sheet"></div>';
    const scope = document.getElementById('route-sheet')!;
    const live = () => [...scope.querySelectorAll('[role=status], [aria-live]')];
    for (const lang of ['zh-Hant', 'en'] as const) {
      const sheet = (now: number) =>
        renderRouteSheetHtml(
          detail,
          { direction: 0, arrivalPhase: 'error', retryAt: at + 60_000 },
          { now, fetchedAt: at, sourceUpdatedAt: at, byOccurrence: { 1: { status: 'eta', etaSeconds: 600 - (now - at) / 1000 } } },
          lang,
        );
      patchRouteSheet(scope, false, sheet(at + 42_000));
      const regions = live(),
        texts = regions.map(el => el.textContent),
        note = scope.querySelector('.rd-fallback')!,
        noteText = note.textContent;
      expect(texts).toContain(lang === 'en' ? 'Update failed' : '更新失敗');
      expect(patchRouteSheet(scope, true, sheet(at + 52_000))).toBe(true);
      expect(note.textContent).not.toBe(noteText); // the age and the countdown moved...
      expect(note.textContent).toBe(
        lang === 'en'
          ? 'Update failed; showing data fetched 52 seconds ago · Retrying automatically in about 8 seconds · Retry'
          : '更新失敗，顯示 52 秒前取得的資料 · 約 8 秒後自動重試 · 重試',
      );
      // ...but every live region that survived the patch reads as before.
      const after = live();
      expect(after).toEqual(regions);
      expect(after.map(el => el.textContent)).toEqual(texts);
    }
  });

  it('the route sheet: mounted fare rows and an opened timetable stay as their own code filled them, and the tick still patches', () => {
    document.body.innerHTML = '<div id="route-sheet"></div>';
    const scope = document.getElementById('route-sheet')!;
    const sheet = (eta: string) =>
      `<ol class="rd-stop-list"><li><button class="rd-stop" data-focus-key="rd:1"><span class="rd-eta">${eta}</span></button></li></ol>` +
      '<details data-route-info open><summary data-focus-key="rd:info">Route info</summary><div class="rd-fares" data-route-fares="0" hidden></div></details>' +
      '<details data-route-timetable="tpe:R1"><summary data-focus-key="rd:timetable">Today</summary><div data-tt-body><p role="status">Loading timetable…</p></div></details>';
    patchRouteSheet(scope, false, sheet('3 分'));
    const fares = scope.querySelector<HTMLElement>('[data-route-fares]')!,
      tt = scope.querySelector<HTMLElement>('[data-tt-body]')!;
    fares.innerHTML = '<dl><div><dt>Adult</dt><dd>15</dd></div></dl>';
    fares.hidden = false;
    tt.innerHTML = '<ul><li>07:00</li><li>08:00</li></ul>';
    const fareRows = fares.innerHTML,
      times = tt.innerHTML;
    rebuilds.clear();
    expect(patchRouteSheet(scope, true, sheet('2 分'))).toBe(true);
    expect(rebuilds.get('route-sheet')).toBeUndefined();
    expect(scope.querySelector('[data-route-fares]')).toBe(fares);
    expect(fares.hidden).toBe(false);
    expect(fares.innerHTML).toBe(fareRows);
    expect(tt.innerHTML).toBe(times);
    expect(scope.querySelector('.rd-eta')!.textContent).toBe('2 分');
  });
});

describe('nextStopLabel', () => {
  it('works a side out once per index', () => {
    const index = makeIndex();
    scans = 0;
    const first = nextStopLabel(index, A1.id);
    expect(first.next).toBe('乙站');
    expect(nextStopLabel(index, A1.id)).toBe(first);
    expect(scans).toBe(ROUTES.length); // one sequence per route at the side
    // A new index (a new catalog, an overlay) is worked out again.
    expect(nextStopLabel(makeIndex(), A1.id)).toEqual(first);
    expect(scans).toBe(2 * ROUTES.length);
  });
});

const STOP_DOM = `
  <div id="top"></div>
  <div id="sheet">
    <div id="pname"></div><div id="direction"></div>
    <button id="peek-switch"><span id="peek-switch-label"></span><span id="peek-switch-count"></span></button>
    <button id="stoprefresh"></button><span id="refreshage"></span><div id="refreshstatus"></div><button id="closeplace"></button>
    <div id="tabs"></div><div id="banner"></div><div id="stopalerts" hidden></div>
    <div id="cards"><div id="card-content"></div></div><div id="peek-scroll-hint"></div>
  </div>`;

describe('the stop sheet on an ETA tick', () => {
  it('changes only the times of the same cards: no rebuild, no card layout, no label work', () => {
    document.body.innerHTML = STOP_DOM;
    const index = makeIndex();
    const router = new Router({ kind: 'map', camera: { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 } } as NavigationFrame);
    let handlers: Parameters<StopControllerDeps['watch']>[1] | null = null;
    const session = new StopController({
      index: () => index,
      watch: (_r, h) => {
        handlers = h;
        return { retryAt: null, start: () => {}, stop: () => {}, setPaused: () => {}, refresh: () => 'started', retryNow: () => 'started' };
      },
      render: () => view.renderCards(),
      clock: new VirtualClock(),
    });
    const deps: StopSheetViewDeps = {
      stopSession: session,
      router,
      ctl: { reduced: true, dragging: false, settleMotion: () => null },
      layoutModel: { sheet: { sheetPx: 300 }, sizes: () => ({ peek: 100, main: 300, full: 700 }) },
      catIndex: () => index,
      uiLang: () => 'zh-Hant',
      observeSourceClock: () => {},
      deviceClock: () => null,
      busNearStop: () => false,
      serviceAlertsAt: () => ({ html: '', visits: new Set() }),
      paintCardRouteLoading: () => {},
      setText: (el, text) => void (el.textContent = text),
      announce: () => {},
      mapPlaces: () => [PLACE],
      tlog: () => {},
    };
    const view = new StopSheetView(deps);
    const fit = vi.spyOn(view, 'fitCards');
    router.mount('stop');
    session.enter(PLACE, A1.id);
    view.renderCards(false);
    session.arrivals.start(PLACE);
    const now = Date.now();
    handlers!.onResult(result([600, 900, 1500], now - 60_000), { unchanged: false });
    const content = document.getElementById('card-content')!;
    const cards = [...content.querySelectorAll<HTMLElement>('button.bus')];
    expect(cards).toHaveLength(3);
    const before = content.innerHTML;
    cards[1]!.focus();
    rebuilds.clear();
    fit.mockClear();
    scans = 0;

    handlers!.onResult(result([300, 600, 1200], now), { unchanged: false });
    expect(rebuilds.get('card-content')).toBeUndefined();
    expect(rebuilds.get('tabs')).toBeUndefined();
    expect(fit).not.toHaveBeenCalled();
    expect(scans).toBe(0);
    expect([...content.querySelectorAll('button.bus')]).toEqual(cards); // the same elements
    expect(document.activeElement).toBe(cards[1]);
    expect(content.innerHTML).not.toBe(before); // new times, in the text and in the cards' names

    // What is on screen is what a rebuild shows.
    const patched = content.innerHTML;
    setter.call(content, '');
    view.renderCards();
    expect(content.innerHTML).toBe(patched);

    // The same cards, but one name lost its compact form (three columns, dense, are only for all compact): laid out again, in place.
    expect(content.querySelector('.buses.dense')).not.toBeNull(); // happy-dom lays nothing out: every card overflows
    rebuilds.clear();
    fit.mockClear();
    const longer = result([240, 540, 1140], now);
    longer.arrivals[0] = { ...longer.arrivals[0]!, routeName: '12345' };
    handlers!.onResult(longer, { unchanged: false });
    expect(rebuilds.get('card-content')).toBeUndefined();
    expect(content.querySelectorAll('[data-compact]')).toHaveLength(2);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(content.querySelector('.buses.dense')).toBeNull();

    // Another side is new cards: rebuilt and laid out again.
    rebuilds.clear();
    fit.mockClear();
    session.enter(PLACE, A2.id);
    view.renderCards(false);
    expect(rebuilds.get('card-content')).toBe(1);
    expect(fit).toHaveBeenCalledTimes(1);
  });
});

describe('the home sheet on an ETA tick', () => {
  const homePanel = (favorites: string[]) => {
    document.body.innerHTML =
      '<div id="fabs"><button id="home-fab" hidden></button></div>' +
      '<div id="home" hidden><button id="home-handle"></button><div id="home-glance"></div><div id="home-tabs" inert>' +
      '<div id="home-tabbar"></div><div id="home-panel"></div></div></div>';
    const index = makeIndex();
    const kv = new Map([[RECENTS_STORAGE_KEY, serializeRecents([{ kind: 'stop', id: A1.id, at: 1 }])]]);
    let onResult: ((r: ArrivalsResult) => void) | null = null;
    const panel = new HomePanel({
      watch: (_r, h) => {
        onResult = h.onResult;
        return { start: () => {}, stop: () => {}, retryNow: () => {} };
      },
      data: () => ({ index, places: [PLACE], locToPlace: new Map(PLACE.locations.map(l => [l.id, PLACE] as const)) }),
      favorites: () => favorites,
      recents: new RecentsStore({ getItem: k => kv.get(k) ?? null, setItem: (k, v) => void kv.set(k, v) }),
      lang: () => 'zh-Hant',
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: () => {},
      onActiveCard: () => {},
      latestFix: () => null,
      announce: () => {},
    });
    panel.show(1);
    return { panel, tick: (r: ArrivalsResult) => onResult!(r) };
  };

  it('changes only the times of the same rows, and keeps the recents it resolved', () => {
    const { tick } = homePanel([A1.id]);
    const now = Date.now();
    tick(result([600, 900, 1500], now - 60_000));
    const home = document.getElementById('home')!;
    const rows = [...home.querySelectorAll('button')];
    const before = home.innerHTML;
    rebuilds.clear();
    scans = 0;

    tick(result([300, 600, 1200], now));
    expect(rebuilds.get('home-glance')).toBeUndefined();
    expect(rebuilds.get('home-tabbar')).toBeUndefined();
    expect(rebuilds.get('home-panel')).toBeUndefined();
    expect(scans).toBe(0); // neither the ranking nor the recents worked out again
    expect([...home.querySelectorAll('button')]).toEqual(rows);
    expect(home.innerHTML).not.toBe(before);
  });

  it('a side brought into view (back from a stop) is scrolled to and marked even when the rows only patch, and the peek is measured', () => {
    const { panel, tick } = homePanel([A1.id, A2.id]);
    const now = Date.now();
    tick(result([600, 900, 1500], now - 60_000));
    const active = () => document.querySelector('.hc-slot.is-active [data-focus-key]')?.getAttribute('data-focus-key') ?? '';
    const slots = document.querySelectorAll('.hc-slot');
    expect(slots).toHaveLength(2);
    expect(active()).toContain(A1.id);
    const peek = vi.spyOn(panel as unknown as { measurePeek(): void }, 'measurePeek');
    tick(result([300, 600, 1200], now)); // a tick: patched
    expect(peek).toHaveBeenCalled(); // a new language or a wrapped note can change the peek's height on a patch too
    panel.showStop(A2.id, A2);
    expect(document.querySelectorAll('.hc-slot')[0]).toBe(slots[0]);
    expect(active()).toContain(A2.id);
  });
});
