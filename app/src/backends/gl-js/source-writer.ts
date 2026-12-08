import { sameData } from '../../core/same-data';

/**
 * Writes for the map's own GeoJSON overlay sources (lanes, islands, the route, the "you" cone...), which are empty most of the time.
 *
 * MapLibre 6.19 costs, read in `maplibre-gl-dev.mjs` (check again on a MapLibre upgrade):
 * - A GeoJSON source with at least one visible layer loads one tile per view tile on every view change (a worker round trip and a `data`
 *   event each), even when it holds no feature. A source whose layers are all `visibility: none` is not `used` (`Style.update`), so
 *   `TileManager.update` asks for no tile at all.
 * - `setData` has no same-data shortcut: each call is a worker round trip, after which every in-view tile of the source is reloaded.
 *
 * So a write that changes nothing is dropped, and a source's layers are hidden while it is empty. Hiding a layer drops nothing anyone
 * sees or taps: an empty source draws nothing and `queryRenderedFeatures` finds nothing in it. Paint and layout set on a hidden layer
 * are kept and apply once it is shown again. Showing it costs one load of its in-view tiles, which the new data needs anyway.
 *
 * While MapLibre rebuilds its style (backends/gl-js/map-rebuild.ts) nothing can be written: a write then only keeps the data and marks the source,
 * and `afterRebuild` sends the marked ones. The rebuilt style comes from a snapshot that holds each source's data and each layer's
 * visibility as they were, so what the writer remembers (by source id) stays true across it.
 */

/** The part of `AppMap` the writer uses, plus whether the style takes writes now (`styleWritable`). */
export interface WriterMap {
  writable(): boolean;
  getSource(id: string): { setData(data: GeoJSON.GeoJSON): unknown } | undefined;
  getLayer(id: string): unknown;
  setLayoutProperty(layerId: string, name: 'visibility', value: 'visible' | 'none'): unknown;
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export class SourceWriter {
  /** The layers drawn from each tracked source. */
  private layersOf = new Map<string, string[]>();
  private sourceOf = new Map<string, string>();
  /** What each source holds on the map, as last written here. The data object is kept by reference (the source keeps it too), so
   *  callers must not change it after writing it. */
  private held = new Map<string, { data: GeoJSON.FeatureCollection; empty: boolean }>();
  /** The latest data asked for while the style could not take it, by source id; `afterRebuild` writes it. */
  private pending = new Map<string, GeoJSON.FeatureCollection>();
  /** Layers kept hidden whatever their source holds (the ride view hides the route's own lines). */
  private forced = new Set<string>();

  constructor(private map: WriterMap) {}

  /** Start tracking a source that holds no feature yet, with the layers drawn from it: they are hidden until it holds one. */
  track(sourceId: string, layerIds: string[]) {
    this.layersOf.set(sourceId, layerIds);
    for (const l of layerIds) this.sourceOf.set(l, sourceId);
    this.held.set(sourceId, { data: EMPTY, empty: true });
    if (this.map.writable()) this.showLayers(sourceId);
  }

  /** Set a source's data, unless it holds the same already. Returns whether `setData` was called. While the style cannot take writes,
   *  the data is kept for `afterRebuild`. */
  write(sourceId: string, data: GeoJSON.FeatureCollection): boolean {
    if (!this.map.writable()) {
      this.pending.set(sourceId, data);
      return false;
    }
    this.pending.delete(sourceId);
    return this.send(sourceId, data);
  }

  /** After a style rebuild: send what was written while the style was gone, and set every tracked layer's visibility again. */
  afterRebuild() {
    const pending = [...this.pending];
    this.pending.clear();
    for (const [id, data] of pending) this.send(id, data);
    for (const id of this.layersOf.keys()) this.showLayers(id);
  }

  /** Keep these layers hidden (`on`), or let them follow their source again. While the style is gone, `afterRebuild` applies it. */
  hide(layerIds: string[], on: boolean) {
    for (const l of layerIds) {
      if (on) this.forced.add(l);
      else this.forced.delete(l);
      if (this.map.writable()) this.setVisible(l, this.shown(l));
    }
  }

  private send(sourceId: string, data: GeoJSON.FeatureCollection): boolean {
    const src = this.map.getSource(sourceId);
    if (!src) return false;
    const was = this.held.get(sourceId),
      empty = data.features.length === 0;
    if (was && (was.empty ? empty : sameData(was.data, data))) return false;
    src.setData(data);
    this.held.set(sourceId, { data, empty });
    if (!was || was.empty !== empty) this.showLayers(sourceId);
    return true;
  }

  private shown(layerId: string) {
    const sourceId = this.sourceOf.get(layerId);
    return !this.forced.has(layerId) && !(sourceId !== undefined && this.held.get(sourceId)?.empty);
  }

  private showLayers(sourceId: string) {
    for (const l of this.layersOf.get(sourceId) ?? []) this.setVisible(l, this.shown(l));
  }

  /** MapLibre ignores a write of the value a layer already has (`Style.setLayoutProperty` compares first). */
  private setVisible(layerId: string, on: boolean) {
    if (this.map.getLayer(layerId)) this.map.setLayoutProperty(layerId, 'visibility', on ? 'visible' : 'none');
  }
}
