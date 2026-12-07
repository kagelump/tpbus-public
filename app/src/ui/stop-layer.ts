import { projectTapPosition, type AppMap } from './map-api';
import type * as maplibregl from 'maplibre-gl';
import type { Place } from '../core/types';
import { DEFAULT_LANG, type Lang } from '../core/i18n';
import { palOf } from '../core/theme';
import { withLocalCjk } from '../data/base-style';
import { stopFeatureCollection, importance, labelText } from '../core/stopfeatures';
import {
  dropNamedStops,
  labelProps,
  placeStopLabels,
  zoomBand,
  type Anchor,
  type Cand,
  type Dot,
  type Prev,
  type Rect,
  type Seg,
} from '../core/stoplabels';
import type { TapDot } from '../core/maptap';
import { styleWritable } from './map-rebuild';
import { roundedSquareSdf } from '../core/sdf-icon';
import type { AppCamera } from '../presentation/app-camera';

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
/**
 * Context a dot can be in (feature-state `ctx`): 0 default, 2 nearby, 3 on the open route, 4 search match, 5 sibling side of the open place,
 * 6 not drawn here (the open stop's DOM callout, or a route stop the rt-* overlay paints), 7 a starred side and 8 the side of the
 * zero-state carousel card in view (#328: on the free map only, in their own colour, without dimming the other stops).
 */
export interface StopContext {
  route: Set<string> | null;
  routeTerminals: Set<string>;
  search: string[] | null;
  nearby: string[] | null;
  selected: { pid: string; lid: string; sides: string[] } | null;
  /** stops the route view already names with a pill */ pillLids?: ReadonlySet<string> | null;
  /** The zero-state sheet's highlights (location ids): the carousel card in view, and every starred side. */
  marks?: { active: string | null; starred: readonly string[] } | null;
}
/** Highlight colours: the palette entries iOS draws the same sides in (core/zero-state MARK_*_COLOR; NativeRendererController.paletteHex). */
export const MARK_ACTIVE_HEX = '#4c5f9b',
  MARK_STARRED_HEX = '#8a5a12';
const sameMarks = (a: StopContext['marks'], b: StopContext['marks']) =>
  a === b ||
  (!!a && !!b && a.active === b.active && a.starred.length === b.starred.length && a.starred.every((id, i) => id === b.starred[i]));
function sameIds(a?: ReadonlySet<string> | null, b?: ReadonlySet<string> | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function sameList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  return a === b || ((a?.length ?? 0) === (b?.length ?? 0) && (!a || a.every((id, i) => id === b?.[i])));
}

function sameSelection(a: StopContext['selected'], b: StopContext['selected']): boolean {
  return a === b || (!!a && !!b && a.pid === b.pid && a.lid === b.lid && sameList(a.sides, b.sides));
}

const OFF: Record<Anchor, [number, number]> = {
  left: [0.7, 0],
  right: [-0.7, 0],
  top: [0, 0.7],
  bottom: [0, -0.7],
  'top-left': [0.6, 0.6],
  'top-right': [-0.6, 0.6],
  'bottom-left': [0.6, -0.6],
  'bottom-right': [-0.6, -0.6],
};

