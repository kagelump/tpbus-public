// GlJsRenderer's scene on GL JS (step 3.6b): the parts of the renderer contract's scene (`SceneSink`, handed over by MapLibreDriver as
// GlJsRenderer sends them) drawn through GlScene, the drawing MapAdapter uses too. The transit context goes through wire-context.ts; the
// city's stops (the renderer reports no stop catalog of its own, so the host sends every side) become the stop layer's places whenever
// a side's own fields change; the location is the "you" dot, ring and cone; the basemap its themes and language; the render profile's
// low power the low-power ride's map side; the viewport the stop labels' and route pills' room. Taps: GlScene's hit targets, and a
// boarding side's pill (a DOM button) as a tap on its callout.
//
// GL draws like the native renderers here: no stop-view crossfade (the extras, the side pills and the lanes always at full strength,
// the base map in its map view's colours), no peek marker. Its bus and signal layers stay its own (the host's `overlays`).
import type { Place } from '../../core/types';
import { rideProfile } from '../../core/ride-power';
import type { BasemapState, LocationPresentation, RenderProfile, StopPresentation, TransitContext, Viewport } from '../../renderer-api';
import type { MapLibreDriver, SceneSink } from './gl-map-driver';
import type { GlScene } from './gl-scene';
import { WireContext } from './wire-context';

/** A side's own fields (what the stop layer draws it from): opening a stop changes its presentation, not these. */
function sameBaseStop(a: StopPresentation, b: StopPresentation | undefined): boolean {
  return (
    a === b ||
    (b !== undefined &&
      a.placeId === b.placeId &&
      a.locationId === b.locationId &&
      a.coordinate[0] === b.coordinate[0] &&
      a.coordinate[1] === b.coordinate[1] &&
      a.label === b.label &&
      a.weight === b.weight)
  );
}

/** The stop layer's places from the wire's sides (a place's label is its sides', already in the scene's language). */
export function placesOf(stops: readonly StopPresentation[]): { places: Place[]; weight: Map<string, number> } {
  const byId = new Map<string, Place>(),
    weight = new Map<string, number>();
  for (const s of stops) {
    let p = byId.get(s.placeId);
    if (!p) {
      p = { id: s.placeId, name: s.label, nameEn: s.label, lon: s.coordinate[0], lat: s.coordinate[1], locations: [] };
      byId.set(s.placeId, p);
      weight.set(s.placeId, s.weight ?? 1);
    }
    p.locations.push({ id: s.locationId, name: s.label, address: '', lon: s.coordinate[0], lat: s.coordinate[1], bearing: '' });
  }
  return { places: [...byId.values()], weight };
}

export class GlSceneFeed implements SceneSink {
  private readonly wire = new WireContext();
  /** The sides the stop layer's places were last made from. */
  private sides: readonly StopPresentation[] = [];
  /** The side the bus layer was last told is selected. */
  private selected: string | null = null;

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
    const sides = channels.placeStops; // the same object while the wire's stops are
    if (sides !== this.sides && (sides.length !== this.sides.length || sides.some((s, i) => !sameBaseStop(s, this.sides[i])))) {
      const { places, weight } = placesOf(sides);
      this.scene.stops.setPlaces(places, p => weight.get(p.id) ?? 1);
    }
    this.sides = sides;
    const selected = sides.find(s => s.selected)?.locationId ?? null;
    if (selected !== this.selected) {
      this.selected = selected;
      this.scene.buses.setSelected(selected, 0); // the selected side's buses stand out (the colour comes from the bus's own channel)
    }
    this.scene.drawContext(channels, extras);
  }

  /** A route GlScene could not draw was cleared: forget it, so it draws again only when the host sends its lines again. */
  routeDropped(): void {
    this.wire.dropRoute();
  }

  setViewport(viewport: Viewport): void {
    this.scene.setViewport(viewport);
  }

  /** The device's fix or the journey's estimate as the "you" dot, its accuracy ring and, with a heading, its cone. */
  setLocation(l: LocationPresentation): void {
    const at = l.visibility === 'visible' && l.coordinate ? ([l.coordinate[0], l.coordinate[1]] as [number, number]) : null;
    this.scene.setYou(at, { accuracyM: l.accuracyMetres ?? null });
    this.scene.setHeading(at && l.showHeading && l.headingConeDeg !== undefined ? l.headingConeDeg : null);
  }

  setBasemap(b: BasemapState): void {
    this.scene.setThemes({ map: b.theme as never, stop: (b.stopTheme ?? b.theme) as never });
    this.scene.setLanguage(b.language);
  }

  /** Low power: the low-power ride's map side (flat buildings, tile detail, pixel ratio, fewer symbols). */
  setProfile(p: RenderProfile): void {
    this.scene.setMapProfile(p.power === 'low' ? rideProfile(true) : null);
  }
}
