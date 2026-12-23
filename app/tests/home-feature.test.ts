// @vitest-environment happy-dom
// features/home (step 6.2): the zero-state sheet's session on the free map (HomeController), the chrome that rides on it (HomeChrome),
// their pure decisions (model) and the sheet's live-times watch (HomePanel's `watch` seam), on happy-dom through recorded Deps. The
// ranking is tests/zero-state.test.ts, the rendering tests/home-sheet.test.ts; the browser flows are zero-state-sheet, favourites-flow
// and keyboard-journey.
import { describe, expect, it } from 'vitest';
import { HomeController, type HomeControllerDeps } from '../src/features/home/controller';
import { HomeChrome } from '../src/features/home/chrome';
import { HomePanel, type HomePanelDeps } from '../src/features/home/view';
import { cardLanesSide, homeFabFade } from '../src/features/home/model';
import { RecentsStore } from '../src/core/recents';
import { NO_MARKS } from '../src/core/zero-state';
import type { NavigationFrame } from '../src/core/navigation';
import type { ArrivalsResult, Place, StaticIndex, StopLocation } from '../src/core/types';
import type { CameraIntent } from '../src/presentation/camera-director';

const loc = (id: string, lat: number, lon: number): StopLocation => ({ id, name: '站', address: '', lat, lon, bearing: '' });
const L1 = loc('tpe:L1', 25.03, 121.5),
  L2 = loc('tpe:L2', 25.03, 121.5003),
  FAR = loc('tpe:L9', 25.2, 121.7);
const PLACES = [
  { id: 'P1', name: '甲站', lat: 25.03, lon: 121.5, locations: [L1, L2] },
  { id: 'P9', name: '遠站', lat: 25.2, lon: 121.7, locations: [FAR] },
] as unknown as Place[];
const INDEX = {
  builtAt: 1,
  locations: { [L1.id]: L1, [L2.id]: L2, [FAR.id]: FAR },
  routes: {},
  sequences: {},
  visitsByLocation: { [L1.id]: [], [L2.id]: [], [FAR.id]: [] },
} as unknown as StaticIndex;
const placeAt = (id: string) => PLACES.find(p => p.locations.some(l => l.id === id));
const MAP = { kind: 'map', camera: { center: [121.5, 25.03], zoom: 16, pitch: 0, bearing: 0 } } as NavigationFrame;

function memoryKv() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

function harness(over: Partial<HomeControllerDeps> = {}) {
  const log: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const intents: CameraIntent[] = [];
  const lanes: { ids: string[]; resolve(m: Map<string, unknown>): void }[] = [];
  const platforms: { ids: string[]; resolve(fs: unknown[]): void }[] = [];
  const crossings: { pts: unknown[]; resolve(fs: unknown[]): void }[] = [];
  const s = {
    mounted: 'map' as string | null,
    frame: MAP,
    place: null as { id: string } | null,
    selLoc: null as string | null,
    shown: true,
    detent: 1 as -1 | 0 | 1,
    leaving: false,
    searching: false,
    sheetHidden: true,
    mode: 'free',
    placeRanks: true,
    camera: { center: [121.5, 25.03] as [number, number], zoom: 16, pitch: 0, bearing: 0 },
  };
  const recents = new RecentsStore(memoryKv() as never);
  const deps: HomeControllerDeps = {
    router: {
      get mounted() {
        return s.mounted;
      },
      nav: {
        get current() {
          return s.frame;
        },
      },
    },
    stopSession: {
      get place() {
        return s.place;
      },
      get selLoc() {
        return s.selLoc;
      },
    },
    home: {
      get isShown() {
        return s.shown;
      },
      get detent() {
        return s.detent;
      },
      show: (stop = 1) => void log.push(`home.show:${stop}`),
      hide: () => void log.push('home.hide'),
      visibleHeight: () => (s.shown ? 180 : 0),
      mapZoom: z => void log.push(`home.mapZoom:${z}`),
      showPlace: at => {
        log.push(`home.showPlace:${at.lat},${at.lon}`);
        return s.placeRanks;
      },
    },
    sheetLeaving: () => s.leaving,
    searching: () => s.searching,
    stopSheetHidden: () => s.sheetHidden,
    homeHeight: (h, p) => void log.push(`homeHeight:${h}:${p}`),
    mapIntent: { writeHome: p => void writes.push(p as Record<string, unknown>) },
    geo: {
      lanesFor: ids =>
        new Promise(resolve => {
          lanes.push({ ids, resolve: m => resolve(m as never) });
        }),
      platformsFor: ids =>
        new Promise(resolve => {
          platforms.push({ ids, resolve: fs => resolve(fs as never) });
        }),
      crossingsNear: pts =>
        new Promise(resolve => {
          crossings.push({ pts, resolve: fs => resolve(fs as never) });
        }),
    },
    cameraDirector: {
      request: i => {
        intents.push(i);
        return Promise.resolve('completed' as never);
      },
    },
    camera: () => ({ ...s.camera }) as never,
    framing: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    viewport: () => ({ w: 400, h: 800 }),
    topBarPx: () => 60,
    journeyBottomPx: () => 0,
    mapMode: () => s.mode,
    setMapMode: m => {
      s.mode = m;
      log.push(`setMapMode:${m}`);
    },
    catIndex: () => INDEX,
    placeAt,
    recents,
    ...over,
  };
  return { c: new HomeController(deps), s, log, writes, intents, lanes, platforms, crossings, recents };
}