/** Every physical stop is one GPU circle (no clustering, no per-stop DOM). A handful of priority labels are placed in JS (see core/stoplabels) and drawn by one symbol layer; there are no leader lines. */
export class StopLayer {
  private places: readonly Place[] = [];
  private imp = new Map<string, number>();
  private byPid = new Map<string, Place>();
  private lidToPid = new Map<string, string>();
  private placesDirty = false;
  private lang: Lang = DEFAULT_LANG;
  private ctx: StopContext = { route: null, routeTerminals: new Set(), search: null, nearby: null, selected: null };
  private applied = new Map<string, { ctx: number; col?: string }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private band = 0;
  private prev = new Map<string, Prev>();
  private sig = '';
  /** Hard obstacles for labels (screen px, relative to the map canvas) and the usable band, supplied by the page. */
  getObstacles: () => { rects: Rect[]; band: Rect; segs?: Seg[] } = () => ({ rects: [], band: { x0: 8, y0: 80, x1: 360, y1: 500 } });
  /** `camera`: the adapter's signal for its own camera animation, so labels are placed once it settles rather than on every frame. */
  constructor(
    private map: AppMap,
    beforeId?: string,
    private camera: AppCamera | null = null,
  ) {
    const m = map;
    m.setGlobalStateProperty('markers', 1);
    m.setGlobalStateProperty('ctxOn', false);
    m.addSource('stops', { type: 'geojson', data: EMPTY, promoteId: 'lid', buffer: 32 });
    m.addSource('stop-labels', { type: 'geojson', data: EMPTY });
    const CTX: any = ['coalesce', ['feature-state', 'ctx'], 0],
      MK: any = ['global-state', 'markers'],
      DIM: any = ['all', ['global-state', 'ctxOn'], ['==', CTX, 0]];
    const MKR: any = ['max', MK, ['case', ['==', CTX, 3], 1, 0]]; // the open route's stops stay drawn (and tappable) in the stop view
    const shown = (full: any, dim: number): any => ['case', ['==', CTX, 6], 0, ['*', MKR, ['case', DIM, dim, ['>=', CTX, 2], 1, full]]]; // the open stop is drawn by its callout
    const op = (full: any, dim: number): any => [
      'interpolate',
      ['linear'],
      ['zoom'],
      12.5,
      ['case', ['>=', CTX, 2], shown(1, 1), 0],
      13.2,
      shown(full, dim),
    ];
    m.addLayer(
      {
        id: 'stop-halo',
        type: 'circle',
        source: 'stops',
        minzoom: 11,
        paint: {
          // The card in view glows (a wide soft disc, as iOS draws `glow`); a search match keeps its ring.
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13,
            ['case', ['==', CTX, 8], 14, 7.5],
            17,
            ['case', ['==', CTX, 8], 22, 9.5],
            19,
            ['case', ['==', CTX, 8], 26, 10.5],
          ],
          'circle-color': ['match', CTX, 8, MARK_ACTIVE_HEX, '#146d50'],
          'circle-stroke-width': 0,
          'circle-blur': ['case', ['==', CTX, 8], 0.75, 0],
          'circle-opacity': ['*', MK, ['case', ['==', CTX, 8], 0.6, ['==', CTX, 4], 0.22, 0]],
          'circle-pitch-alignment': 'viewport',
        },
      },
      beforeId,
    );
    // A rounded square (a distance field, so its colour follows the stop's state and it gets a real white halo) with a white bus on it.
    // Size follows zoom only: layout expressions cannot read feature-state.
    m.addImage('stop-sq', roundedSquareSdf(DOT), { pixelRatio: DOT.pixelRatio, sdf: true });
    m.addImage('stop-bus', busImage(), { pixelRatio: SQ_SCALE });
    const sizeBy = (k: number): any => ['interpolate', ['linear'], ['zoom'], 11, 0.4 * k, 13, 0.55 * k, 15, 0.7 * k, 17, 0.85 * k, 19, k];
    const size = sizeBy(1);
    const col: any = [
      'case',
      DIM,
      '#8fa39b',
      ['match', CTX, 3, '#9b3d5e', [5, 7, 8], ['coalesce', ['feature-state', 'col'], '#146d50'], '#146d50'],
    ];
    const sym = {
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'icon-size': size,
    } as const;
    m.addLayer(
      {
        id: 'stop-dot',
        type: 'symbol',
        source: 'stops',
        minzoom: 11,
        layout: { ...sym, 'icon-image': 'stop-sq', 'icon-size': sizeBy(DOT_SCALE) } as any,
        paint: {
          'icon-color': col,
          'icon-halo-color': '#ffffff',
          'icon-halo-width': ['case', ['any', ['==', CTX, 4], ['==', CTX, 8]], 2.5, 1.6],
          'icon-opacity': op(0.95, 0.55),
        },
      },
      beforeId,
    );
    m.addLayer(
      {
        id: 'stop-bus',
        type: 'symbol',
        source: 'stops',
        minzoom: 13.5,
        layout: { ...sym, 'icon-image': 'stop-bus' } as any,
        paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.2, shown(0.95, 0.55)] },
      },
      beforeId,
    );
    const offs: any = [
      'match',
      ['get', 'anc'],
      ...(Object.entries(OFF) as [Anchor, [number, number]][]).slice(0, -1).flatMap(([k, v]) => [k, ['literal', v]]),
      ['literal', OFF['bottom-right']],
    ];
    m.addLayer(
      {
        id: 'stop-label',
        type: 'symbol',
        source: 'stop-labels',
        layout: {
          'text-field': ['get', 'text'],
          'text-font': withLocalCjk(['Noto Sans Bold']),
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11.5, 16, 13.5, 18, 14],
          'text-anchor': ['get', 'anc'],
          'text-offset': offs,
          'text-max-width': 8,
          'text-line-height': 1.15,
          'text-justify': 'auto',
          'text-padding': 4,
          'symbol-sort-key': ['-', ['get', 'pr']],
          'text-allow-overlap': false,
          'text-ignore-placement': false,
          'text-pitch-alignment': 'viewport',
          'text-rotation-alignment': 'viewport',
        },
        paint: {
          'text-color': ['match', ['get', 'kind'], 'route', '#7a2e4a', 'search', '#0e5a41', '#1f5a47'],
          'text-halo-color': 'rgba(255,255,255,0.95)',
          'text-halo-width': 1.8,
          'text-halo-blur': 0.3,
          'text-opacity': MK,
        },
      },
      beforeId,
    );
    // Place once the camera settles: after a user gesture or a MapLibre ease (one moveend), or after the app's own animation, whose
    // jumpTo per frame fires moveend on every frame (those wait for the adapter's settle).
    m.on('moveend', () => {
      if (!this.camera?.moving) this.schedule();
    });
    camera?.onSettle(() => this.schedule(0));
    // `idle` follows every clean frame, including a signal head's pulse and this layer's own label write: place again only when what
    // place() reads has changed since it ran (new tiles of the dots it queries, or another source's tiles that moved an obstacle).
    m.on('sourcedata', e => {
      if (!e.tile || e.sourceId === 'stop-labels') return;
      if (e.sourceId === 'stops') this.dotsStale = true;
      else this.obstaclesStale = true;
    });
    m.on('idle', () => {
      if (this.camera?.moving || this.markersV < 0.5) return;
      if (this.dotsStale) this.schedule(0);
      else if (this.obstaclesStale) {
        this.obstaclesStale = false;
        if (obstacleKey(this.getObstacles()) !== this.obstaclesKey) this.schedule(0);
      }
    });
  }
  /** Tiles of `stops` (or of another source) loaded since the last place(); the obstacles that place() used. */
  private dotsStale = true;
  private obstaclesStale = false;
  private obstaclesKey = '';
  setPlaces(places: readonly Place[], weightOf: (p: Place) => number) {
    this.places = places;
    this.imp = importance(places, weightOf);
    this.byPid = new Map(places.map(p => [p.id, p]));
    this.lidToPid = new Map(places.flatMap(p => p.locations.map(l => [l.id, p.id] as const)));
    this.placesDirty = true;
    this.writePlaces();
    this.sig = '';
    this.applyStates();
    this.schedule(0);
  }
  private writePlaces() {
    if (!this.placesDirty || !styleWritable(this.map)) return;
    const source = this.map.getSource<maplibregl.GeoJSONSource>('stops');
    if (!source) return;
    source.setData(stopFeatureCollection(this.places));
    this.placesDirty = false;
  }
  /** Stop dots/labels fade with the stop-view crossfade (one global value, no per-layer paint calls). */
  private markersV = 1;
  /** Quantised to 0/1: the dot paint is data-driven (feature-state), so changing this paint can relayout the visible stop tiles; a smooth fade would do that ~20 times per transition. */
  setMarkers(v: number) {
    const q = v >= 0.5 ? 1 : 0;
    if (q === this.markersV) return;
    this.markersV = q;
    if (styleWritable(this.map)) this.map.setGlobalStateProperty('markers', q); // else restoreMapState writes it
    this.sig = '';
    this.schedule(0);
  }
  setLanguage(lang: Lang) {
    if (lang === this.lang) return;
    this.lang = lang;
    this.sig = '';
    this.schedule(0);
  }
  /** The route overlay paints its own stops (rt-*); update that flag with the same context that supplies the route ids. */
  private routePaintsStops = false;
  setContext(patch: Partial<StopContext>, routePaintsStops = this.routePaintsStops) {
    const last = this.ctx,
      next = { ...last, ...patch };
    const dotsChanged =
      routePaintsStops !== this.routePaintsStops ||
      !sameIds(last.route, next.route) ||
      !sameList(last.search, next.search) ||
      !sameList(last.nearby, next.nearby) ||
      !sameSelection(last.selected, next.selected) ||
      !sameMarks(last.marks, next.marks);
    if (!dotsChanged && sameIds(last.routeTerminals, next.routeTerminals) && sameIds(last.pillLids, next.pillLids)) return;
    this.ctx = next;
    this.routePaintsStops = routePaintsStops;
    if (dotsChanged) this.applyStates();
    this.sig = '';
    this.schedule(0);
  }
  routeHas(lid: string) {
    return !!this.ctx.route?.has(lid);
  }
  pidOf(lid: string) {
    return this.lidToPid.get(lid);
  }
  private applyStates() {
    if (!styleWritable(this.map)) return; // MapLibre is rebuilding its style: restoreMapState applies the context
    const m = this.map,
      want = new Map<string, { ctx: number; col?: string }>(),
      put = (lid: string, ctx: number, col?: string) => {
        if ((want.get(lid)?.ctx ?? 0) < ctx) want.set(lid, { ctx, col });
      };
    const c = this.ctx;
    for (const pid of c.nearby ?? []) for (const l of this.byPid.get(pid)?.locations ?? []) put(l.id, 2);
    for (const lid of c.route ?? []) put(lid, this.routePaintsStops ? 6 : 3); // hidden when the route overlay draws them itself
    for (const pid of c.search ?? []) for (const l of this.byPid.get(pid)?.locations ?? []) put(l.id, 4);
    if (c.selected) c.selected.sides.forEach((lid, i) => put(lid, lid === c.selected!.lid ? 6 : 5, palOf(i).c));
    // The zero-state sheet's highlights belong to the free map: never over an open stop or route.
    if (c.marks && !c.selected && !c.route) {
      for (const lid of c.marks.starred) put(lid, 7, MARK_STARRED_HEX);
      if (c.marks.active) put(c.marks.active, 8, MARK_ACTIVE_HEX);
    }
    for (const [lid, s] of want) {
      const a = this.applied.get(lid);
      if (!a || a.ctx !== s.ctx || a.col !== s.col) m.setFeatureState({ source: 'stops', id: lid }, { ctx: s.ctx, col: s.col });
    }
    for (const lid of this.applied.keys()) if (!want.has(lid)) m.setFeatureState({ source: 'stops', id: lid }, { ctx: 0, col: undefined });
    this.applied = want;
    const dim = !!(c.route || c.search?.length || c.nearby?.length);
    if (m.getGlobalState().ctxOn !== dim) m.setGlobalStateProperty('ctxOn', dim);
  }
  /**
   * MapLibre restored the source data from its style snapshot. Flush any catalog update received while it was gone, then restore the
   * global and feature state that the snapshot doesn't preserve.
   */
  restoreMapState() {
    const m = this.map;
    this.writePlaces();
    m.setGlobalStateProperty('markers', this.markersV);
    this.applied.clear(); // the new style has no feature state
    this.applyStates();
    this.sig = '';
    this.schedule(0);
  }
  /** The stop a tap on a visible label means (the label's text box, which can reach far from its dot), if any. */
  labelAt(x: number, y: number): { pid: string; lid: string } | null {
    if (this.markersV < 0.5) return null;
    const f = this.map.queryRenderedFeatures(
      [
        [x - 3, y - 3],
        [x + 3, y + 3],
      ],
      { layers: ['stop-label'] },
    )[0];
    if (!f || !f.properties.lid) return null;
    return { pid: String(f.properties.pid), lid: String(f.properties.lid) };
  }
  /** Stop dots under (near) a screen point, for taps. Skips dots that are not drawn. */
  dotsAt(x: number, y: number, pad = 24, routeOnly = false): TapDot[] {
    const m = this.map,
      z = m.tapProjection?.zoom ?? m.getZoom(),
      r = z >= 19 ? 8 : z >= 17 ? 7 : z >= 15 ? 5.5 : z >= 13 ? 4.5 : 3.5,
      out: TapDot[] = [];
    for (const f of m.queryRenderedFeatures(
      [
        [x - pad, y - pad],
        [x + pad, y + pad],
      ],
      { layers: ['stop-dot'] },
    )) {
      if (f.geometry.type !== 'Point') continue;
      const lid = String(f.properties.lid),
        cx = Number(f.state?.ctx ?? 0);
      if (cx === 6 || (z < 12.5 && cx < 2) || (routeOnly && cx !== 3)) continue; // the open stop (drawn by the callout), dots that are not drawn at this zoom, and (stop view) everything but the route's stops
      const p = projectTapPosition(m, f.geometry.coordinates as [number, number]);
      if (!out.some(o => o.lid === lid)) out.push({ lid, pid: String(f.properties.pid), x: p.x, y: p.y, r });
    }
    return out;
  }
  /** A label belongs to one of the place's dots, not to the centroid of its sides (which can lie 14-38 m from every dot): the route/search-matched side, else the side nearest the centroid. */
  private repDot(p: Place, c: StopContext, kind: string | null): [number, number] {
    const ls = p.locations;
    let best = ls[0]!,
      bd = Infinity;
    for (const l of ls) {
      const d = (kind === 'route' && c.route?.has(l.id) ? -1e9 : 0) + Math.hypot((l.lon - p.lon) * 100, (l.lat - p.lat) * 111);
      if (d < bd) {
        bd = d;
        best = l;
      }
    }
    return [best.lon, best.lat];
  }
  schedule(ms = 60) {
    clearTimeout(this.timer);
    if (this.camera?.moving) {
      // During the app's own camera animation the settle places (a sheet drag resizes the sheet, which asks, every frame). A long one
      // (the ride view) still gets what was asked for within a second.
      this.deferred = true;
      this.deferTimer ??= setTimeout(() => {
        this.deferTimer = undefined;
        if (this.deferred) this.place();
      }, 1000);
      return;
    }
    this.timer = setTimeout(() => this.place(), ms);
  }
  private deferred = false;
  private deferTimer: ReturnType<typeof setTimeout> | undefined;
  private placedAt = -Infinity;
  private requested = false;
  /** Something the labels must avoid moved (the next bus): place again soon, at most once a second, however often this is asked. */
  requestPlace() {
    if (this.requested) return;
    this.requested = true;
    setTimeout(
      () => {
        this.requested = false;
        if (this.camera?.moving)
          this.schedule(); // the settle places (see schedule)
        else this.place();
      },
      Math.max(60, this.placedAt + 1000 - performance.now()),
    );
  }
  /**
   * Choose and write the few labels. Runs when the camera settles (see the constructor: not on the frames of the app's own camera
   * animation), when new dots or obstacles have been drawn, and on context, language and layout changes.
   */
  place() {
    this.dotsStale = this.obstaclesStale = this.deferred = false;
    const m = this.map,
      src = m.getSource('stop-labels') as maplibregl.GeoJSONSource | undefined;
    if (!src || !this.places.length) return;
    if (this.markersV < 0.5) {
      if (this.sig !== 'off') {
        this.sig = 'off';
        this.prev.clear();
        src.setData(EMPTY);
      }
      return;
    } // the stop view hides every dot and label
    this.placedAt = performance.now();
    const cv = m.getCanvas(),
      W = cv.clientWidth,
      H = cv.clientHeight,
      z = m.getZoom();
    this.band = zoomBand(z, this.band);
    const c = this.ctx,
      searchRank = new Map((c.search ?? []).map((p, i) => [p, i] as const)),
      nearRank = new Map((c.nearby ?? []).map((p, i) => [p, i] as const)),
      routePids = new Set<string>([...(c.route ?? [])].map(l => this.lidToPid.get(l)).filter((p): p is string => !!p));
    const termPids = new Set([...c.routeTerminals].map(l => this.lidToPid.get(l)).filter((p): p is string => !!p)),
      b = m.getBounds(),
      pad = 0.003,
      cands: Cand[] = [];
    const ctxOn = !!(c.route || c.search?.length || c.nearby?.length);
    // The zero-state sheet's highlights are always named: the card in view first, then the starred places.
    const marked = c.marks && !c.selected && !c.route ? c.marks : null,
      activePid = marked?.active ? this.lidToPid.get(marked.active) : undefined,
      starredPids = new Set((marked?.starred ?? []).map(l => this.lidToPid.get(l)).filter((p): p is string => !!p));
    for (const p of this.places) {
      if (p.lon < b.getWest() - pad || p.lon > b.getEast() + pad || p.lat < b.getSouth() - pad || p.lat > b.getNorth() + pad) continue;
      if (c.selected?.pid === p.id) continue; // the open stop has its own callout
      const kind =
        p.id === activePid || searchRank.has(p.id)
          ? 'search'
          : routePids.has(p.id)
            ? 'route'
            : nearRank.has(p.id) || starredPids.has(p.id)
              ? 'near'
              : ctxOn
                ? null
                : 'imp';
      const imp = this.imp.get(p.id) ?? 0;
      if (ctxOn && kind === null && imp < 0.45) continue; // while a context is active unrelated labels need real importance
      // One label per cluster of dots: a place whose sides are far apart on screen (opposite corners of a junction) names each corner, so every dot has a name beside it.
      const pts = p.locations.map(l => ({ l, q: m.project([l.lon, l.lat]) })),
        used = new Set<number>();
      pts.forEach((a0, i) => {
        if (used.has(i)) return;
        const group = [i];
        used.add(i);
        pts.forEach((o, j) => {
          if (!used.has(j) && Math.hypot(o.q.x - a0.q.x, o.q.y - a0.q.y) < 40) {
            group.push(j);
            used.add(j);
          }
        });
        const members = group.map(k => pts[k]!);
        if (kind === 'route' && !members.some(x => c.route?.has(x.l.id))) return; // the route's name goes beside the route's own stop, not the other side of the road
        const lead = members.find(x => kind === 'route' && c.route?.has(x.l.id)) ?? members[0]!;
        cands.push({
          place: p.id,
          repLid: lead.l.id,
          pid: group.length === p.locations.length ? p.id : `${p.id}#${i}`,
          lids: new Set(members.map(x => x.l.id)),
          text: labelText(p, this.lang),
          x: lead.q.x,
          y: lead.q.y,
          ll: [lead.l.lon, lead.l.lat],
          kind: kind === 'imp' ? null : (kind ?? null),
          rank: p.id === activePid ? -1 : (searchRank.get(p.id) ?? nearRank.get(p.id) ?? 0),
          imp,
          terminal: termPids.has(p.id),
        });
      });
    }
    const dots: Dot[] = [];
    // The open route's stops are hidden here because the route overlay paints them (from zoom 12 on the approach path, 13 elsewhere): labels still clear those.
    const routeDot = (lid: string) => z >= 12 && this.routePaintsStops && !!c.route?.has(lid);
    // Below 12.5 only dots in a context (ctx >= 2) are drawn and kept below: with none, skip the whole-viewport query (thousands of dots at z11).
    const anyShown = z >= 12.5 || [...this.applied.values()].some(a => a.ctx >= 2);
    for (const f of anyShown ? m.queryRenderedFeatures({ layers: ['stop-dot'] }) : []) {
      if (f.geometry.type !== 'Point') continue;
      const lid = String(f.properties.lid),
        state = Number(f.state?.ctx ?? 0),
        painted = state === 6 && routeDot(lid);
      if (!painted && (state === 6 || (z < 12.5 && state < 2))) continue;
      const q = m.project(f.geometry.coordinates as [number, number]);
      dots.push({
        pid: String(f.properties.pid),
        lid,
        x: q.x,
        y: q.y,
        r: painted ? 7.5 : z >= 17 ? 7 : z >= 15 ? 5.5 : 4.5,
        faint: state === 0 && !!c.route,
      });
    }
    const obstacles = this.getObstacles(),
      { rects, band, segs } = obstacles;
    this.obstaclesKey = obstacleKey(obstacles);
    const placed = placeStopLabels({
      cands: dropNamedStops(cands, c.pillLids),
      dots,
      rects,
      segs,
      band: { x0: Math.max(8, band.x0), x1: Math.min(W - 8, band.x1), y0: band.y0, y1: Math.min(H - 6, band.y1) },
      zoom: z,
      bandIdx: this.band,
      ctxOn,
      prev: this.prev,
      nowMs: performance.now(),
    });
    const sig = placed.map(p => `${p.pid}:${p.anchor}:${p.text}`).join('|') + '|' + this.lang;
    if (sig === this.sig) return;
    this.sig = sig;
    const now = performance.now();
    this.prev = new Map(placed.map(p => [p.pid, { anchor: p.anchor, shownAt: this.prev.get(p.pid)?.shownAt ?? now }]));
    const byKey = new Map(cands.map(cd => [cd.pid, cd] as const));
    src.setData({
      type: 'FeatureCollection',
      features: placed.map(p => {
        const cd = byKey.get(p.pid)!;
        return { type: 'Feature' as const, properties: labelProps(p, cd), geometry: { type: 'Point' as const, coordinates: cd.ll! } };
      }),
    });
  }
}

