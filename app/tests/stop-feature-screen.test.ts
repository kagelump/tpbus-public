// @vitest-environment happy-dom
// features/stop/screen and features/stop/view (step 6.1): the stop screen's mount, opening, side, ↻ and closes, and the sheet's
// Back restore, on happy-dom with the real Router, the real session (features/stop/controller) over a scripted watch, and recorded
// Deps. The session over the real data core is tests/kernel-stop.test.ts; the browser flows are stop-route-back, back-restore and
// stop-reveal.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StopScreenController, type StopScreenDeps } from '../src/features/stop/screen';
import { StopSheetView, type StopSheetViewDeps } from '../src/features/stop/view';
import { StopController, type StopControllerDeps } from '../src/features/stop/controller';
import { flatOverStop, stopDetent } from '../src/features/stop/model';
import { Router } from '../src/shell/router';
import type { CameraSnapshot, NavigationFrame, StopFrame } from '../src/core/navigation';
import type { ArrivalsResult, Place, StaticIndex, StopLocation } from '../src/core/types';
import type { SceneController } from '../src/ui/controller';
import type { CameraIntent } from '../src/presentation/camera-director';
import type { StopLayersIntent } from '../src/presentation/map-intent';
import { VirtualClock } from '../src/sim';

const loc = (id: string, eastM: number): StopLocation => ({
  id,
  name: '站',
  address: '',
  lat: 25,
  lon: 121.5 + eastM / 100_779,
  bearing: '',
});
const PLACES: Place[] = [
  { id: 'A', name: '甲站', lat: 25, lon: 121.5, locations: [loc('a1', 0), loc('a2', 20)] },
  { id: 'B', name: '乙站', lat: 25, lon: 121.51, locations: [loc('b1', 1000)] },
  // A coach's set-down stop, 300 m east of 甲站: nobody boards there (core/drop-off).
  { id: 'C', name: '丙站', lat: 25, lon: 121.5 + 300 / 100_779, dropOffOnly: true, locations: [{ ...loc('c1', 300), dropOffOnly: true }] },
] as unknown as Place[];
const INDEX = {
  locations: Object.fromEntries(PLACES.flatMap(p => p.locations).map(l => [l.id, l])),
  routes: {},
  sequences: {},
  visitsByLocation: { a1: [], a2: [{ routeId: 'tpe:1', stopId: 'tpe:S1', direction: 0, seq: 0, locationId: 'a2', name: '站' }], b1: [] },
} as unknown as StaticIndex;
const CAM: CameraSnapshot = { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 };
const MAP: NavigationFrame = { kind: 'map', camera: CAM } as NavigationFrame;
const result = (): ArrivalsResult =>
  ({ arrivals: [], sourceUpdatedAt: 1, fetchedAt: 1, provider: 'fixture', simulated: true, fromReuse: false }) as ArrivalsResult;

/** The members given are used as they are (reads); any other member is an effect: a no-op that records its name. */
function recorder<T extends object>(log: string[], prefix: string, named: Partial<Record<string, unknown>> = {}): T {
  return new Proxy(named, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key];
      return () => {
        log.push(`${prefix}${key}`);
      };
    },
  }) as T;
}

const SHEET_HTML = `
  <div id="top"></div>
  <div id="sheet" hidden>
    <div id="handle"></div><h2 id="pname"></h2><div id="direction"></div>
    <button id="peek-switch"><span id="peek-switch-label"></span><span id="peek-switch-count"></span></button>
    <button id="stoprefresh"></button><span id="refreshage"></span><div id="refreshstatus"></div><button id="closeplace"></button>
    <div id="tabs"></div><div id="banner"></div><div id="stopalerts" hidden></div>
    <div id="cards"><div id="card-content"></div></div><div id="peek-scroll-hint"></div>
  </div>
  <div id="route-sheet"></div>`;

const originalRects = HTMLElement.prototype.getClientRects;
/** The page's next frame, run by hand: opening a stop starts its first poll there, after the tap's task. */
let frames: FrameRequestCallback[] = [];
const frame = () => {
  const run = frames;
  frames = [];
  for (const f of run) f(0);
};
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
  // happy-dom lays nothing out: every connected, unhidden control counts as visible.
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.getClientRects = originalRects;
});