const flush = () => new Promise(r => setTimeout(r, 0));

describe('features/home model', () => {
  it('draws the card in view’s lanes only on the plain map', () => {
    const plain = { mapMounted: true, stopOpen: false, leaving: false, shown: true, searching: false, cardInView: 'a' };
    expect(cardLanesSide(plain)).toBe('a');
    expect(cardLanesSide({ ...plain, mapMounted: false })).toBeNull();
    expect(cardLanesSide({ ...plain, stopOpen: true })).toBeNull();
    expect(cardLanesSide({ ...plain, leaving: true })).toBeNull();
    expect(cardLanesSide({ ...plain, shown: false })).toBeNull();
    expect(cardLanesSide({ ...plain, searching: true })).toBeNull();
    expect(cardLanesSide({ ...plain, cardInView: null })).toBeNull();
    expect(cardLanesSide({ ...plain, stationOpen: true })).toBeNull();
  });
  it('fades the FABs out between mid and full', () => {
    expect(homeFabFade(0, -1)).toBe(0);
    expect(homeFabFade(300, 1)).toBe(0);
    expect(homeFabFade(300, 0)).toBe(0);
    expect(homeFabFade(300, -0.5)).toBeCloseTo(0.8);
    expect(homeFabFade(300, -1)).toBe(1);
  });
});