/** What the labels avoid, to the half pixel: an idle re-places only when this changed. */
const obstacleKey = (o: { rects: Rect[]; band: Rect; segs?: Seg[] }) =>
  JSON.stringify([o.rects, o.band, o.segs ?? null], (_k, v: unknown) => (typeof v === 'number' ? Math.round(v * 2) / 2 : v));
const SQ_SCALE = 3,
  SQ = 24;
/**
 * The stop marker's body: a 20 x 20 px rounded square (radius 6 at icon-size 1, the bus image's scale) as a distance field. MapLibre's
 * halo can reach at most 6 icon px beyond the edge (see core/sdf-icon), which at z11 (icon-size 0.4) is 2.4 screen px: too little for a
 * 2.5 px search-match halo plus its antialiasing. So the square is drawn at half that scale (10 px, radius 3) with 5 px of room around it,
 * and its icon-size is doubled (DOT_SCALE): the same square on screen, twice the halo reach. 6 texels per icon px keep it as sharp as the
 * bus image at 3x. The room makes the icon's query box 40 rather than 24 px at the bus scale; taps do not change (dotsAt's callers pick by
 * distance to the dot's centre, well inside its 24 px search box).
 */
const DOT = { side: 10, radius: 3, margin: 5, pixelRatio: 6 },
  DOT_SCALE = (SQ - 4) / DOT.side;
/** A white front-view bus (windscreen and lights cut out so the square's colour shows through). */
function busImage(): ImageData {
  const cv = document.createElement('canvas');
  cv.width = cv.height = SQ * SQ_SCALE;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.scale(SQ_SCALE, SQ_SCALE);
  g.fillStyle = '#fff';
  g.beginPath();
  g.roundRect(6, 5.5, 12, 11.5, 2.2);
  g.fill(); // body
  g.fillRect(7.2, 16.5, 2.4, 2.6);
  g.fillRect(14.4, 16.5, 2.4, 2.6); // wheels
  g.globalCompositeOperation = 'destination-out';
  g.beginPath();
  g.roundRect(7.4, 7, 9.2, 4.6, 1);
  g.fill(); // windscreen
  g.beginPath();
  g.arc(8.6, 14.2, 1, 0, Math.PI * 2);
  g.arc(15.4, 14.2, 1, 0, Math.PI * 2);
  g.fill(); // lights
  g.fillRect(8, 3.8, 8, 1.2); // (destination-out on empty pixels: no-op)
  return g.getImageData(0, 0, SQ * SQ_SCALE, SQ * SQ_SCALE);
}