function harness(over: Partial<StopScreenDeps> = {}) {
  document.body.innerHTML = SHEET_HTML;
  history.replaceState(null, '', '/');
  const log: string[] = [];
  const intents: CameraIntent[] = [];
  const stopWrites: Partial<StopLayersIntent>[] = [];
  const watches: { placeIds: string[]; h: Parameters<StopControllerDeps['watch']>[1]; log: string[] }[] = [];
  const router = new Router(MAP);
  const stopSession = new StopController({
    index: () => INDEX,
    watch: (request, h) => {
      const w = { placeIds: request.locationIds, h, log: [] as string[] };
      watches.push(w);
      return {
        retryAt: null,
        start: () => void w.log.push('start'),
        stop: () => void w.log.push('stop'),
        setPaused: p => void w.log.push(`paused:${p}`),
        refresh: () => (w.log.push('refresh'), 'started'),
        retryNow: () => 'started',
      };
    },
    render: () => view.renderCards(),
    clock: new VirtualClock(),
  });
  const ctl = recorder<SceneController>(log, 'ctl.', {
    hasPlace: false,
    p: 0,
    free: null,
    stop: CAM,
    reduced: true,
    dragging: false,
    settleMotion: () => null,
    closeTo: () => (log.push('ctl.closeTo'), 300),
  });
  const viewDeps: StopSheetViewDeps = {
    stopSession,
    router,
    ctl,
    layoutModel: { sheet: { sheetPx: 300 }, sizes: () => ({ peek: 100, main: 300, full: 700 }) },
    catIndex: () => INDEX,
    uiLang: () => 'zh-Hant',
    observeSourceClock: () => {},
    deviceClock: () => null,
    busNearStop: () => false,
    serviceAlertsAt: () => ({ html: '', visits: new Set() }),
    paintCardRouteLoading: () => {},
    setText: (el, text) => void (el.textContent = text),
    announce: text => void log.push(`announce:${text}`),
    mapPlaces: () => PLACES.filter(p => !p.dropOffOnly),
    tlog: () => {},
  };
  const view = new StopSheetView(viewDeps);
  let mapMode = '3d';
  const deps: StopScreenDeps = {
    router,
    stopSession,
    stopView: view,
    ctl,
    home: recorder(log, 'home.', { visibleHeight: () => 120 }),
    sheetInput: recorder(log, 'sheetInput.'),
    searchCtl: recorder(log, 'searchCtl.'),
    mapIntent: {
      writeStop: p => {
        log.push(`writeStop:${Object.keys(p).join(',')}`);
        stopWrites.push(p);
      },
      writeRoute: () => void log.push('writeRoute'),
    },
    geo: { platformsFor: async () => [], lanesFor: async () => new Map(), crossingsNear: async () => [] },
    layoutModel: { configureSheet: () => void log.push('configureSheet'), sizes: () => ({ peek: 100, main: 300, full: 700 }) },
    cameraDirector: {
      request: intent => {
        intents.push(intent);
        log.push(`director:${intent.source}`);
        return Promise.resolve('completed' as const);
      },
    },
    startBuses: p => void log.push(`startBuses:${p?.id ?? null}`),
    stopBuses: () => void log.push('stopBuses'),
    allBuses: () => false,
    holdBuses: () => void log.push('holdBuses'),
    riding: () => false,
    suspendRide: () => void log.push('suspendRide'),
    closeMapCard: () => void log.push('closeMapCard'),
    mapMode: () => mapMode,
    setMapMode: m => void log.push(`setMapMode:${(mapMode = m)}`),
    placeOf: (id, loc) => PLACES.find(p => p.id === id) ?? PLACES.find(p => p.locations.some(l => l.id === loc)),
    catIndex: () => INDEX,
    uiLang: () => 'zh-Hant',
    reportWindow: () => {},
    clearNearby: () => void log.push('clearNearby'),
    syncScreenState: () => router.mount(router.nav.current.kind),
    syncCurrentFrame: () => {},
    syncHome: () => void log.push('syncHome'),
    syncSaveButton: () => {},
    noteRecent: () => void log.push('noteRecent'),
    paintYou: () => {},
    updateCompass: () => {},
    placeCompass: () => {},
    updateNavControls: () => {},
    sheetHandleLabel: () => 'handle',
    flushPendingClose: () => router.flushClose(),
    cancelCardRouteEntry: () => void log.push('cancelCardRouteEntry'),
    applyNavigationFrame: (frame, reason) => router.show(frame, reason),
    currentScreenFocus: () => null,
    topBarPx: () => 60,
    stopSheetPx: () => 300,
    onMapScreen: () => true,
    jumpToStop: () => void log.push('jumpToStop'),
    stopTarget: p => ({ center: [p.lon, p.lat], zoom: 17, pitch: 0, bearing: 0 }),
    cameraSnapshot: c => ({ center: [c.center[0], c.center[1]], zoom: c.zoom, pitch: c.pitch, bearing: c.bearing }),
    snapshotCamera: () => CAM,
    detentOf: () => 'half',
    progressOf: d => (d === 'peek' ? 1 : d === 'full' ? -1 : 0),
    ...over,
  };
  const screen = new StopScreenController(deps);
  router.register({
    map: { kind: 'map', mount: frame => (router.mount('map'), router.replace(frame)) },
    search: { kind: 'search', mount: () => router.mount('search') },
    stop: {
      kind: 'stop',
      mount: (frame, reason) => screen.apply(frame, reason === 'direction' ? 'refresh' : reason),
      capture: () => stopSession.selLoc,
      unmount: () => screen.release(),
    },
    route: { kind: 'route', mount: () => router.mount('route') },
  });
  view.mount({
    selectLocation: id => screen.selectLocation(id),
    openPlace: id => screen.selectPlace(id),
    refreshStop: () => screen.refreshStop(),
    closePlace: () => screen.closePlace(),
  });
  return { log, intents, watches, router, stopSession, view, screen, stopWrites };
}
const $ = (id: string) => document.getElementById(id)!;
const answer = (w: { h: Parameters<StopControllerDeps['watch']>[1] }) => w.h.onResult(result(), { unchanged: false });