describe('HomeController', () => {
  it('shows the sheet on the free map at its own detent, else at peek, and hides it elsewhere', () => {
    const h = harness();
    h.s.detent = -1;
    h.c.syncHome();
    expect(h.log).toEqual(['home.show:-1', 'homeHeight:180:-1']);
    h.log.length = 0;
    h.s.shown = false;
    h.c.syncHome();
    expect(h.log[0]).toBe('home.show:1');
    h.log.length = 0;
    h.s.mounted = 'stop';
    h.s.frame = { kind: 'stop' } as NavigationFrame;
    h.s.sheetHidden = false; // the stop sheet owns the chrome
    h.c.syncHome();
    expect(h.log).toEqual(['home.hide']);
  });
  it('leaves the sheet alone while a stop closes', () => {
    const h = harness();
    h.s.leaving = true;
    h.c.syncHome();
    expect(h.log).toEqual([]);
    expect(h.writes).toEqual([]);
  });
  it('an open MRT station is the one selected thing: the card in view keeps a plain dot, no lanes, until the station closes', () => {
    const h = harness();
    h.c.marks({ ...NO_MARKS, active: L1.id, starred: [L2.id] });
    h.writes.length = 0;
    h.c.station({ lat: 25.04, lon: 121.51 });
    expect(h.log).toContain('home.showPlace:25.04,121.51');
    expect(h.writes).toContainEqual({ marks: { active: null, starred: [L2.id] } });
    expect(h.writes).toContainEqual({ laneFocus: { location: null, colorIndex: expect.any(Number) } });
    expect(h.c.cardLanes).toBeNull();
    // the sheet's new card in view, the station still open
    h.writes.length = 0;
    h.c.marks({ ...NO_MARKS, active: L2.id });
    expect(h.writes).toEqual([{ marks: { ...NO_MARKS, active: null } }]);
    expect(h.c.cardInView).toBe(L2.id);
    // closed: the card in view's highlight and lanes come back
    h.writes.length = 0;
    h.c.station(null);
    expect(h.writes[0]).toEqual({ marks: { ...NO_MARKS, active: L2.id } });
    expect(h.c.cardLanes).toBe(L2.id);
  });
  it('an opened station the sheet ranks around takes the map off you: ◎ is free again, so the next tap ranks the sheet around you', () => {
    const h = harness();
    h.s.mode = 'centered';
    h.s.placeRanks = false; // a station near you: 3D follow or centred stays
    h.c.station({ lat: 25.04, lon: 121.51 });
    h.c.station(null);
    expect(h.s.mode).toBe('centered');
    h.s.placeRanks = true;
    h.c.station({ lat: 25.04, lon: 121.51 });
    expect(h.s.mode).toBe('free');
  });
  it('marks the card in view and draws its lanes, dropping an answer for a card no longer in view or under an open stop', async () => {
    const h = harness();
    h.c.marks({ ...NO_MARKS, active: L1.id });
    expect(h.c.cardInView).toBe(L1.id);
    expect(h.c.cardLanes).toBe(L1.id);
    expect(h.writes[0]).toEqual({ marks: { ...NO_MARKS, active: L1.id } });
    expect(h.writes[1]).toEqual({ laneFocus: { location: L1, colorIndex: expect.any(Number) } });
    expect(h.lanes.map(l => l.ids)).toEqual([[L1.id]]);
    const m1 = new Map([[L1.id, []]]);
    h.lanes[0]!.resolve(m1);
    await flush();
    expect(h.writes.at(-1)).toEqual({ lanes: m1 });

    // The card moves on before the lanes arrive: the old answer is dropped.
    h.c.marks({ ...NO_MARKS, active: L2.id });
    h.c.marks({ ...NO_MARKS, active: FAR.id });
    const before = h.writes.length;
    h.lanes[1]!.resolve(new Map());
    await flush();
    expect(h.writes.length).toBe(before);
    // A stop opens before they arrive: dropped too.
    h.s.place = { id: 'P9' };
    h.lanes[2]!.resolve(new Map());
    await flush();
    expect(h.writes.length).toBe(before);
  });
  it('clears the lanes under search and does not rewrite them when nothing changed', () => {
    const h = harness();
    h.c.marks({ ...NO_MARKS, active: L1.id });
    const n = h.writes.length;
    h.c.syncCardLanes();
    expect(h.writes.length).toBe(n);
    h.s.searching = true;
    h.c.syncCardLanes();
    expect(h.c.cardLanes).toBeNull();
    expect(h.writes.slice(-2)).toEqual([{ laneFocus: { location: null, colorIndex: expect.any(Number) } }, { islands: [], crossings: [] }]);
    expect(h.lanes.length).toBe(1);
  });
  it('draws the card in view’s bus platforms and the crossings near it, and leaves an open stop’s alone', async () => {
    const h = harness();
    h.c.marks({ ...NO_MARKS, active: L1.id });
    expect(h.platforms.map(p => p.ids)).toEqual([[L1.id]]);
    expect(h.crossings.map(c => c.pts)).toEqual([[L1]]);
    const isl = [{ id: 1, coords: [], locs: [L1.id] }],
      zebra = [{ coords: [[121.5, 25.03]] }];
    h.platforms[0]!.resolve(isl);
    h.crossings[0]!.resolve(zebra);
    await flush();
    expect(h.writes.slice(-2)).toEqual([{ islands: isl }, { crossings: zebra }]);
    // The card moves on before they arrive: dropped.
    h.c.marks({ ...NO_MARKS, active: L2.id });
    h.c.marks({ ...NO_MARKS, active: FAR.id });
    let before = h.writes.length;
    h.platforms[1]!.resolve(isl);
    h.crossings[1]!.resolve(zebra);
    await flush();
    expect(h.writes.length).toBe(before);
    // A stop opens: an answer for the card is dropped, and the stop's own are not cleared.
    h.s.place = { id: 'P9' };
    h.platforms[2]!.resolve(isl);
    await flush();
    expect(h.writes.length).toBe(before);
    h.s.mounted = 'stop';
    h.c.syncCardLanes();
    expect(h.writes.slice(before)).toEqual([{ laneFocus: { location: null, colorIndex: expect.any(Number) } }]);
    // Back on the plain map with no card: cleared.
    h.s.place = null;
    h.s.mounted = 'map';
    h.c.marks({ ...NO_MARKS, active: L1.id });
    before = h.writes.length;
    h.c.marks(NO_MARKS);
    expect(h.writes.slice(before).at(-1)).toEqual({ islands: [], crossings: [] });
  });
  it('asks for the card’s platforms and crossings only at street zoom, and again when the map comes to rest there', () => {
    const h = harness();
    h.s.camera = { ...h.s.camera, zoom: 15.5 };
    h.c.marks({ ...NO_MARKS, active: L1.id });
    expect(h.lanes).toHaveLength(1);
    expect(h.platforms).toHaveLength(0);
    expect(h.crossings).toHaveLength(0);
    h.c.mapZoom(15.5);
    expect(h.platforms).toHaveLength(0);
    h.c.mapZoom(16);
    expect(h.platforms.map(p => p.ids)).toEqual([[L1.id]]);
    expect(h.crossings).toHaveLength(1);
    h.c.mapZoom(17); // the same card at street zoom still: not asked again
    expect(h.platforms).toHaveLength(1);
    const before = h.writes.length;
    h.c.mapZoom(15.9);
    expect(h.writes.slice(before)).toEqual([{ islands: [], crossings: [] }]);
    // Between rests (Back to a frame restored zoomed out, after a rest at street zoom): the camera now decides, not the last rest.
    h.c.mapZoom(17);
    h.s.camera = { ...h.s.camera, zoom: 15 };
    h.c.marks({ ...NO_MARKS, active: L2.id });
    expect(h.platforms.map(p => p.ids)).toEqual([[L1.id], [L1.id]]);
  });
  it('moves the map to a card at rest only when it is off screen, on the map screen and not in 3D', () => {
    const h = harness();
    h.c.revealCard(L1.id); // at the centre: nothing to do
    expect(h.intents).toEqual([]);
    h.s.mode = 'follow';
    h.c.revealCard(FAR.id);
    expect(h.log).toContain('setMapMode:free');
    expect(h.intents).toHaveLength(1);
    expect(h.intents[0]).toMatchObject({ source: 'reveal', owns: ['center'], animation: 'ease', durationMs: 400 });
    h.s.mode = '3d';
    h.c.revealCard(FAR.id);
    h.s.mode = 'free';
    h.s.mounted = 'stop';
    h.c.revealCard(FAR.id);
    h.s.mounted = 'map';
    h.c.revealCard('tpe:gone');
    expect(h.intents).toHaveLength(1);
  });
  it('a settle with the card marked centres it in the map left above the sheet, over the sheet spring', () => {
    const h = harness();
    h.c.revealCard(L1.id, 520, 400); // at the screen's centre, but under a 400 px sheet: moved up into the band above it
    expect(h.intents).toHaveLength(1);
    expect(h.intents[0]).toMatchObject({ source: 'reveal', owns: ['center'], animation: 'ease', durationMs: 520 });
    const lat = (h.intents[0]!.target.center as [number, number])[1];
    expect(lat).toBeLessThan(L1.lat); // the camera goes south, so the stop rises on screen
    // Already in view, it still goes to the middle of the band (a plain reveal would leave it).
    h.s.camera = { ...h.s.camera, center: [121.5, lat] };
    h.c.revealCard(L1.id, 520, 400);
    expect(h.intents).toHaveLength(2);
    h.c.revealCard(L1.id);
    expect(h.intents).toHaveLength(2);
    // The sheet jumps (reduced motion): so does the map, still to the middle of the band.
    h.c.revealCard(L1.id, 0, 150);
    expect(h.intents[2]).toMatchObject({ source: 'reveal', owns: ['center'], animation: 'instant' });
  });
  it('notes one 最近 entry per stop, by boarding side, and a route by direction', () => {
    const h = harness();
    h.s.frame = { kind: 'stop' } as NavigationFrame;
    h.s.selLoc = L1.id;
    h.c.noteRecent();
    h.s.selLoc = L2.id; // the same stop's other side replaces it
    h.c.noteRecent();
    h.s.frame = { kind: 'route', routeId: 'tpe:R1', direction: 1 } as NavigationFrame;
    h.c.noteRecent();
    expect(h.recents.list().map(e => [e.kind, e.id])).toEqual([
      ['route', 'tpe:R1'],
      ['stop', L2.id],
    ]);
  });
});

