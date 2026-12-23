// @vitest-environment happy-dom
// GlJsRenderer's scene on GL JS (step 3.6b): the wire's transit context as GlScene's channels (backends/gl-js/wire-context.ts), and each
// scene part a GlSceneFeed hands GlScene (backends/gl-js/gl-scene-feed.ts) drawn on a fake MapLibre map: the city's stops, the route,
// the side pills and the ride's line; the viewport's room for the labels; the "you" dot; the base map's themes and language; the low-power
// profile; the pills' taps.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MapLibreDriver } from '../src/backends/gl-js/gl-map-driver';
import { GlSceneFeed } from '../src/backends/gl-js/gl-scene-feed';
import { RouteFocus } from '../src/backends/gl-js/route-focus';
import { WireContext, wireLaneHeadings, wireRoute, wireStopStates } from '../src/backends/gl-js/wire-context';
import type {
  HitTarget,
  MapCallout,
  RenderProfile,
  RouteGeometry,
  SemanticHighlight,
  StopPresentation,
  TransitContext,
} from '../src/renderer-api';
import { fakeGlScene } from './fixtures/fake-gl-scene';

const side = (placeId: string, locationId: string, o: Partial<StopPresentation> = {}): StopPresentation => ({
  placeId,
  locationId,
  coordinate: [121.5 + Number(locationId.slice(1)) * 1e-3, 25.05],
  label: `${placeId} name`,
  role: 'context',
  ...o,
});
const routeStop = (locationId: string, direction: 0 | 1, occurrence: number): StopPresentation =>
  side(`p${locationId}`, locationId, { role: 'relevant', routeOccurrence: { routeId: 'r1', direction, occurrence } });
const line = (id: string, o: Partial<RouteGeometry> = {}): RouteGeometry => ({
  id,
  routeId: 'r1',
  direction: 0,
  points: [
    [121.5, 25.05],
    [121.51, 25.05],
  ],
  approximate: false,
  ...o,
});
const lane = (id: string, towardStart = false): SemanticHighlight => ({
  id,
  kind: 'lane',
  points: [
    [121.5, 25.05],
    [121.501, 25.05],
    [121.502, 25.05],
    [121.503, 25.05],
  ],
  towardStart,
});
const context = (o: Partial<TransitContext> = {}): TransitContext => ({ routes: [], stops: [], highlights: [], ...o });

describe('wire-context: the transit context as GlScene channels', () => {
  it("a route's terminals are its direction's first and last markers, the other direction's markers its loop markers", () => {
    const stops = [routeStop('l1', 0, 1), routeStop('l2', 0, 2), routeStop('l3', 0, 3), routeStop('l4', 1, 1)];
    const r = wireRoute([line('a'), line('b', { branch: true, approximate: true })], stops)!;
    expect([...r.terminals]).toEqual(['0:1:l1', '0:3:l3']);
    expect([...r.loops]).toEqual(['1:1:l4']);
    expect([...r.branches]).toEqual(['b']);
    expect(r.routeOrder).toEqual(['a', 'b']);
    expect(r.approximate).toBe(true);
    expect([...r.sharedEnds]).toEqual([]);
    expect(wireRoute([], [])).toBeNull();
  });

  it("a circular route's shared end is the marker the wire flags `isLoop` (drawn square)", () => {
    const end = routeStop('l1', 0, 4);
    const stops = [{ ...end, routeOccurrence: { ...end.routeOccurrence!, isLoop: true } }, routeStop('l2', 0, 1), routeStop('l3', 0, 2)];
    expect([...wireRoute([line('a')], stops)!.sharedEnds]).toEqual(['0:4:l1']);
  });

  it('dot contexts: the open place with a side selected, else the sheet’s highlights (the card in view glows)', () => {
    const open = wireStopStates([
      side('p1', 'l1', { colorIndex: 0, selected: true }),
      side('p1', 'l2', { colorIndex: 1 }),
      side('p2', 'l3', { colorIndex: 2 }), // another place's side: not the open place's
    ]);
    expect(open.openPid).toBe('p1');
    expect([...open.states].map(([l, s]) => [l, s.ctx])).toEqual([
      ['l1', 6],
      ['l2', 5],
    ]);
    const marks = wireStopStates([side('p1', 'l1', { colorIndex: 0, glow: true }), side('p2', 'l2', { colorIndex: 1 })]);
    expect(marks.activePid).toBe('p1');
    expect([...marks.starredPids]).toEqual(['p2']);
    expect([...marks.states.values()].map(s => s.ctx)).toEqual([8, 7]);
    expect(wireStopStates([side('p1', 'l1')]).states.size).toBe(0);
  });

  it("a side's heading runs along its first departure, else along its first approach reversed", () => {
    const hd = wireLaneHeadings([lane('lane:a:0'), lane('lane:a:1', true), lane('lane:b:0', true)]);
    expect(hd.get('a')).toEqual([
      [121.5, 25.05],
      [121.502, 25.05],
    ]);
    expect(hd.get('b')).toEqual([
      [121.502, 25.05],
      [121.5, 25.05],
    ]);
  });

  it('keeps a part’s object while it is unchanged, so GlScene redraws only what changed', () => {
    const wire = new WireContext();
    const lanes = [lane('lane:a:0')];
    const routes = [line('a')];
    const a = wire.channels(context({ routes, routeStops: [routeStop('l1', 0, 1)], highlights: lanes }));
    const b = wire.channels(context({ routes, routeStops: [routeStop('l1', 0, 1)], highlights: [...lanes] }));
    expect(b.channels.route).toBe(a.channels.route);
    expect(b.channels.lanes).toBe(a.channels.lanes);
    expect(b.channels.routeStops).toBe(a.channels.routeStops);
    const c = wire.channels(context({ highlights: [{ id: 'ride-ahead', kind: 'approach', points: lanes[0]!.points }] }));
    expect(c.channels.lanes).not.toBe(a.channels.lanes);
    expect(c.channels.rideAhead).toHaveLength(1);
    expect(c.channels.route).toBeNull();
  });
});

