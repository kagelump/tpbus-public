// The MRT and light-rail layer on the GL JS map (contract §21): the page hands over the source and style layers (core/metro-style.ts)
// once it has read the network; they go in below the first base-map label, so the whole app's own drawing (routes, stops, buses) stays
// above them. While they are on the map, the base map's own subway lines and station icons are hidden inside Greater Taipei (their
// filters restored when the layer goes). The scene's `metro` part only switches which set of layers shows.
import type { FilterSpecification, LayerSpecification, Map as MapLibreMap, SourceSpecification } from 'maplibre-gl';
import {
  METRO_DIM_PREFIX,
  METRO_PREFIX,
  METRO_SOURCE,
  andFilter,
  metroBeforeId,
  metroLayerVisible,
  type MetroStyle,
} from '../../core/metro-style';
import type { MetroLayerState } from '../../renderer-api';
import { withLocalCjk } from '../../data/base-style';
import { styleWritable } from './map-rebuild';

/** These names go above the stop dots, just below the stop names: placed before the dots, they are not pushed off by them, and the
 *  stop names already keep clear of them (obstacleRects). The rest of the layer stays below the base labels. */
const ABOVE_STOP_DOTS = new Set([`${METRO_PREFIX}name-xfer`, `${METRO_PREFIX}name-end`, `${METRO_DIM_PREFIX}name-xfer`]);
const STOP_NAMES = 'stop-label';
/** The interchange and terminus names start here (core/metro-style.ts). */
const NAME_MIN_ZOOM = 11.5;

type Rect = { x0: number; y0: number; x1: number; y1: number };

export class MetroLayer {
  private style: MetroStyle | null = null;
  private state: MetroLayerState | undefined;
  /** The base layers' own filters, as they were before ours were ANDed on. */
  private baseFilters = new Map<string, unknown>();
  private installed = false;

  constructor(private readonly map: MapLibreMap) {}

  /** New layers (the network read, or names in another language), or none (the layer switched off in Settings). */
  setStyle(style: MetroStyle | null): void {
    if (this.installed) this.uninstall();
    this.style = style;
    this.install();
  }

  setState(state: MetroLayerState | undefined): void {
    this.state = state;
    this.applyVisibility();
  }

  /** MapLibre rebuilt the style from its snapshot: the layers, their visibility and the base filters came back with it. */
  restoreMapState(): void {
    if (!this.installed) this.install();
    else this.applyVisibility();
  }

  private install() {
    const m = this.map,
      s = this.style;
    if (!s || this.installed || !styleWritable(m)) return;
    if (!m.getSource(METRO_SOURCE)) m.addSource(METRO_SOURCE, s.source as SourceSpecification);
    for (const { layer, keep } of s.hide) {
      if (!m.getLayer(layer)) continue;
      const own = m.getFilter(layer);
      this.baseFilters.set(layer, own);
      m.setFilter(layer, andFilter(own, keep) as FilterSpecification);
    }
    const before = metroBeforeId(m.getStyle().layers as { id: string; type?: string; source?: unknown }[]);
    for (const l of s.layers) {
      const layout: Record<string, unknown> = { ...(l.layout as Record<string, unknown>), visibility: 'none' };
      // The labels in the page's own CJK faces first, as the stop names (the base map's glyph server has none worth the download).
      if (Array.isArray(layout['text-font'])) layout['text-font'] = withLocalCjk(layout['text-font'] as string[]);
      const spec = { ...l, layout } as LayerSpecification;
      if (!m.getLayer(spec.id)) m.addLayer(spec, ABOVE_STOP_DOTS.has(spec.id) && m.getLayer(STOP_NAMES) ? STOP_NAMES : before);
    }
    this.installed = true;
    this.applyVisibility();
  }

  private uninstall() {
    const m = this.map;
    if (!styleWritable(m)) return;
    for (const l of this.style?.layers ?? []) if (m.getLayer(l.id as string)) m.removeLayer(l.id as string);
    if (m.getSource(METRO_SOURCE)) m.removeSource(METRO_SOURCE);
    for (const [layer, own] of this.baseFilters) if (m.getLayer(layer)) m.setFilter(layer, (own ?? null) as FilterSpecification | null);
    this.baseFilters.clear();
    this.installed = false;
  }

  private applyVisibility() {
    const m = this.map;
    if (!this.installed || !styleWritable(m)) return;
    for (const l of this.style?.layers ?? []) {
      const id = l.id as string,
        want = metroLayerVisible(id, this.state) ? 'visible' : 'none';
      if (m.getLayer(id) && m.getLayoutProperty(id, 'visibility') !== want) m.setLayoutProperty(id, 'visibility', want);
    }
  }

  /**
   * Screen boxes of the interchange and terminus names (interchanges only on the faint set): the stop names keep clear of them, so these
   * win where both would go (MRT design, collision order). From the source's own points, not the drawn names: a name the stop names
   * pushed out would never be drawn to be found.
   */
  obstacleRects(): Rect[] {
    const m = this.map,
      z = m.getZoom();
    if (!this.installed || !this.state?.visible || z < NAME_MIN_ZOOM) return [];
    const maxRank = this.state.dim ? 0 : 1,
      size = z < 13 ? 11 : z < 14 ? 11.5 : z < 15 ? 12 : z < 16 ? 12.5 : 13,
      r = size * 0.9, // the disc and the gap to the name
      { width, height } = m.getCanvas().getBoundingClientRect(),
      out: Rect[] = [];
    for (const f of this.style?.source.data.features ?? []) {
      const p = f.properties;
      if (!p?.name || !(p.rank <= maxRank) || f.geometry.type !== 'Point') continue;
      const q = m.project(f.geometry.coordinates as [number, number]);
      if (q.x < -200 || q.y < -50 || q.x > width + 50 || q.y > height + 50) continue;
      let em = 0;
      for (const ch of String(p.name)) em += ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.6;
      // The disc and the name's first choice, to its right.
      out.push({ x0: q.x - r, y0: q.y - size * 0.75 - 3, x1: q.x + r + Math.min(em, 8) * size + 3, y1: q.y + size * 0.75 + 3 }); // 3 px: the halo and the text padding
    }
    return out;
  }
}
