// GlJsRenderer's scene on GL JS (step 3.6b): the parts of the renderer contract's scene (`SceneSink`, handed over by MapLibreDriver as
// GlJsRenderer sends them) drawn through GlScene, the drawing MapAdapter uses too. The transit context goes through wire-context.ts; the
// city's stops are the stop layer's places, which platform.ts hands it from the app's place list (the renderer's own stop catalog: it
// reports `stopCatalog`, so the context carries only the open place's sides, which become the dots' states). Unlike a native renderer's
// bundled file, this catalog is the app's live list, so no open side is missing from it. The location is the "you" dot, ring and cone;
// the basemap its themes and language (the stop labels' too); the render profile's low power the low-power ride's map side; the viewport
// the stop labels' and route pills' room. Taps: GlScene's hit targets, and a boarding side's pill (a DOM button) as a tap on its callout.
//
// GL draws like the native renderers here: no stop-view crossfade (the extras, the side pills and the lanes always at full strength,
// the base map in its map view's colours), no peek marker. The fleet is the scene's tracks (`setFleet`, drawn by GlScene's bus layer as
// the native maps draw them); the signal heads are the scene's too (`setSignals`, drawn by GlScene's signal layer with the web map's look).
import { rideProfile } from '../../core/ride-power';
import type {
  BasemapState,
  BikeCountsState,
  BikeStationsState,
  MetroLayerState,
  LocationPresentation,
  RenderProfile,
  SignalHead,
  TransitContext,
  Viewport,
} from '../../renderer-api';
import type { FleetTrack } from '../../core/fleet-motion';
import type { MapLibreDriver, SceneSink } from './gl-map-driver';
import type { GlScene } from './gl-scene';
import { WireContext } from './wire-context';

export class GlSceneFeed implements SceneSink {
  private readonly wire = new WireContext();

  constructor(
    readonly scene: GlScene,
    driver: MapLibreDriver,
  ) {
    driver.addHitSource(point => scene.hitsAt(point));
    scene.labels.onTap = (locationId, e) => {
      // Where the pill is (read now: `currentTarget` is gone once the tap waits): the tap's own point, or a keyboard's (`detail` 0,
      // no point) the pill's centre.
      const box = scene.map.getContainer().getBoundingClientRect(),
        pill = e.currentTarget instanceof Element ? e.currentTarget.getBoundingClientRect() : null,
        [cx, cy] = e.detail === 0 && pill ? [pill.left + pill.width / 2, pill.top + pill.height / 2] : [e.clientX, e.clientY],
        point = { x: cx - box.left, y: cy - box.top };
      driver.actOnMapTap(e, () => driver.tapAt(point, [{ kind: 'callout', id: `board:${locationId}`, screenDistancePt: 0 }]));
    };
    scene.setExtras(1);
    driver.scene = this;
  }

  drawContext(context: TransitContext): void {
    const { channels, extras } = this.wire.channels(context);
    this.scene.drawContext(channels, extras);
    // the route view's look for the buses (rectangles, the next bus's approach), and the next-bus line they keep clear of for the labels
    this.scene.buses.setContext(context.routes.length > 0, channels.nextBus[0]?.points ?? null);
  }

  /** A route GlScene could not draw was cleared: forget it, so it draws again only when the host sends its lines again. */
  routeDropped(): void {
    this.wire.dropRoute();
  }

  setViewport(viewport: Viewport): void {
    this.scene.setViewport(viewport);
  }

  /** The device's fix or the journey's estimate as the "you" dot, its accuracy ring and, with a heading, its cone (a live fix only). */
  setLocation(l: LocationPresentation): void {
    const at = l.visibility === 'visible' && l.coordinate ? ([l.coordinate[0], l.coordinate[1]] as [number, number]) : null;
    this.scene.setYou(at, { accuracyM: l.accuracyMetres ?? null, stale: !!l.stale });
    this.scene.setHeading(at && !l.stale && l.showHeading && l.headingConeDeg !== undefined ? l.headingConeDeg : null);
  }

  setBasemap(b: BasemapState): void {
    this.scene.setThemes({ map: b.theme as never, stop: (b.stopTheme ?? b.theme) as never });
    this.scene.setLanguage(b.language);
  }

  /** Low power: the low-power ride's map side (flat buildings, tile detail, pixel ratio, fewer symbols); the buses' detail and visibility. */
  setProfile(p: RenderProfile): void {
    this.scene.setMapProfile(p.power === 'low' ? rideProfile(true) : null);
    this.scene.buses.setProfile(p);
  }

  /** The committed fleet: the bus layer moves and draws it. */
  setFleet(fleet: readonly FleetTrack[]): void {
    this.scene.buses.setFleet(fleet);
  }

  /** The scene's signal heads: the signal layer draws them and ticks their countdowns. */
  setSignals(heads: readonly SignalHead[]): void {
    this.scene.signals.setHeads(heads);
  }

  /** The bike station layer: shown or hidden, and the open card's station ringed. */
  setBikes(bikes: BikeStationsState | undefined): void {
    const look = `${!!bikes?.visible}${!!bikes?.dim}`;
    this.scene.bikes.setState(bikes);
    // The stop names keep clear of the badges (and not of dimmed ones): place them again once the badges are drawn.
    if (look !== this.bikeLook) this.scene.stops.schedule(250);
    this.bikeLook = look;
  }
  private bikeLook = 'falsefalse';

  /** The MRT layer: which of its style layers show (the stop names place again round the interchange names). */
  setMetro(metro: MetroLayerState | undefined): void {
    this.scene.metro.setState(metro);
    this.scene.stops.schedule(250);
  }

  setBikeCounts(counts: BikeCountsState | undefined): void {
    this.scene.bikes.setCounts(counts);
    this.scene.stops.schedule(250); // a pill is wider than a disc
  }

  /** A bus is followed (the ride): the bus layer draws the ride's look and cadence, and the signals' countdowns go on its canvas. */
  setFollowing(on: boolean): void {
    this.scene.buses.setFollowing(on);
    this.scene.signals.setCountdownsOnCanvas(on);
  }
}
