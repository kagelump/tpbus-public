// @vitest-environment happy-dom
// features/search/screen (step 6.3): search's wiring on happy-dom with the real Router, the real search controller and keypad, and
// recorded Deps: entering Search as a destination (and not over a stop or route), leaving it, choosing a hit, the keypad's Escape and
// Back steps, the overlay's snapshot and the page's pointer listeners. The box and list themselves are search-feature-controller; what
// each Back press closes is back-chain; the browser flows are route-keypad, keyboard-journey and back-restore.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchScreenController, type SearchScreenDeps } from '../src/features/search/screen';
import { Router } from '../src/shell/router';
import type { CameraSnapshot, MapFrame, NavigationFrame } from '../src/core/navigation';
import { buildSearchIndex, type SearchHit, type SearchIndex } from '../src/core/search';
import { placeRowsHtml } from '../src/features/search/place-list';
import type { PlaceRow } from '../src/features/search/places';
import type { Place, StaticIndex } from '../src/core/types';

const CAM: CameraSnapshot = { center: [121.5, 25], zoom: 14, pitch: 0, bearing: 0 };
const MAP: MapFrame = { kind: 'map', camera: CAM };
const PAGE = `
  <div id="top"><div id="searchbox"><button id="q-back"></button><input id="q"><span id="q-caret"></span>
    <button id="q-keys"></button><button id="q-clear"></button></div></div>
  <ul id="results" hidden></ul><div id="searchstatus"></div><div id="routekeys"></div><div id="fabs"><button id="fab"></button></div>
  <div id="elsewhere"></div>`;
const PLACE = { id: 'P', name: '站', lat: 25, lon: 121.5, locations: [{ id: 'p1', lat: 25, lon: 121.5 }] } as unknown as Place;

function harness(over: Partial<SearchScreenDeps> = {}) {
  document.body.innerHTML = PAGE;
  const log: string[] = [];
  const router = new Router(MAP);
  const mounts: string[] = [];
  const screen = (kind: NavigationFrame['kind']) => ({ kind, mount: (f: NavigationFrame) => void mounts.push(`${kind}:${f.kind}`) });
  router.register({ map: screen('map'), search: screen('search'), stop: screen('stop'), route: screen('route') } as never);
  const rec =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push(args.length ? `${name}(${args.map(a => JSON.stringify(a)).join(', ')})` : name);
  const stopSession = { place: null as unknown };
  const follow = { riding: false, suspend: rec('follow.suspend') };
  const deps: SearchScreenDeps = {
    $: <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T,
    searchIndex: () => ({ places: [], routes: [] }) as unknown as SearchIndex,
    uiLang: () => 'zh-Hant',
    settings: { get: () => ({ keypadSide: 'right' }) },
    dataLoaded: () => true,
    dataReady: Promise.resolve(),
    routeKeyCatalog: () => null,
    catIndex: () => ({ visitsByLocation: {} }) as unknown as StaticIndex,
    placeOf: id => (id === 'P' ? PLACE : undefined),
    userFix: () => null,
    locationService: { state: { get: () => ({ fix: null, heading: null, permission: 'prompt', watching: false }) as never } },
    homeStore: { favorites: () => [] },
    haptic: () => {},
    follow,
    rideSearchActive: () => false,
    closeRideSearch: rec('closeRideSearch'),
    searchEscape: rec('searchEscape'),
    router,
    goBack: rec('goBack'),
    flushPendingClose: rec('flushPendingClose'),
    syncCurrentFrame: rec('syncCurrentFrame'),
    syncScreenState: rec('syncScreenState'),
    updateNavControls: rec('updateNavControls'),
    syncBrowserBackArmed: rec('syncBrowserBackArmed'),
    snapshotCamera: () => CAM,
    cameraSnapshot: c => ({ ...c, center: [c.center[0], c.center[1]] }) as CameraSnapshot,
    focusKeyIn: () => undefined,
    setText: (el, t) => void (el.textContent = t),
    ctl: { hasPlace: false, free: null },
    adapter: { stops: { setContext: rec('stops.setContext') } },
    homeCtl: { syncCardLanes: () => {} },
    stopSession,
    routeScreen: { open: rec('routeScreen.open') },
    stopScreen: { selectPlace: rec('stopScreen.selectPlace') },
    stopView: { focusStopSide: rec('stopView.focusStopSide') },
    ...over,
  };
  const s = new SearchScreenController(deps);
  return { s, log, router, mounts, stopSession, follow, deps };
}
const routeHit = { kind: 'route', routeId: 'R1', routeIds: ['R1'], routeName: '307', routeNameEn: '307' } as unknown as SearchHit;
const stopHit = { kind: 'place', placeId: 'P' } as unknown as SearchHit;

