// The MRT and light-rail layer on the GL JS map (contract §21): the page hands over the source and style layers (core/metro-style.ts)
// once it has read the network; the lines go in under the 3D buildings and the base labels, so the app's own routes, stops and buses stay
// above them, and the station discs and names just under the stop names. While they are on the map, the base map's own subway drawing
// inside Greater Taipei moves to stand-in layers that show only while ours is hidden (core/metro-inject.ts). The scene's `metro` part
// only switches which set of layers shows.
import type { FilterSpecification, LayerSpecification, Map as MapLibreMap, SourceSpecification } from 'maplibre-gl';
import { metroSelectionFeatures } from '../../core/metro-selection';
import {
  EMPTY_METRO_SEL,
  METRO_DIM_PREFIX,
  METRO_OVER_PREFIX,
  METRO_PREFIX,
  METRO_SEL_PREFIX,
  METRO_SEL_SOURCE,
  METRO_SOURCE,
  andFilter,
  metroBaseCopy,
  metroBaseLayers,
  metroBeforeId,
  metroLayerVisible,
  metroOverBeforeId,
} from '../../core/metro-inject';
import type { MetroStyle } from '../../core/metro-style';
import type { MetroLayerState } from '../../renderer-api';
import { withLocalCjk } from '../../data/base-style';
import { styleWritable } from './map-rebuild';

/** These go above the stop dots and icons, just below the stop names, in this order (bottom to top): the discs are never buried under a
 *  stop's icon, and the names are not pushed off by the icons' collision boxes; the stop names still win (MRT design, collision order,
 *  and the step-2 UX review). The faint set's discs stay low: with a stop or route open, the stops lead. */
const ABOVE_STOP_DOTS = [
  `${METRO_PREFIX}station`,
  `${METRO_PREFIX}xfer`,
  `${METRO_PREFIX}name`,
  `${METRO_PREFIX}name-end`,
  `${METRO_PREFIX}name-xfer`,
  `${METRO_DIM_PREFIX}name-xfer`,
  `${METRO_SEL_PREFIX}ring`,
  `${METRO_SEL_PREFIX}exit`,
  `${METRO_SEL_PREFIX}name`,
  `${METRO_SEL_PREFIX}exit-label`,
];
/** The free map's station names: they leave out the open station's, which has its own layer (`metro-sel-name`). */
const FREE_NAMES = [`${METRO_PREFIX}name`, `${METRO_PREFIX}name-end`, `${METRO_PREFIX}name-xfer`];
const STOP_NAMES = 'stop-label';
/** The interchange and terminus names start here (core/metro-style.ts). */
const NAME_MIN_ZOOM = 11.5;
/** The open station's name's size (core/metro-style.ts `metro-sel-name`). */
const SEL_NAME_SIZE = 14;
/** The open station's exits show from here (core/metro-style.ts `metro-sel-exit`). */
const EXIT_MIN_ZOOM = 15.5;

type Rect = { x0: number; y0: number; x1: number; y1: number };
type AnyLayer = { id: string; type?: string; source?: unknown; 'source-layer'?: string; filter?: unknown; layout?: unknown };

export class MetroLayer {
  /** The style wanted (null: none, the layer switched off in Settings). */
  private style: MetroStyle | null = null;
  /** The style whose layers are on the map now, with the ids it added, the base layers' own filters before ours were ANDed on, and the name
   *  the free map's names leave out ('': none). */
  private onMap: { style: MetroStyle; ids: string[]; baseFilters: Map<string, unknown>; leftOut: string } | null = null;
  private state: MetroLayerState | undefined;

  constructor(private readonly map: MapLibreMap) {}

  /** New layers (the network read, or names in another language), or none (the layer switched off in Settings). */
  setStyle(style: MetroStyle | null): void {
    this.style = style;
    this.reconcile();
  }

  setState(state: MetroLayerState | undefined): void {
    const sel = this.state?.selected;
    this.state = state;
    this.applyVisibility();
    if (state?.selected !== sel) this.writeSelection();
  }