describe('features/stop model', () => {
  it('rests a stop at mid or full, and flattens the map over a closing side at 16–17.5', () => {
    expect([stopDetent('peek'), stopDetent('half'), stopDetent('full')]).toEqual(['half', 'half', 'full']);
    expect(flatOverStop({ lat: 25, lon: 121 }, undefined)).toEqual({ center: [121, 25], zoom: 16.5, pitch: 0, bearing: 0 });
    expect(flatOverStop({ lat: 25, lon: 121 }, 12).zoom).toBe(16);
    expect(flatOverStop({ lat: 25, lon: 121 }, 19).zoom).toBe(17.5);
  });
});

describe('StopScreenController', () => {
  it('opens a stop from the map: the frame, the mount order, the sheet and the watch', async () => {
    const h = harness();
    await vi.dynamicImportSettled(); // the cards' order and placeholders (features/stop/tiles), loaded when the sheet mounts
    h.screen.selectPlace('A');
    expect(h.router.mounted).toBe('stop');
    expect(h.router.nav.current).toMatchObject({ kind: 'stop', placeId: 'A', locationId: 'a2', tab: 'a2', detent: 'half' });
    expect(h.stopSession).toMatchObject({ selLoc: 'a2' });
    expect(h.stopSession.place?.id).toBe('A');
    expect(h.log).toEqual([
      'closeMapCard',
      'sheetInput.cancel',
      'ctl.cancelMotion',
      'clearNearby',
      'holdBuses',
      'startBuses:A',
      'configureSheet',
      'searchCtl.closeTransient',
      'writeStop:sides',
      'writeRoute',
      'director:selection',
    ]);
    expect($('sheet').hidden).toBe(false);
    expect($('route-sheet').hidden).toBe(true);
    expect($('pname').textContent).toBe('甲站');
    // Before the first answer: the side's known routes as placeholders (none in this index), and the loading words for screen readers.
    expect($('card-content').textContent).toBe('載入到站時間…');
    expect($('cards').hasAttribute('data-arriving')).toBe(true);
    expect($('tabs').querySelectorAll('.tab')).toHaveLength(2);
    expect(location.hash).toBe('#/stop/A');
    expect(h.watches).toHaveLength(0); // the first poll waits for the next frame: the tap's task ends with the sheet up
    frame();
    expect(h.watches).toHaveLength(1);
    expect(h.watches[0]!.log).toEqual(['start']);
    answer(h.watches[0]!);
    expect($('card-content').textContent).not.toContain('載入');
  });

  it('at a drop-off-only stop, says nobody boards here and opens the nearest stop to board', async () => {
    const h = harness();
    h.screen.selectPlace('C');
    await vi.waitFor(() => expect($('card-content').textContent).toContain('僅下車'));
    expect($('card-content').textContent).toContain('不能上車');
    expect($('stoprefresh').hidden).toBe(true);
    expect($('tabs').hidden).toBe(true);
    const go = $('card-content').querySelector<HTMLButtonElement>('[data-board-place]')!;
    expect(go.dataset.boardPlace).toBe('A');
    expect(go.textContent).toContain('甲站');
    expect(h.watches).toHaveLength(0); // nothing to poll where nobody boards
    // Kept off the map's place list, its kerb is still marked and named on the map: its pill says nobody boards there.
    expect(h.stopWrites.at(-1)?.sides).toEqual({ locations: PLACES[2]!.locations, selectedId: 'c1', labels: ['僅下車'] });
    const painted = $('card-content').firstElementChild;
    h.view.renderCards(); // a repaint (the display refresh) keeps the notice, and its button's focus
    expect($('card-content').firstElementChild).toBe(painted);
    go.click();
    expect(h.stopSession.place?.id).toBe('A');
    expect($('stoprefresh').hidden).toBe(false);
    expect($('tabs').hidden).toBe(false);
    expect($('card-content').textContent).toBe('載入到站時間…');
  });

  it('with one boarding side, shows no side tabs (the heading under the name is its subtitle), and the first control takes focus', () => {
    const h = harness();
    h.screen.selectPlace('B');
    expect($('tabs').hidden).toBe(true);
    h.view.focusStopSide();
    expect(document.activeElement).toBe($('stoprefresh'));
    h.screen.selectPlace('A'); // two sides: a choice, so the tabs
    expect($('tabs').hidden).toBe(false);
    h.view.focusStopSide();
    expect(document.activeElement).toBe($('tabs').querySelector('.tab[aria-pressed="true"]'));
  });

  it('sends a frame whose stop is gone to the map', () => {
    const h = harness();
    h.router.push({ kind: 'stop', placeId: 'Z', locationId: null, tab: null, camera: CAM, freeCamera: CAM, detent: 'half' } as never);
    h.router.show(h.router.nav.current, 'navigate');
    expect(h.router.nav.current.kind).toBe('map');
    expect(h.stopSession.place).toBeNull();
    expect(h.watches).toHaveLength(0);
  });

  it("opens a frame whose place id changed with newer data by its boarding side, under the place's id now", () => {
    const { screen, stopSession, router } = harness();
    const p = PLACES[0]!,
      side = p.locations[0]!.id;
    router.push({ ...screen.frameFor(p, side), placeId: 'place:its-old-id' });
    router.show(router.nav.current, 'back');
    expect(stopSession.place).toBe(p);
    expect(stopSession.selLoc).toBe(side);
    expect(router.nav.current).toMatchObject({ kind: 'stop', placeId: p.id, locationId: side });
  });

  it('opens Stop B over Stop A without A’s arrivals, and a side keeps the stop’s watch', async () => {
    const h = harness();
    await vi.dynamicImportSettled();
    h.screen.selectPlace('A');
    frame();
    answer(h.watches[0]!);
    $('tabs').querySelector<HTMLElement>('[data-id="a1"]')!.click();
    expect(h.stopSession.selLoc).toBe('a1');
    expect(h.log.slice(-4)).toEqual(['cancelCardRouteEntry', 'noteRecent', 'writeStop:sides', 'director:selection']);
    expect(h.watches).toHaveLength(1);
    $('peek-switch').click();
    expect(h.stopSession.selLoc).toBe('a2');
    h.screen.selectPlace('B');
    frame();
    expect(h.stopSession.place?.id).toBe('B');
    expect(h.stopSession.arrivals.result).toBeNull();
    expect(h.watches[0]!.log).toEqual(['start', 'stop']);
    expect(h.watches[1]!.log).toEqual(['start']);
    expect($('card-content').textContent).toBe('載入到站時間…');
  });

  it('↻ refreshes only an open stop with a watch', () => {
    const h = harness();
    h.screen.refreshStop();
    expect(h.watches).toHaveLength(0);
    h.screen.selectPlace('A');
    frame();
    $('stoprefresh').click();
    expect(h.watches[0]!.log).toEqual(['start', 'refresh']);
    expect(h.stopSession.arrivals.refresh).toEqual({ phase: 'loading' });
    expect($('stoprefresh').getAttribute('aria-busy')).toBe('true');
  });

  it('✕ sinks the sheet, then closes to the map over the side left; a stop opened in the window keeps it', () => {
    const h = harness();
    h.screen.selectPlace('A');
    frame();
    h.log.length = 0;
    $('closeplace').click();
    expect(h.log).toEqual(['cancelCardRouteEntry', 'setMapMode:free', 'stopBuses', 'ctl.closeTo', 'home.showStop', 'home.enter']);
    expect(h.stopSession.place).toBeNull();
    expect(h.stopSession.selLoc).toBe('a2'); // kept until the close finishes (Back ranks the zero-state sheet around it)
    expect(h.watches[0]!.log).toEqual(['start', 'stop']);
    expect(h.router.closing).toBe(true);
    expect($('sheet').classList.contains('is-leaving')).toBe(true);
    h.router.flushClose();
    expect(h.router.mounted).toBe('map');
    // flat over a2, as close as the free map was (15, so 16)
    expect(h.router.nav.current).toMatchObject({ kind: 'map', camera: { center: [PLACES[0]!.locations[1]!.lon, 25], zoom: 16, pitch: 0 } });
    expect(h.stopSession.selLoc).toBeNull();
    expect($('sheet').hidden).toBe(true);
    expect(location.hash).toBe('');

    h.screen.selectPlace('A');
    h.screen.closePlace();
    h.screen.selectPlace('B'); // flushes the close first, then opens B
    expect(h.router.mounted).toBe('stop');
    expect(h.stopSession.place?.id).toBe('B');
  });

  it('closes at once with closePlaceNow, releasing the session', () => {
    const h = harness();
    h.screen.selectPlace('A');
    frame();
    answer(h.watches[0]!);
    h.screen.closePlaceNow();
    expect(h.router.mounted).toBe('map');
    expect(h.stopSession).toMatchObject({ place: null, selLoc: null });
    expect(h.stopSession.arrivals.result).toBeNull();
    expect($('sheet').hidden).toBe(true);
  });

  it('Back restores the saved cards scroll and card focus once the arrivals render', () => {
    const h = harness();
    h.screen.selectPlace('A');
    const saved = { ...(h.router.nav.current as StopFrame), cardsScrollTop: 40, cardsScrollLeft: 0, focusKey: 'card:x' };
    h.router.replace(saved);
    h.router.push(MAP);
    h.router.show(h.router.nav.current, 'navigate');
    expect(h.stopSession.place).toBeNull(); // the map's mount released the stop
    h.router.back();
    h.router.show(h.router.nav.current, 'back');
    frame();
    expect(h.view.pendingStopFocus).toMatchObject({ placeId: 'A', key: 'card:x' });
    expect(h.view.pendingStopScroll).toMatchObject({ placeId: 'A', top: 40 });
    // The arrivals render: the saved scroll lands once; with no card yet, focus waits on the selected side (never the body).
    const cards = $('cards');
    answer(h.watches.at(-1)!);
    expect(h.view.pendingStopScroll).toBeNull();
    expect(cards.scrollTop).toBe(40);
    expect(document.activeElement?.getAttribute('data-id')).toBe('a2');
    expect(h.view.pendingStopFocus).toMatchObject({ key: 'card:x', fallbackKey: expect.any(String) });
    // A later render brings the card: focus still on the fallback moves to it, and the pending focus is done.
    $('card-content').innerHTML = '<button class="bus" data-focus-key="card:x">1</button>';
    h.view.focusPendingStop();
    expect(document.activeElement?.getAttribute('data-focus-key')).toBe('card:x');
    expect(h.view.pendingStopFocus).toBeNull();
  });

  it('drops Back’s pending work for another stop, a later navigation or another side', () => {
    const h = harness();
    h.screen.selectPlace('A');
    const epoch = h.router.epoch;
    h.view.pendingStopFocus = { placeId: 'B', key: 'card:x', epoch };
    h.view.focusPendingStop();
    expect(h.view.pendingStopFocus).toBeNull();
    h.view.pendingStopFocus = { placeId: 'A', key: 'card:x', epoch: epoch - 1 };
    h.view.focusPendingStop();
    expect(h.view.pendingStopFocus).toBeNull();
    frame();
    answer(h.watches[0]!);
    h.view.pendingStopScroll = { placeId: 'A', locationId: 'a1', epoch, top: 40, left: 0 };
    h.view.restorePendingStopScroll();
    expect(h.view.pendingStopScroll).toBeNull();
    expect($('cards').scrollTop).toBe(0);
    h.view.pendingStopScroll = { placeId: 'A', locationId: 'a2', epoch: epoch - 1, top: 40, left: 0 };
    h.view.restorePendingStopScroll();
    expect(h.view.pendingStopScroll).toBeNull();
    expect($('cards').scrollTop).toBe(0);
    // A navigating mount starts with none.
    h.view.pendingStopFocus = { placeId: 'A', key: 'card:x', epoch };
    h.screen.selectPlace('B');
    expect(h.view.pendingStopFocus).toBeNull();
  });
});
