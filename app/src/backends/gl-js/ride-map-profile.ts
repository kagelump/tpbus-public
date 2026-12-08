// The map side of the follow-a-bus ride's profile (core/ride-power.ts, docs/low-power-ride-design.md): flat buildings, tile level of
// detail, pixel ratio and hidden base-map symbols. Kept apart from MapAdapter so the lifecycle is tested with a fake map.
//
// The desired profile is kept separately from what was applied, and the stylesheet's own values (the baseline) are read once from the
// stylesheet, never from the live map: after a WebGL context loss MapLibre rebuilds its style from a snapshot that keeps runtime layout,
// paint and zoom-range changes (backends/gl-js/map-rebuild.ts), so the live map may still hold the low-power values. `reconcile` writes every value
// for the desired profile, so it is right after a rebuild whatever the snapshot held, also when the ride ended while the style was gone.
import { MAPLIBRE_TILE_LOD, RIDE_HIDDEN_SYMBOLS, type RideProfile } from '../../core/ride-power';

/** What this needs of a MapLibre map (a fake in tests). */
export interface RideMapTarget {
  getLayer(id: string): { minzoom?: number; maxzoom?: number; source?: string } | undefined;
  getSource(id: string): unknown;
  setLayerZoomRange(id: string, minzoom: number, maxzoom: number): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
  setSourceTileLodParams(maxZoomLevelsOnScreen: number, tileCountMaxMinRatio: number, sourceId?: string): unknown;
  /** null clears an override: the map follows the device's ratio again (MapLibre `_overridePixelRatio`). */
  setPixelRatio(ratio: number | null): unknown;
}

/** The stylesheet's values a low-power ride changes and must put back. */
export interface RideMapBaseline {
  /** The flat building fill layer and its stylesheet zoom range (core/theme.ts runs it on to where the 3D blocks start). */
  flat: { id: string; minzoom: number; maxzoom: number } | null;
  /** The 3D building layer. */
  solid: string | null;
}

/** The baseline from the stylesheet the map was built with (the theme's output, before any runtime change). */
export function rideMapBaseline(style: { layers: { id: string; type: string; minzoom?: number; maxzoom?: number }[] }): RideMapBaseline {
  const flat = style.layers.find(l => l.id === 'building' && l.type === 'fill'),
    solid = style.layers.find(l => l.type === 'fill-extrusion');
  return {
    flat: flat ? { id: flat.id, minzoom: flat.minzoom ?? 0, maxzoom: flat.maxzoom ?? 24 } : null,
    solid: solid?.id ?? null,
  };
}

export class RideMapProfile {
  private desired: RideProfile | null = null;
  /** Whether the map holds the low-power values; null: unknown (a rebuilt style), so the next reconcile writes everything. */
  private applied: boolean | null = false;
  /** The map's pixel ratio is pinned (not a style property: it survives a rebuild). */
  private ratioPinned = false;
  constructor(
    private map: RideMapTarget,
    private baseline: RideMapBaseline,
    /** Whether the style takes writes now (map-rebuild.ts `styleWritable`). */
    private writable: () => boolean,
    private devicePixelRatio: () => number = () => globalThis.devicePixelRatio || 1,
  ) {}
  /** The profile wanted from now on (null: no ride). Applied now if the style takes writes, else by `restored`. */
  set(p: RideProfile | null) {
    this.desired = p;
    this.reconcile();
  }
  get lowPower(): boolean {
    return !!this.desired?.lowPower;
  }
  /** MapLibre rebuilt its style: what it holds is unknown, so write the desired state in full. */
  restored() {
    this.applied = null;
    this.reconcile();
  }
  private reconcile() {
    const low = this.desired?.lowPower ? this.desired : null;
    if (this.applied === !!low || !this.writable()) return;
    const m = this.map,
      { flat, solid } = this.baseline;
    if (flat && m.getLayer(flat.id)) {
      m.setLayerZoomRange(flat.id, flat.minzoom, low?.buildings === 'flat' ? 24 : flat.maxzoom);
      m.setPaintProperty(flat.id, 'fill-antialias', low ? low.flatBuildingAntialias : true);
    }
    if (solid && m.getLayer(solid)) m.setLayoutProperty(solid, 'visibility', low?.buildings === 'flat' ? 'none' : 'visible');
    const [levels, ratio] = low?.tileLod ?? MAPLIBRE_TILE_LOD,
      base = flat ? m.getLayer(flat.id)?.source : undefined;
    if (base && m.getSource(base)) m.setSourceTileLodParams(levels, ratio, base);
    if (low?.maxPixelRatio) {
      m.setPixelRatio(Math.min(this.devicePixelRatio(), low.maxPixelRatio));
      this.ratioPinned = true;
    } else if (this.ratioPinned) {
      m.setPixelRatio(null); // not the current ratio as a number: that would pin it, and the map would stop following browser zoom or a move to another display
      this.ratioPinned = false;
    }
    for (const id of RIDE_HIDDEN_SYMBOLS)
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', low && !low.poiLabels ? 'none' : 'visible');
    this.applied = !!low;
  }
}