describe('GlSceneFeed: each scene part drawn by GlScene', () => {
  let drivers: MapLibreDriver[] = [];
  afterEach(() => {
    drivers.forEach(d => d.dispose());
    drivers = [];
    vi.restoreAllMocks();
  });
  const setup = () => {
    const { fake, scene } = fakeGlScene();
    const driver = new MapLibreDriver(fake.map, () => true);
    drivers.push(driver);
    const feed = new GlSceneFeed(scene, driver);
    const data = (id: string) => fake.sources.get(id)?.data as GeoJSON.FeatureCollection;
    return { fake, scene, driver, feed, data };
  };

  it('takes the driver’s scene and draws the stop view’s extras at full strength (no crossfade on gl)', () => {
    const { fake, driver, feed } = setup();
    expect(driver.scene).toBe(feed);
    expect(fake.layers.find(l => l.id === 'zebra')?.paint?.['line-opacity']).toBeCloseTo(0.92);
    expect(fake.globalState.get('stylized')).toBe(0);
  });

  it("writes the city's stops to the map on a task of its own, once for the last list given", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { fake, scene } = setup();
    vi.advanceTimersByTime(0);
    const setData = vi.spyOn(fake.map.getSource('stops') as unknown as { setData(d: GeoJSON.FeatureCollection): void }, 'setData');
    const place = (id: string) =>
      ({ id, name: id, nameEn: id, lat: 25.05, lon: 121.5, locations: [{ id: `${id}-l`, lat: 25.05, lon: 121.5 }] }) as never;
    scene.stops.setPlaces([place('p1')], () => 1);
    scene.stops.setPlaces([place('p1'), place('p2')], () => 1);
    expect(scene.stops.pidOf('p2-l')).toBe('p2'); // taps know the new list at once
    expect(setData).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(setData).toHaveBeenCalledTimes(1);
    expect(setData.mock.calls[0]![0].features).toHaveLength(2);
  });

  it("draws the open place's sides as dot states, never the city's places (the renderer's stop catalog holds those)", () => {
    const { scene, feed } = setup();
    const setPlaces = vi.spyOn(scene.stops, 'setPlaces'),
      setContext = vi.spyOn(scene.stops, 'setContext');
    feed.drawContext(context({ stops: [side('p1', 'l1', { selected: true, colorIndex: 0 }), side('p1', 'l2', { colorIndex: 1 })] }));
    feed.drawContext(context());
    expect(setPlaces).not.toHaveBeenCalled();
    const states = setContext.mock.calls.flatMap(([c]) => (c.sides ? [c.sides] : []));
    expect(states.map(s => [s.openPid, [...s.states.keys()]])).toEqual([
      ['p1', ['l1', 'l2']],
      [null, []],
    ]);
  });

  it("a trip on the map: its marks, and none of the city's stops until it closes, also over a style rebuild", () => {
    const { fake, scene, feed, data } = setup();
    const shown = () =>
      ['stop-halo', 'stop-dot', 'stop-bus', 'stop-label'].map(id => fake.map.getLayoutProperty(id, 'visibility') !== 'none');
    const start: SemanticHighlight = { id: 'plan-start', kind: 'planStart', points: [[121.5, 25.05]] };
    const pin: SemanticHighlight = { id: 'plan-destination', kind: 'planDestination', points: [[121.52, 25.05]] };
    feed.drawContext(context({ highlights: [pin] }));
    expect(shown()).toEqual([true, true, true, true]);
    feed.drawContext(context({ highlights: [start, pin] }));
    expect(shown()).toEqual([false, false, false, false]);
    expect(data('plan-marks').features.map(f => f.properties!.kind)).toEqual(['planStart', 'planDestination']);

    // MapLibre is rebuilding its style as the trip closes: the stops return once it takes writes again.
    const style = fake.map.style as unknown as { _loaded: boolean };
    style._loaded = false;
    feed.drawContext(context());
    expect(shown()).toEqual([false, false, false, false]);
    style._loaded = true;
    scene.stops.restoreMapState();
    expect(shown()).toEqual([true, true, true, true]);
  });

  it('the route: its lines and its stops’ markers', () => {
    const { feed, data } = setup();
    feed.drawContext(context({ routes: [line('a')], routeStops: [routeStop('l1', 0, 1), routeStop('l2', 0, 2)] }));
    expect(data('route').features.length).toBeGreaterThan(0);
    expect(data('route-stops').features.length).toBe(2);
    feed.drawContext(context());
    expect(data('route').features).toHaveLength(0);
  });

  it("the boarding sides' pills, the lanes and the ride's line", () => {
    const { scene, feed, data } = setup();
    const set = vi.spyOn(scene.labels, 'set');
    const callout: MapCallout = {
      id: 'board:l1',
      kind: 'boardingSide',
      anchor: [121.501, 25.05],
      text: '往東',
      colorIndex: 0,
      emphasis: 'selected',
      priority: 1,
      leader: true,
      target: { kind: 'stop', placeId: 'p1', locationId: 'l1' },
    };
    feed.drawContext(
      context({
        stops: [side('p1', 'l1', { colorIndex: 0, selected: true })],
        highlights: [lane('lane:l1:0'), { id: 'ride-ahead', kind: 'approach', points: lane('x').points }],
        callouts: [callout],
      }),
    );
    expect(set).toHaveBeenCalled();
    expect(set.mock.calls.at(-1)![1]).toBe('l1');
    expect(data('lanes').features.length).toBeGreaterThan(0);
    expect(data('ride-ahead').features).toHaveLength(1);
  });

  it('the viewport: the stop labels and route pills keep clear of the controls over the map, inside the framing band', () => {
    const { scene, feed } = setup();
    const chrome = vi.spyOn(RouteFocus.prototype, 'setChrome');
    onTestFinished(() => chrome.mockRestore());
    feed.setViewport({
      widthPt: 375,
      heightPt: 812,
      framingInsets: { top: 100, right: 10, bottom: 300, left: 10 },
      inputExclusionRects: [{ x: 300, y: 20, width: 60, height: 40 }],
    });
    const o = scene.stops.getObstacles();
    expect(o.rects).toContainEqual({ x0: 292, y0: 12, x1: 368, y1: 68 }); // with the labels' 8 px margin
    expect(o.band).toEqual({ x0: 18, y0: 100, x1: 357, y1: 512 });
    // The route view's pills keep the same margin, so a pill never sits flush against a FAB's edge.
    expect(chrome).toHaveBeenLastCalledWith({ band: { x0: 10, y0: 100, x1: 365, y1: 512 }, rects: [{ x0: 292, y0: 12, x1: 368, y1: 68 }] });
  });

  it('the viewport: the stop labels keep clear of the "you" dot, placed again when it comes or moves (#637 item 10)', () => {
    const { scene, feed, fake } = setup();
    const map = fake.map;
    feed.setViewport({
      widthPt: 375,
      heightPt: 812,
      framingInsets: { top: 100, right: 10, bottom: 300, left: 10 },
      inputExclusionRects: [],
    });
    expect(scene.stops.getObstacles().rects).toEqual([]);
    const schedule = vi.spyOn(scene.stops, 'schedule');
    const at = (coordinate: [number, number]) => feed.setLocation({ source: 'device', visibility: 'visible', coordinate });
    at([121.5, 25.05]);
    const q = map.project([121.5, 25.05]);
    expect(scene.stops.getObstacles().rects).toEqual([{ x0: q.x - 19, y0: q.y - 19, x1: q.x + 19, y1: q.y + 19 }]);
    expect(schedule).toHaveBeenCalledTimes(1);
    at([121.5 + 1e-7, 25.05]); // GPS jitter: no new placement
    expect(schedule).toHaveBeenCalledTimes(1);
    at([121.501, 25.05]);
    expect(schedule).toHaveBeenCalledTimes(2);
    feed.setLocation({ source: 'device', visibility: 'hidden' });
    expect(scene.stops.getObstacles().rects).toEqual([]);
    expect(schedule).toHaveBeenCalledTimes(3);
  });

  it('the location: the "you" dot with its accuracy ring and heading cone, hidden as asked', () => {
    const { feed, data } = setup();
    feed.setLocation({
      source: 'device',
      visibility: 'visible',
      coordinate: [121.5, 25.05],
      accuracyMetres: 30,
      headingConeDeg: 90,
      showHeading: true,
    });
    expect(data('you-acc').features).toHaveLength(1);
    expect(data('you-cone').features.length).toBeGreaterThan(0);
    feed.setLocation({ source: 'device', visibility: 'hidden' });
    expect(data('you-acc').features).toHaveLength(0);
    expect(data('you-cone').features).toHaveLength(0);
  });

  it('the location: an old or saved fix is drawn grey (stale), a fresh one live', () => {
    const { scene, feed, data } = setup();
    const you = vi.spyOn(scene, 'setYou');
    feed.setLocation({ source: 'device', visibility: 'visible', coordinate: [121.5, 25.05], stale: true });
    expect(you).toHaveBeenLastCalledWith([121.5, 25.05], { accuracyM: null, stale: true });
    feed.setLocation({ source: 'device', visibility: 'visible', coordinate: [121.5, 25.05] });
    expect(you).toHaveBeenLastCalledWith([121.5, 25.05], { accuracyM: null, stale: false });
    // An old position has no cone: which way the phone faces now says nothing about where it was.
    const facing = { source: 'device', visibility: 'visible', coordinate: [121.5, 25.05], headingConeDeg: 90, showHeading: true } as const;
    feed.setLocation({ ...facing, coordinate: [...facing.coordinate] });
    expect(data('you-cone').features.length).toBeGreaterThan(0);
    feed.setLocation({ ...facing, coordinate: [...facing.coordinate], stale: true });
    expect(data('you-cone').features).toHaveLength(0);
    // Its accuracy ring stays, in the dot's grey.
    const ringStale = () => (data('you-acc').features[0] as GeoJSON.Feature).properties;
    feed.setLocation({ source: 'device', visibility: 'visible', coordinate: [121.5, 25.05], accuracyMetres: 30 });
    expect(ringStale()).toEqual({ stale: false });
    feed.setLocation({ source: 'device', visibility: 'visible', coordinate: [121.5, 25.05], accuracyMetres: 30, stale: true });
    expect(ringStale()).toEqual({ stale: true });
  });

  it('the base map: its themes and language', () => {
    const { scene, feed } = setup();
    const themes = vi.spyOn(scene, 'setThemes'),
      lang = vi.spyOn(scene.stops, 'setLanguage');
    feed.setBasemap({ theme: 'sage', language: 'en', landmarkPriority: 'normal' });
    expect(themes).toHaveBeenCalledWith({ map: 'sage', stop: 'sage' });
    expect(lang).toHaveBeenCalledWith('en');
  });

  it('low power: the low-power ride’s map side (no 3D buildings), and back', () => {
    const { fake, feed } = setup();
    const profile: RenderProfile = { power: 'low', visibility: 'visible', detail: 'adaptive', motion: 'standard' };
    feed.setProfile(profile);
    expect(fake.layers.find(l => l.id === 'building-3d')?.layout?.visibility).toBe('none');
    feed.setProfile({ ...profile, power: 'normal' });
    expect(fake.layers.find(l => l.id === 'building-3d')?.layout?.visibility).toBe('visible');
  });

  it('a tap on a boarding side’s pill reaches the tap listeners as its callout, by the map’s tap rule', () => {
    const { fake, scene, driver } = setup();
    const taps: { point: { x: number; y: number }; hits: HitTarget[] }[] = [];
    driver.onTap((point, _coord, hits) => void taps.push({ point, hits: [...hits] }));
    const pill = document.createElement('button');
    vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 200, width: 60, height: 20 } as DOMRect);
    pill.addEventListener('click', e => scene.labels.onTap('l1', e));
    const finger = () => window.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch' }));
    // a keyboard's activation (no point, `detail` 0): at once, at the pill's centre
    pill.dispatchEvent(new MouseEvent('click', { detail: 0 }));
    expect(taps).toEqual([{ point: { x: 130, y: 210 }, hits: [{ kind: 'callout', id: 'board:l1', screenDistancePt: 0 }] }]);
    // a finger's tap waits out a double tap while double-tap zoom is on, and acts at once while it is off
    finger();
    pill.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: 110, clientY: 205 }));
    expect(taps).toHaveLength(1);
    driver.cancelWaitingTap();
    fake.handlers.doubleClickZoom.disable();
    finger();
    pill.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: 110, clientY: 205 }));
    expect(taps.at(-1)!.point).toEqual({ x: 110, y: 205 });
  });

  it('a route GlScene could not draw is forgotten until the host sends its lines again', () => {
    const { scene, feed } = setup();
    const draw = vi.spyOn(scene, 'drawContext');
    const routes = [line('a')],
      stops = [routeStop('l1', 0, 1)];
    feed.drawContext(context({ routes, stops }));
    expect(draw.mock.calls.at(-1)![0].route).not.toBeNull();
    feed.routeDropped();
    feed.drawContext(context({ routes, stops, highlights: [lane('lane:a:0')] }));
    expect(draw.mock.calls.at(-1)![0].route).toBeNull();
    feed.drawContext(context({ routes: [line('a')], stops }));
    expect(draw.mock.calls.at(-1)![0].route).not.toBeNull();
  });

  it('a signal hit names the scene head under the tap', () => {
    const { scene } = setup();
    vi.spyOn(scene.signals, 'pick').mockReturnValueOnce({ id: 'd:A:90', lon: 121.5, lat: 25.05 });
    const hit = scene.hitsAt({ x: 10, y: 10 }).find(h => h.kind === 'signal');
    expect(hit).toMatchObject({ kind: 'signal', id: 'd:A:90' });
  });

  it('places the labels again only when the viewport’s room for them changed', () => {
    const { scene, feed } = setup();
    const schedule = vi.spyOn(scene.stops, 'schedule');
    const vp = { widthPt: 375, heightPt: 812, framingInsets: { top: 100, right: 10, bottom: 300, left: 10 }, inputExclusionRects: [] };
    feed.setViewport(vp);
    feed.setViewport({ ...vp, framingInsets: { ...vp.framingInsets } });
    expect(schedule).toHaveBeenCalledTimes(1);
    feed.setViewport({ ...vp, heightPt: 700 });
    expect(schedule).toHaveBeenCalledTimes(2);
  });

  it('keeps the place stops while a new context carries the same sides (a route-stop tap)', () => {
    const wire = new WireContext();
    const sides = [side('p1', 'l1'), side('p2', 'l2')];
    const a = wire.channels(context({ stops: [...sides, routeStop('l3', 0, 1)] }));
    const b = wire.channels(context({ stops: [...sides, routeStop('l3', 0, 2)] }));
    expect(b.channels.placeStops).toBe(a.channels.placeStops);
  });
});