  /** The open station's ring, name and exits into the selection source (empty: none), and its name out of the free map's. */
  private writeSelection() {
    const m = this.map;
    if (!this.onMap || !styleWritable(m)) return;
    const src = m.getSource(METRO_SEL_SOURCE) as { setData?: (d: GeoJSON.FeatureCollection) => void } | undefined;
    const sel = this.state?.visible ? this.state.selected : undefined;
    src?.setData?.(sel ? metroSelectionFeatures(sel) : (EMPTY_METRO_SEL.data as unknown as GeoJSON.FeatureCollection));
    const name = sel?.name ?? '';
    if (name === this.onMap.leftOut) return;
    this.onMap.leftOut = name;
    for (const l of this.onMap.style.layers as { id: string; filter?: unknown }[])
      if (FREE_NAMES.includes(l.id) && m.getLayer(l.id))
        m.setFilter(l.id, (name ? andFilter(l.filter, ['!=', ['get', 'name'], name]) : l.filter) as FilterSpecification);
  }

  /** MapLibre rebuilt the style from its snapshot: what was on the map came back with it; a change asked for meanwhile is made now. */
  restoreMapState(): void {
    this.reconcile();
  }

  /** Brings the map in line with the wanted style; a no-op while the style cannot be written (it is retried on restoreMapState). */
  private reconcile() {
    if (!styleWritable(this.map)) return;
    if (this.onMap?.style !== this.style) {
      this.uninstall();
      this.install();
    }
    this.applyVisibility();
    this.writeSelection();
  }

  private install() {
    const m = this.map,
      s = this.style;
    if (!s) return;
    const ids: string[] = [],
      baseFilters = new Map<string, unknown>();
    if (!m.getSource(METRO_SOURCE)) m.addSource(METRO_SOURCE, s.source as SourceSpecification);
    if (!m.getSource(METRO_SEL_SOURCE)) m.addSource(METRO_SEL_SOURCE, structuredClone(EMPTY_METRO_SEL) as unknown as SourceSpecification);
    const all = () => m.getStyle().layers as AnyLayer[];
    for (const h of s.hide)
      for (const l of metroBaseLayers(all(), h)) {
        const layers = all(),
          next = layers[layers.findIndex(x => x.id === l.id) + 1]?.id;
        const copy = metroBaseCopy(l, h.term);
        if (!m.getLayer(copy.id)) m.addLayer(copy as LayerSpecification, next);
        ids.push(copy.id);
        baseFilters.set(l.id, l.filter);
        m.setFilter(l.id, andFilter(l.filter, ['!', h.term]) as FilterSpecification);
      }
    const before = metroBeforeId(all());
    // The faint lines over the 3D buildings: just above the last one (under the you-are-here cone), else with the rest.
    const over = all().some(l => l.type === 'fill-extrusion') ? metroOverBeforeId(all()) : before;
    const above = (id: string) => ABOVE_STOP_DOTS.includes(id) && !!m.getLayer(STOP_NAMES);
    for (const l of s.layers) {
      const layout: Record<string, unknown> = { ...(l.layout as Record<string, unknown>), visibility: 'none' };
      // The labels in the page's own CJK faces first, as the stop names (the base map's glyph server has none worth the download).
      if (Array.isArray(layout['text-font'])) layout['text-font'] = withLocalCjk(layout['text-font'] as string[]);
      const spec = { ...l, layout } as LayerSpecification;
      if (!above(spec.id) && !m.getLayer(spec.id)) m.addLayer(spec, spec.id.startsWith(METRO_OVER_PREFIX) ? over : before);
      ids.push(spec.id);
    }
    // In ABOVE_STOP_DOTS' order, each just under the stop names: so the last added is the top.
    for (const id of ABOVE_STOP_DOTS) {
      const l = s.layers.find(x => x.id === id);
      if (!l || !above(id) || m.getLayer(id)) continue;
      const layout: Record<string, unknown> = { ...(l.layout as Record<string, unknown>), visibility: 'none' };
      if (Array.isArray(layout['text-font'])) layout['text-font'] = withLocalCjk(layout['text-font'] as string[]);
      m.addLayer({ ...l, layout } as LayerSpecification, STOP_NAMES);
    }
    this.onMap = { style: s, ids, baseFilters, leftOut: '' };
  }