describe('HomeChrome', () => {
  it('sets the heights and fades the FABs while the zero-state sheet owns the bottom chrome', () => {
    document.body.innerHTML = '<div id="sheet" hidden></div><div id="fabs"></div>';
    const log: string[] = [];
    let leaving = false;
    const chrome = new HomeChrome({
      sheetLeaving: () => leaving,
      syncBrowserBackArmed: () => void log.push('back'),
    });
    const root = document.documentElement.style,
      fabs = document.getElementById('fabs')!;
    chrome.height(400, -1);
    expect(root.getPropertyValue('--home-h')).toBe('400px');
    expect(root.getPropertyValue('--sheet-h')).toBe('400px');
    expect(fabs.classList.contains('covered')).toBe(true);
    expect(fabs.style.opacity).toBe('0');
    expect(log).toEqual(['back']);
    chrome.height(180, 1, false); // a frame of a drag: Back is re-armed only at rest
    expect(fabs.style.opacity).toBe('');
    expect(fabs.classList.contains('covered')).toBe(false);
    expect(log).toEqual(['back']);
    // The stop sheet is up: it owns --sheet-h and the FABs, unless it is leaving.
    document.getElementById('sheet')!.hidden = false;
    chrome.height(250, 0);
    expect(root.getPropertyValue('--home-h')).toBe('250px');
    expect(root.getPropertyValue('--sheet-h')).toBe('180px');
    leaving = true;
    chrome.height(250, 0);
    expect(root.getPropertyValue('--sheet-h')).toBe('250px');
  });
});