describe('features/search screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('builds the keypad and the search box over the page, and hands their Escape to the Back chain', () => {
    const h = harness();
    expect(h.s.qi.id).toBe('q');
    expect(h.s.res.id).toBe('results');
    h.s.qi.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(h.log).toContain('searchEscape(false)');
  });
  it('enters Search as a destination for a typed query, and updates it in place after', () => {
    const h = harness();
    h.s.qi.value = '  ';
    h.s.enterNavigation();
    expect(h.router.nav.stack).toHaveLength(0);
    h.s.qi.value = '307';
    h.s.enterNavigation();
    expect(h.router.nav.current).toMatchObject({ kind: 'search', query: '307', camera: CAM, focusKey: 'q' });
    expect(h.router.nav.stack).toHaveLength(1);
    expect(h.log).toEqual(['flushPendingClose', 'syncCurrentFrame', 'syncScreenState', 'updateNavControls', 'syncBrowserBackArmed']);
    h.s.qi.value = '3070';
    h.s.enterNavigation();
    expect(h.router.nav.current).toMatchObject({ kind: 'search', query: '3070' });
    expect(h.router.nav.stack).toHaveLength(1);
  });
  it('stays a transient overlay over an open stop', () => {
    const h = harness();
    h.stopSession.place = { id: 'P' };
    h.s.qi.value = '307';
    h.s.enterNavigation();
    expect(h.router.nav.current.kind).toBe('map');
  });
  it('names the city on rows in more than one once the outlines are in, redrawing a list already open', async () => {
    vi.useRealTimers();
    const place = (id: string, lat: number, lon: number) =>
      ({ id, name: '市政府', lat, lon, locations: [{ id, address: '', bearing: 'E', lat, lon }] }) as unknown as Place;
    const index = buildSearchIndex({ routes: {}, visitsByLocation: {} } as unknown as StaticIndex, [
      place('tpe:L1', 25.0409, 121.5655),
      place('txg:L1', 24.162, 120.6483),
    ]);
    const { s } = harness({ searchIndex: () => index });
    s.qi.value = '市政府';
    s.qi.focus();
    expect(s.res.textContent).toContain('1 個站位');
    expect(s.res.textContent).not.toContain('臺北市 ·');
    await vi.waitFor(() => expect(s.res.textContent).toContain('臺北市 · 1 個站位'));
    expect(s.res.textContent).toContain('臺中市 · 1 個站位');
  });

  it('lists a place the data has twice once', async () => {
    vi.useRealTimers();
    const place = (key: string, lat: number) =>
      ({
        key,
        kind: 'poi',
        name: '市政府',
        sub: '信義區',
        lat,
        lon: 121.5645,
        distM: null,
        inArea: true,
        credit: '',
      }) as unknown as PlaceRow;
    const { s } = harness({
      places: {
        state: 'ready',
        ensure: async () => {},
        search: () => [place('a', 25.0375), place('b', 25.03758), place('c', 25.0385)],
        html: rows => placeRowsHtml(rows, 'zh-Hant'),
        refine: async () => false,
        retry: () => {},
      },
    });
    s.qi.value = '市政府';
    s.qi.focus();
    await vi.waitFor(() => expect(s.res.querySelectorAll('.place-hit')).toHaveLength(2));
  });

  it('with no location, tells two shops of a chain apart by the stop each is near; with one, by distance', async () => {
    vi.useRealTimers();
    const shop = (key: string, lat: number) =>
      ({
        key,
        kind: 'poi',
        name: '全家',
        sub: '信義區 · 臺北市',
        lat,
        lon: 121.5645,
        distM: null,
        inArea: true,
        credit: '',
      }) as unknown as PlaceRow;
    const stops = [
      { p: { name: '甲站', nameEn: 'A', lat: 25.0375, lon: 121.5645 } },
      { p: { name: '乙站', nameEn: 'B', lat: 25.0475, lon: 121.5645 } },
    ].map(e => ({ ...e, k: '', kEn: '', aliases: [], a: '' }));
    const places = {
      state: 'ready' as const,
      ensure: async () => {},
      search: () => [shop('a', 25.0375), shop('b', 25.0475)],
      html: (rows: readonly PlaceRow[]) => placeRowsHtml(rows, 'zh-Hant'),
      retry: () => {},
      refine: async () => false,
    };
    const { s } = harness({ places, searchIndex: () => ({ places: stops, routes: [] }) as unknown as SearchIndex });
    s.qi.value = '全家';
    s.qi.focus();
    await vi.waitFor(() => expect(s.res.textContent).toContain('甲站附近 · 信義區'));
    expect(s.res.textContent).toContain('乙站附近 · 信義區');
  });

  it('gives the search what the English rows need from the lazy code', async () => {
    const m = await import('../src/features/search/rows-apart');
    expect(m).toMatchObject({ cityOf: expect.any(Function), spotEn: expect.any(Function), streetEn: expect.any(Function) });
  });

  it('does not redraw the loading line for the outlines while the stop data is still on its way', async () => {
    vi.useRealTimers();
    const { s } = harness({ dataLoaded: () => false, dataReady: new Promise(() => {}) });
    s.qi.value = '市政府';
    s.qi.focus();
    const line = s.res.textContent;
    expect(line).toContain('載入站牌資料中');
    await import('../src/core/stop-city');
    await new Promise(r => setTimeout(r, 20));
    expect(s.res.textContent).toBe(line);
  });

  it('leaves search: the query and keypad go, and a search destination goes back', () => {
    const h = harness();
    h.s.qi.value = '307';
    h.s.exitSearch();
    expect(h.s.qi.value).toBe('');
    expect(h.log).not.toContain('goBack');
    h.router.mount('search');
    h.s.qi.value = '307';
    h.s.exitSearch();
    expect(h.log).toContain('goBack');
  });
  it('leaves search to the ride search panel while riding', () => {
    const h = harness({ rideSearchActive: () => true });
    h.s.qi.value = '307';
    h.s.exitSearch();
    expect(h.log).toEqual(['closeRideSearch']);
    expect(h.s.qi.value).toBe('307');
  });
  it('closes search for Home or Locate: to the map, shown as a close', () => {
    const h = harness();
    h.s.qi.value = '307';
    h.s.enterNavigation();
    h.router.mount('search');
    h.s.closeSearchForAction();
    expect(h.s.qi.value).toBe('');
    expect(h.router.nav).toMatchObject({ current: { kind: 'map' }, stack: [] });
    expect(h.mounts).toEqual(['map:map']);
  });
  it('chooses a route hit (suspending a ride) and a stop hit', () => {
    const h = harness();
    h.follow.riding = true;
    h.s.chooseHit(routeHit);
    expect(h.log).toEqual([
      'follow.suspend',
      'routeScreen.open("R1", , {"source":"search","near":null,"badge":{"name":"307","nameEn":"307"}})',
    ]);
    h.log.length = 0;
    h.follow.riding = false;
    h.s.chooseHit(stopHit);
    // closing the list clears the map's search marks, once
    expect(h.log).toEqual([
      'syncCurrentFrame',
      'stops.setContext({"search":null})',
      'stopScreen.selectPlace("P")',
      'stopView.focusStopSide',
    ]);
    h.log.length = 0;
    h.s.chooseHit({ kind: 'place', placeId: 'gone' } as unknown as SearchHit);
    expect(h.log).toEqual(['syncCurrentFrame']);
  });
  it('snapshots the overlay with the free camera under an open stop', () => {
    const free = { center: [121.6, 25.1], zoom: 12, pitch: 0, bearing: 0 } as never;
    const h = harness({ ctl: { hasPlace: true, free } });
    h.s.qi.value = '307';
    expect(h.s.overlayState()).toMatchObject({ kind: 'search', query: '307', camera: { center: [121.6, 25.1] }, focusKey: 'q' });
  });
  it('a press outside search goes back from the search destination, but not on ◎, and closes the list elsewhere', () => {
    const h = harness();
    document.getElementById('elsewhere')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(h.log).not.toContain('goBack');
    h.router.mount('search');
    document.getElementById('fab')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(h.log).not.toContain('goBack');
    document.getElementById('q')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(h.log).not.toContain('goBack');
    document.getElementById('elsewhere')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(h.log).toContain('goBack');
  });
});