  private uninstall() {
    const m = this.map,
      on = this.onMap;
    if (!on) return;
    for (const id of on.ids) if (m.getLayer(id)) m.removeLayer(id);
    if (m.getSource(METRO_SOURCE)) m.removeSource(METRO_SOURCE);
    if (m.getSource(METRO_SEL_SOURCE)) m.removeSource(METRO_SEL_SOURCE);
    for (const [layer, own] of on.baseFilters) if (m.getLayer(layer)) m.setFilter(layer, (own ?? null) as FilterSpecification | null);
    this.onMap = null;
  }

  private applyVisibility() {
    const m = this.map,
      on = this.onMap;
    if (!on || !styleWritable(m)) return;
    for (const id of on.ids) {
      const want = metroLayerVisible(id, this.state) ? 'visible' : 'none';
      if (m.getLayer(id) && m.getLayoutProperty(id, 'visibility') !== want) m.setLayoutProperty(id, 'visibility', want);
    }
  }

  /**
   * Screen boxes of the interchange and terminus names (interchanges only on the faint set), and of the open station's ring and exits: the
   * stop names keep clear of them, so these win where both would go (MRT design, collision order). From the source's own points, not the
   * drawn names: a name the stop names pushed out would never be drawn to be found.
   */
  obstacleRects(): Rect[] {
    const m = this.map,
      z = m.getZoom();
    if (!this.onMap || !this.state?.visible || z < NAME_MIN_ZOOM) return [];
    const maxRank = this.state.dim ? 0 : 1,
      size = z < 13 ? 11 : z < 14 ? 11.5 : z < 15 ? 12 : z < 16 ? 12.5 : 13,
      r = size * this.onMap.style.nameOffset.reduce((em, [from, v]) => (from <= z ? v : em), 0.6), // the disc and the gap to the name
      { width, height } = m.getCanvas().getBoundingClientRect(),
      out: Rect[] = [];
    /** The disc and the name's first choice, to its right. 3 px: the halo and the text padding. */
    const named = (at: readonly [number, number], name: string, px: number, gap: number) => {
      const q = m.project([at[0], at[1]]);
      if (q.x < -200 || q.y < -50 || q.x > width + 50 || q.y > height + 50) return;
      let em = 0;
      for (const ch of name) em += ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.6;
      out.push({ x0: q.x - gap, y0: q.y - px * 0.75 - 3, x1: q.x + gap + Math.min(em, 8) * px + 3, y1: q.y + px * 0.75 + 3 });
    };
    // The open station: its ring and name, and from their zoom its exits (core/metro-style.ts `metro-sel-…`), which a stop name must not cover.
    const sel = this.state.selected;
    if (sel) {
      const box = (at: readonly [number, number], half: number) => {
        const q = m.project([at[0], at[1]]);
        out.push({ x0: q.x - half, y0: q.y - half, x1: q.x + half, y1: q.y + half });
      };
      box(sel.at, z < 15 ? 14 : z < 17 ? 16 : 17);
      if (sel.name) named(sel.at, sel.name, SEL_NAME_SIZE, (r / size) * SEL_NAME_SIZE);
      if (z >= EXIT_MIN_ZOOM) for (const e of sel.exits) box(e.at, z < 17 ? 11 : 12);
    }
    for (const f of this.onMap.style.source.data.features) {
      const p = f.properties;
      if (!p?.name || p.name === sel?.name || !(p.rank <= maxRank) || f.geometry.type !== 'Point') continue;
      named(f.geometry.coordinates as [number, number], String(p.name), size, r);
    }
    return out;
  }
}