const HOME_DOM =
  '<div id="fabs"><button id="home-fab" hidden></button></div>' +
  '<div id="home" hidden><button id="home-handle"></button><div id="home-glance"></div><div id="home-tabs" inert>' +
  '<div id="home-tabbar"></div><div id="home-panel"></div></div></div>';

describe('HomePanel live times', () => {
  const visit = [{ routeId: 'ntpc:1' }];
  const NTPC_INDEX = { ...INDEX, visitsByLocation: { [L1.id]: visit, [L2.id]: visit, [FAR.id]: visit } } as unknown as StaticIndex;
  it('watches the sides it shows with a home watch on their city while shown, and stops it when hidden', () => {
    document.body.innerHTML = HOME_DOM;
    const watches: { request: Parameters<HomePanelDeps['watch']>[0]; log: string[]; h: Parameters<HomePanelDeps['watch']>[1] }[] = [];
    const panel = new HomePanel({
      watch: (request, h) => {
        const w = { request, h, log: [] as string[] };
        watches.push(w);
        return { start: () => void w.log.push('start'), stop: () => void w.log.push('stop'), retryNow: () => {} };
      },
      data: () => ({
        index: NTPC_INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => [L1.id],
      recents: new RecentsStore(memoryKv() as never),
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
    expect(watches).toHaveLength(1);
    expect(watches[0]!.request.purpose).toBe('home');
    expect(watches[0]!.request.locationIds).toContain(L1.id);
    expect(watches[0]!.request.city).toBe('ntpc'); // every side shown is served by New Taipei routes only
    expect(watches[0]!.log).toEqual(['start']);
    // A first poll that fails says the times are unavailable instead of loading for ever.
    expect(document.getElementById('home')!.textContent).not.toContain('暫時無法取得到站時間');
    watches[0]!.h.onError(new Error('offline'));
    expect(document.getElementById('home')!.textContent).toContain('暫時無法取得到站時間');
    watches[0]!.h.onResult({
      arrivals: [],
      sourceUpdatedAt: 1,
      fetchedAt: 1,
      provider: 'fixture',
      simulated: true,
      fromReuse: false,
    } as unknown as ArrivalsResult);
    panel.paint();
    expect(watches).toHaveLength(1); // the same sides keep the same watch
    panel.hide();
    expect(watches[0]!.log).toEqual(['start', 'stop']);
  });

  it('Retry for stops that did not load: asks again once, keeps focus on the button and says how it ended', async () => {
    document.body.innerHTML = HOME_DOM;
    const said: string[] = [];
    let failed = true,
      finish = () => {},
      asks = 0;
    const regions = {
      arriving: false,
      failedAt: () => failed,
      retry: () => {
        asks++;
        regions.arriving = true;
        panel.paint();
        return new Promise<void>(r => (finish = r));
      },
    };
    const panel = new HomePanel({
      watch: () => ({ start: () => {}, stop: () => {}, retryNow: () => {} }),
      data: () => ({ index: INDEX, places: [], locToPlace: new Map() }),
      favorites: () => [],
      recents: new RecentsStore(memoryKv() as never),
      lang: () => 'en',
      regions,
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: () => {},
      onActiveCard: () => {},
      latestFix: () => null,
      announce: t => void said.push(t),
    });
    panel.origin = { lat: 24.162, lon: 120.6483, accuracyM: 20, source: 'you' };
    panel.show(1);
    const btn = () => document.querySelector<HTMLButtonElement>('#home-glance [data-home-action="retry-stops"]')!;
    btn().focus();
    btn().click();
    btn().click(); // already trying
    expect([asks, btn().textContent, document.activeElement === btn()]).toEqual([1, 'Retrying…', true]);
    regions.arriving = false;
    finish();
    await new Promise(r => setTimeout(r));
    btn().click();
    failed = regions.arriving = false;
    finish();
    await new Promise(r => setTimeout(r));
    expect(said).toEqual(["Some stops here couldn't be loaded", 'Stops loaded']);
    panel.hide();
  });

  it('a failed poll keeps the times under a note, said once; back online asks at once, only when the last poll failed', () => {
    document.body.innerHTML = HOME_DOM;
    const said: string[] = [],
      retries: number[] = [];
    const handlers: Parameters<HomePanelDeps['watch']>[1][] = [];
    let favorites = [L1.id];
    const panel = new HomePanel({
      watch: (_r, h) => {
        const i = handlers.push(h) - 1;
        return { start: () => {}, stop: () => {}, retryNow: () => void retries.push(i) };
      },
      data: () => ({
        index: INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => favorites,
      recents: new RecentsStore(memoryKv() as never),
      lang: () => 'en',
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: () => {},
      onActiveCard: () => {},
      latestFix: () => null,
      announce: t => void said.push(t),
    });
    const noted = () => document.getElementById('home-glance')!.textContent!.includes('Update failed; showing data fetched');
    const answer = { arrivals: [], sourceUpdatedAt: 1, fetchedAt: Date.now() } as unknown as ArrivalsResult;
    panel.show(1);
    handlers[0]!.onResult(answer);
    panel.retryNow();
    expect([noted(), retries]).toEqual([false, []]); // the times are good: they keep their schedule
    handlers[0]!.onError(new Error('offline'));
    handlers[0]!.onError(new Error('offline'));
    expect([noted(), said]).toEqual([true, ['Update failed']]);
    panel.retryNow();
    expect(retries).toEqual([0]);
    // Other sides while the polls still fail: the note stays.
    favorites = [L1.id, FAR.id];
    panel.refresh();
    expect([handlers.length, noted()]).toEqual([2, true]);
    handlers[1]!.onResult(answer);
    expect(noted()).toBe(false);
    // Left and come back to: the same old times, still under the note.
    handlers[1]!.onError(new Error('offline'));
    panel.hide();
    panel.show(1);
    expect(noted()).toBe(true);
    panel.hide();
  });

  it('put away (#465): hidden and inert, its live times paused and the Nearby FAB up; the FAB brings it back at peek', () => {
    document.body.innerHTML = HOME_DOM;
    const log: string[] = [];
    const reveals: unknown[][] = [];
    const heights: number[] = [];
    let marks = NO_MARKS;
    const panel = new HomePanel({
      watch: () => ({ start: () => void log.push('start'), stop: () => void log.push('stop'), retryNow: () => {} }),
      data: () => ({
        index: INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => [L1.id],
      recents: new RecentsStore(memoryKv() as never),
      lang: () => 'en',
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: h => void heights.push(h),
      onActiveCard: (...a) => void reveals.push(a),
      latestFix: () => null,
      announce: () => {},
      onMarks: m => void (marks = m),
    });
    const home = document.getElementById('home')!,
      fab = document.getElementById('home-fab') as HTMLButtonElement;
    panel.show(1);
    expect(log).toEqual(['start']);
    expect(fab.hidden).toBe(true); // no second way back while the sheet shows
    expect(marks.starred).toEqual([L1.id]);

    panel.settle(2); // happy-dom has no reduced motion: settle the animation's frames
    return new Promise<void>(done => {
      const wait = () => {
        if (panel.detent !== 2 || fab.hidden) return void requestAnimationFrame(wait);
        expect(heights.at(-1)).toBe(0);
        expect(panel.visibleHeight()).toBe(0);
        expect(home.classList.contains('is-put-away')).toBe(true);
        expect(home.hasAttribute('inert')).toBe(true);
        expect(log).toEqual(['start', 'stop']); // no live times for a sheet off the screen
        expect(fab.getAttribute('aria-label')).toBe('Bring back the stops panel');
        expect(marks.active).toBeNull(); // the card in view is not on screen; the stars stay
        expect(marks.starred).toEqual([L1.id]);

        fab.focus();
        fab.click();
        expect(panel.detent).toBe(1);
        expect(home.hasAttribute('inert')).toBe(false);
        expect(home.classList.contains('is-put-away')).toBe(false);
        expect(fab.hidden).toBe(true);
        expect(document.activeElement?.id).toBe('home-handle'); // focus follows the sheet back
        expect(log).toEqual(['start', 'stop', 'start']); // live times again
        // Back at peek, the card in view is marked again; the map stays where the rider left it (the FAB is not a pan).
        queueMicrotask(() => {
          expect(marks.active).not.toBeNull();
          expect(reveals).toEqual([]);
          done();
        });
      };
      wait();
    });
  });

  it('hidden while put away (a stop opens), it comes back at peek with its live times', () => {
    document.body.innerHTML = HOME_DOM;
    const log: string[] = [];
    const panel = new HomePanel({
      watch: () => ({ start: () => void log.push('start'), stop: () => void log.push('stop'), retryNow: () => {} }),
      data: () => ({
        index: INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => [L1.id],
      recents: new RecentsStore(memoryKv() as never),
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
    const fab = document.getElementById('home-fab') as HTMLButtonElement;
    panel.show(1);
    (panel as unknown as { drawer: { settle(s: number, a: boolean): void } }).drawer.settle(2, false);
    expect(fab.hidden).toBe(false);
    expect(fab.getAttribute('aria-label')).toBe('拉回站牌面板');
    panel.hide();
    expect(fab.hidden).toBe(true);
    expect(panel.detent).toBe(1);
    panel.show(panel.detent);
    expect(document.getElementById('home')!.hasAttribute('inert')).toBe(false);
    expect(log).toEqual(['start', 'stop', 'start']);
  });

  it('a station opened far from the stop the person left ranks around the station: the note no longer names that stop', () => {
    document.body.innerHTML = HOME_DOM;
    const panel = new HomePanel({
      watch: () => ({ start: () => {}, stop: () => {}, retryNow: () => {} }),
      data: () => ({
        index: INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => [],
      recents: new RecentsStore(memoryKv() as never),
      lang: () => 'en',
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: () => {},
      onActiveCard: () => {},
      latestFix: () => null,
      announce: () => {},
    });
    const home = document.getElementById('home')!;
    panel.show(1);
    panel.showStop(L1.id, L1); // a stop closed: the sheet ranks around it and says so
    expect(panel.origin?.source).toBe('stop');
    expect(home.querySelector('.home-note')?.textContent).toContain('Near 站');
    // A station opened next to that stop (within the at-hand radius) leaves the ranking alone.
    expect(panel.showPlace({ lat: L1.lat, lon: L1.lon + 0.0005 })).toBe(false);
    expect(panel.origin?.source).toBe('stop');
    // One opened across town (from search): the map shows the station, and the sheet ranks around it with no stale note.
    expect(panel.showPlace({ lat: FAR.lat, lon: FAR.lon })).toBe(true);
    expect(panel.origin).toMatchObject({ source: 'area', lat: FAR.lat, lon: FAR.lon });
    expect(home.querySelector('.home-note')).toBeNull();
    expect(home.textContent).not.toContain('Near 站');
  });

  it('a settle of the person’s own to peek or mid with the card in view marked brings it out from under the sheet, unless the map was moved by hand', async () => {
    document.body.innerHTML = HOME_DOM;
    const reveals: unknown[][] = [];
    let marks = NO_MARKS;
    const panel = new HomePanel({
      watch: () => ({ start: () => {}, stop: () => {}, retryNow: () => {} }),
      data: () => ({
        index: INDEX,
        places: PLACES,
        locToPlace: new Map(PLACES.flatMap(p => p.locations.map(l => [l.id, p] as const))),
      }),
      favorites: () => [],
      recents: new RecentsStore(memoryKv() as never),
      lang: () => 'en',
      topPx: () => 60,
      openSide: () => {},
      openRoute: () => {},
      unstar: () => {},
      onHeight: () => {},
      onActiveCard: (...a) => void reveals.push(a),
      latestFix: () => null,
      announce: () => {},
      onMarks: m => void (marks = m),
    });
    panel.show(1); // showing the sheet (returning home) is the app's own move: Back has its own camera
    panel.showStop(L1.id, L1);
    expect(marks.active).not.toBeNull();
    const handle = document.getElementById('home-handle')!,
      mid = panel.sizes().main,
      flush = () => new Promise<void>(r => queueMicrotask(r));
    panel.settle(0); // Escape, Back, a test: not the person's own settle
    await flush();
    expect(reveals).toEqual([]);
    panel.settle(1);
    handle.click(); // the handle: peek to mid
    await flush();
    expect(reveals).toEqual([[marks.active, expect.any(Number), mid]]);
    expect(reveals[0]![1]).toBeGreaterThan(0); // the sheet spring's own length
    handle.click(); // mid to full: the carousel and its mark go, the tabs cover the map
    await flush();
    expect(reveals).toHaveLength(1);
    panel.settle(1);
    // The person moves the map: the sheet then leaves it where they put it, also after the carousel comes to rest again.
    panel.mapMoved({ lat: L1.lat, lon: L1.lon }, true);
    handle.click();
    await flush();
    expect(reveals).toHaveLength(1);
    // The app's own camera moves do not count; choosing a card (a stop left) starts over.
    panel.settle(1);
    panel.showStop(L1.id, L1);
    panel.mapMoved({ lat: L1.lat, lon: L1.lon }, false);
    handle.click();
    await flush();
    expect(reveals).toHaveLength(2);
    // Hidden, nothing moves.
    panel.settle(1);
    panel.hide();
    handle.click();
    await flush();
    expect(reveals).toHaveLength(2);
  });
});
