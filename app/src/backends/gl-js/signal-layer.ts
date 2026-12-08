import { projectTapPosition, type AppMap } from '../../ui/map-api';
import type * as maplibregl from 'maplibre-gl';
import type { Lang } from '../../core/i18n';
import { perfFlag } from '../../perf';
import {
  clockBoundS,
  beyondCalendar,
  DEFAULT_CLOCK_U_S as DEFAULT_U,
  type LightState,
  type SignalIntersection,
  type SignalStateBundle,
} from '../../core/signals/state';
import { staticFeatures, siteName, metresToPx, ARM_M, CODE, type PinFeature } from '../../core/signals/display';
import { lightDetail, type LightDetail } from '../../core/signals/detail';
import { STATE_KEY } from '../../core/theme';
import { styleWritable } from './map-rebuild';
import { angDiff, type DirBundle, type DirController } from '../../core/signals/direction';
import {
  controllerView,
  dirCovers,
  dirJunctionFeatures,
  firstAhead,
  junctionView,
  RIDE_HEADS_AHEAD,
  routePasses,
  routeUses,
  usesById,
  type ApproachView,
  type DirFeature,
  type JunctionView,
  type RideCountdown,
  type RouteUse,
} from '../../core/signals/heads';
import { countdownKey, drawHeadImage } from './signal-heads-draw';
import type { LocalFrame, RouteAnchor } from '../../core/route-anchor';
import type { AppCamera } from '../../presentation/app-camera';
import { signalFeatures, signalGate } from '../../presentation/signal-channel';
import { TOKENS } from '../../presentation/tokens';

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
type DirLive = { features: DirFeature[]; sig: string; heads: boolean };
export const SIGNAL_COLOURS: Record<LightState, string> = { green: '#28A66F', red: '#D95752', unknown: '#89939B' };
export const DEFAULT_CLOCK_U_S = DEFAULT_U;
/** Route context weights the selected movement independently of whether a signal is verified. */
const LIVE_OPACITY = ['case', ['==', ['get', 'ru'], 1], 1, ['==', ['get', 'ru'], 0], 0.4, ['global-state', 'ctxOn'], 0.6, 1];
/** Tile zoom of the live sources (see the constructor). */
const LIVE_MAXZOOM = 15;
/** Below this zoom `sig-live` and `sig-foot-l` draw nothing (their minzoom: the signal gate's, TOKENS.signal), so nothing is written to
 *  their source. */
const LIVE_MINZOOM = TOKENS.signal.minZoom;
/** Pixel ratio of the head and badge images (exported for the bus canvas's countdown badges). */
export const HEAD_IMAGE_SCALE = 3;
const SCALE = HEAD_IMAGE_SCALE,
  RECONCILE_MS = 30_000,
  W = 18,
  H = 40,
  PIN_VARIANTS = ['h', 'm', 'p'] as const,
  STATES: LightState[] = ['green', 'red', 'unknown'];

/** A stoplight standing on a stem: dark rounded body, three lamps (red, amber, green from the top), the lamp for the current state lit, tier ring around the body. The anchor is the stem tip, so in 3D the light stands ON its ground point
 *  (the foot circle) instead of floating half its height in front of it. `unlit`: every lamp dim (junction pins and unknown); `tier === null`: no data at all (muted body, no ring). */
function drawPin(state: LightState | 'junction'): ImageData {
  const cv = document.createElement('canvas');
  cv.width = W * SCALE;
  cv.height = H * SCALE;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.scale(SCALE, SCALE);
  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
  };
  g.fillStyle = '#2B3138';
  g.fillRect(W / 2 - 1, 30, 2, 9.5);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 0.8;
  g.strokeRect(W / 2 - 1, 30, 2, 9.5); // stem
  rr(0.75, 0.75, W - 1.5, 31, 6);
  g.fillStyle = '#ffffff';
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0,0,0,0.28)';
  g.stroke(); // halo + hairline: legible on pale ground, roofs and parks
  rr(2.25, 2.25, W - 4.5, 28, 4.6);
  g.fillStyle = '#2B3138';
  g.fill();
  const lit = state === 'red' ? 0 : state === 'green' ? 2 : -1,
    lamps: [string, string][] = [
      ['#FF4B45', '#4A2B2B'],
      ['#FFC21A', '#4A412B'],
      ['#2EE08F', '#1F4A38'],
    ];
  lamps.forEach(([on, off], i) => {
    const cy = 8.5 + i * 7.5;
    if (i === lit) {
      g.beginPath();
      g.arc(W / 2, cy, 4.6, 0, Math.PI * 2);
      g.fillStyle = on + '66';
      g.fill();
    } // glow
    g.beginPath();
    g.arc(W / 2, cy, 3.4, 0, Math.PI * 2);
    g.fillStyle = i === lit ? on : off;
    g.fill();
  });
  return g.getImageData(0, 0, W * SCALE, H * SCALE);
}

/** An unverified light (a published plan exists, or nothing is known): a small pale post-and-box with no lamps, so it reads as "a signal is here" and never as a prediction. Dashed outline = a published plan exists. */
function drawSite(plan: boolean): ImageData {
  const w = 12,
    h = 24,
    cv = document.createElement('canvas');
  cv.width = w * SCALE;
  cv.height = h * SCALE;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.scale(SCALE, SCALE);
  g.fillStyle = '#9AA4AB';
  g.fillRect(w / 2 - 0.8, 15, 1.6, 8.5);
  g.beginPath();
  g.roundRect(1, 1, w - 2, 16, 3.5);
  g.fillStyle = '#ffffff';
  g.fill();
  g.beginPath();
  g.roundRect(2, 2, w - 4, 14, 2.6);
  g.fillStyle = plan ? '#D5DADE' : '#E6E9EB';
  g.fill();
  if (plan) {
    g.lineWidth = 1.2;
    g.strokeStyle = '#5e6b75';
    g.setLineDash([2, 1.5]);
    g.stroke();
  }
  return g.getImageData(0, 0, w * SCALE, h * SCALE);
}

/** A tapped TSDM controller: every approach's view, the junction's stage strip, and the approach that was tapped (k = 'h'). */
export interface DirPick {
  id: string;
  name: string;
  focus: number | null;
  views: ApproachView[];
  junction: JunctionView;
  atMs: number;
  route: RouteUse | null;
}
export interface PickedLight {
  dir?: DirPick;
  id: string;
  kind: 'a' | 'j' | 'p' | 'h';
  ax: 0 | 1;
  heading: number;
  lon: number;
  lat: number;
  /** both axes for a junction pin of a verified intersection */ details: LightDetail[];
  name?: string;
  devices?: string[];
}

/** Signal lights (experimental). Four small GeoJSON sources, six layers, no DOM:
 *  - `sig-static`: unlit pins for every intersection or published controller bus GPS could not verify (debug builds; written once per bundle);
 *  - `sig-live`: the TSDM heads the signals channel picks (presentation/signal-channel.ts `signalFeatures`: a ride's heads ahead, else
 *    those of up to 60 controllers in the exact view from zoom 15.5, the gate the native map uses), plus each gated controller's junction
 *    pin in debug builds (rewritten only when a drawn icon changes, and only from the gate's zoom, where its layers draw);
 *  - `sig-cd`: a ride's countdown badges; `sig-sel`: the selected light's ring. */
export class SignalLayer {
  private bundle: SignalStateBundle | null = null;
  private enabled = false;
  private readonly debug =
    (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1') &&
    (perfFlag('debugsignals') || new URLSearchParams(location.search).has('fixture'));
  private routeContext = false;
  private sig = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private nonStandard = new Set<string>();
  private dir: DirBundle | null = null;
  private dirCs: DirController[] = [];
  private dirById = new Map<string, DirController>();
  private covered = new Set<string>();
  private uses: Map<string, RouteUse[]> | null = null;
  private routeLines: [number, number][][] | null = null;
  private real = false;
  /** The follow-a-bus view: only the route's next few signals, each on the road the bus leaves the junction by, as a full head. */
  private ride = false;
  /** The followed route (the path the bus is pinned to) and the signals it passes, in travel order. */
  private rideRoute: { anchor: RouteAnchor; frame: LocalFrame; passes: RouteUse[] } | null = null;
  /** The passes shown now (the next few from the first one ahead, see passesAhead): rewritten only when the bus reaches a junction. */
  private rideAhead: RouteUse[] = [];
  private rideFirst = -2;
  /** Countdown badge images added so far (one per number, colour ); unused ones are dropped as a ride goes on. */
  private cdImages = new Set<string>();
  private cdSig = '';
  /** The most countdown badges a ride showed since the last read (`takeCountdownsShown`, the native spike's perf log). */
  private cdMost = 0;
  takeCountdownsShown(): number {
    const n = this.cdMost;
    this.cdMost = 0;
    return n;
  }
  private byId = new Map<string, SignalIntersection>();
  lang: Lang = 'zh-Hant';
  onPick: ((p: PickedLight) => void) | null = null;
  /** Device-clock error bound (s) added to every uncertain zone. Conservative by default; Infinity forces everything to unknown. */
  clockUncertaintyS = DEFAULT_CLOCK_U_S;
  now: () => number = () => Date.now();
  /**
   * `otherImages`: the map's resolver for images that are not signal heads (MapLibre keeps one resolver per map). `camera`: the adapter's
   * signal for its own camera animation, so a refresh waits for the animation to settle (see onMoveEnd).
   */
  constructor(
    private map: AppMap,
    private otherImages: ((id: string) => void) | null = null,
    private camera: AppCamera | null = null,
  ) {
    const m = map;
    // The live heads and badges change every second or so, and every change re-tiles the whole source: tiled to z15 rather than z18, a
    // pitched ride view spans a few tiles instead of a dozen or more (z15 still places a point to ~0.15 m).
    for (const id of ['sig-static', 'sig-live', 'sig-sel', 'sig-cd'])
      m.addSource(id, { type: 'geojson', data: EMPTY, ...(id === 'sig-live' || id === 'sig-cd' ? { maxzoom: LIVE_MAXZOOM } : {}) });
    m.setGlobalStateProperty('ctxOn', false);
    for (const st of STATES) for (const t of PIN_VARIANTS) m.addImage(`sig-${CODE[st]}-${t}`, drawPin(st), { pixelRatio: SCALE });
    for (const t of ['h', 'm'] as const) m.addImage(`sig-j-${t}`, drawPin('junction'), { pixelRatio: SCALE });
    m.addImage('sig-j-u', drawPin('junction'), { pixelRatio: SCALE });
    m.setMissingStyleImageResolver(this.resolveHeadImage);
    m.addImage('sig-j-p', drawSite(true), { pixelRatio: SCALE });
    m.addImage('sig-none', drawSite(false), { pixelRatio: SCALE });
    const vis = { visibility: 'none' } as const;
    const foot = {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 2, 19, 3.5],
      'circle-color': '#2B3138',
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1,
      'circle-pitch-alignment': 'map',
      'circle-pitch-scale': 'map',
    } as const;
    const rest = ['*', 0.92, ['-', 1, ['global-state', STATE_KEY]], ['case', ['global-state', 'ctxOn'], 0.6, 1]],
      staticOpacity = ['interpolate', ['linear'], ['zoom'], 17.4, 0, 17.7, rest] as any; // zoom may only be the input of a top-level interpolate
    const pin = {
      'icon-image': ['get', 'icon'],
      'icon-anchor': 'bottom',
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'symbol-z-order': 'viewport-y',
    } as const;

    m.addLayer({
      id: 'sig-foot-s',
      type: 'circle',
      source: 'sig-static',
      minzoom: 17,
      layout: vis,
      paint: { ...foot, 'circle-opacity': staticOpacity, 'circle-stroke-opacity': staticOpacity } as any,
    });
    m.addLayer({
      id: 'sig-foot-l',
      type: 'circle',
      source: 'sig-live',
      minzoom: LIVE_MINZOOM,
      layout: vis,
      filter: this.liveFilter(),
      paint: { ...foot } as any,
    });
    m.addLayer({
      id: 'sig-sel',
      type: 'circle',
      source: 'sig-sel',
      minzoom: LIVE_MINZOOM,
      layout: vis,
      paint: {
        'circle-radius': 10,
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-width': 3,
        'circle-stroke-color': '#146d50',
        'circle-pitch-alignment': 'map',
      },
    });
    m.addLayer({
      id: 'sig-pin-s',
      type: 'symbol',
      source: 'sig-static',
      minzoom: 17,
      layout: { ...pin, ...vis, 'icon-size': ['interpolate', ['linear'], ['zoom'], 17, 0.85, 19, 1, 20, 1.1] } as any,
      paint: { 'icon-opacity': staticOpacity },
    });
    m.addLayer({
      id: 'sig-live',
      type: 'symbol',
      source: 'sig-live',
      minzoom: LIVE_MINZOOM,
      filter: this.liveFilter(),
      layout: { ...pin, ...vis, 'icon-size': SIG_LIVE_SIZE } as any,
      paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], LIVE_MINZOOM, 0, LIVE_MINZOOM + 0.3, LIVE_OPACITY] } as any,
    });
    // ride countdowns: a badge on top of each head, on its own source so the heads are not rewritten every second
    m.addLayer({
      id: 'sig-cd',
      type: 'symbol',
      source: 'sig-cd',
      layout: {
        ...pin,
        ...vis,
        'icon-image': ['get', 'cd'],
        'icon-offset': ['case', ['==', ['get', 'tall'], 1], ['literal', CD_OFFSET_TALL], ['literal', CD_OFFSET]],
      } as any,
    });
    this.ready = true;
    document.addEventListener('visibilitychange', this.onVis);
    m.on('zoom', this.onCamera);
    m.on('pitch', this.onCamera);
    m.on('moveend', this.onMoveEnd);
    this.offSettle = camera?.onSettle(this.onSettle) ?? null;
  }
  private offSettle: (() => void) | null = null;
  private liveFilter(): any {
    if (this.ride) return ['all', ['==', ['get', 'k'], 'h'], ['==', ['get', 'ru'], 1]];
    return ['match', ['get', 'k'], ['h', 'j'], true, false];
  }
  /**
   * Ride mode on (with the path the followed bus is pinned to, or null when the route has no shape: then, as on the native map, the heads
   * in view that the selected route's own movements use, refreshed as the camera settles) or off (see `ride`). Call `setRideProgress` as
   * the bus moves.
   */
  setRide(on: boolean, route: { anchor: RouteAnchor; frame: LocalFrame } | null = null) {
    if (!this.ready) return;
    this.rideRoute = on && route ? { ...route, passes: [] } : null;
    this.ridePasses();
    if (on !== this.ride) {
      this.ride = on;
      if (styleWritable(this.map)) this.writeLayers(); // else restoreMapState writes them
    }
    this.sig = '';
    this.refresh();
  }
  /** The layers' filters, head images, sizes and visibility for the current mode (ride or not, enabled, realistic heads). */
  private writeLayers() {
    const m = this.map,
      on = this.ride;
    for (const id of ['sig-live', 'sig-foot-l']) m.setFilter(id, this.liveFilter());
    m.setLayoutProperty('sig-live', 'icon-image', this.headImage());
    m.setLayoutProperty('sig-live', 'icon-size', on ? 1.5 : SIG_LIVE_SIZE);
    // riding: each head stands on a post at its left edge, the post on the kerb point, so the head never covers the highlighted road
    m.setLayoutProperty('sig-live', 'icon-anchor', on ? 'bottom-left' : 'bottom');
    m.setLayoutProperty('sig-live', 'icon-offset', on ? [-RIDE_STEM_X, 0] : [0, 0]);
    for (const id of ['sig-pin-s', 'sig-foot-s', 'sig-foot-l', 'sig-sel'])
      m.setLayoutProperty(id, 'visibility', on || !this.enabled ? 'none' : 'visible');
    m.setLayoutProperty('sig-cd', 'visibility', on && this.enabled && !this.cdCanvas ? 'visible' : 'none');
    m.setLayoutProperty('sig-live', 'visibility', this.enabled ? 'visible' : 'none');
  }
  /**
   * MapLibre rebuilt its style (backends/gl-js/map-rebuild.ts): the layers and their data are as they were when it was lost. Writes the layers for the current mode (it may have changed meanwhile), the static pins, and the live heads afresh.
   */
  restoreMapState() {
    if (!this.ready) return;
    this.writeLayers();
    this.onCamera();
    (this.map.getSource('sig-static') as maplibregl.GeoJSONSource | undefined)?.setData(
      this.debug && this.bundle ? toFC(staticFeatures(this.bundle, this.covered)) : EMPTY,
    );
    this.sig = '';
    this.cdSig = '';
    this.refresh();
  }
  /** The followed bus is `s` metres along the ride path: heads of junctions it has reached drop off and the next ones come in. */
  setRideProgress(s: number) {
    const r = this.rideRoute;
    if (!r) return;
    const i = firstAhead(r.passes, s); // called every frame: nothing is allocated until the bus reaches a junction
    if (i === this.rideFirst) return;
    this.rideFirst = i;
    this.rideAhead = i < 0 ? [] : r.passes.slice(i, i + RIDE_HEADS_AHEAD);
    this.refresh();
  }
  private ridePasses() {
    const r = this.rideRoute;
    if (r) r.passes = this.dir ? routePasses(this.dir, r.anchor, r.frame) : [];
    this.rideAhead = [];
    this.rideFirst = -2; // the next progress picks the heads again
  }
  /** Head images are drawn on first use from their keys (too many state combinations to prerender). */
  private resolveHeadImage = (id: string) => {
    if (this.map.hasImage(id)) return;
    const image = drawHeadImage(id);
    if (image) {
      this.map.addImage(id, image, { pixelRatio: SCALE });
      if (id.startsWith('cd-')) this.cdImages.add(id);
    } else this.otherImages?.(id);
  };
  private headImage(): any {
    if (this.ride) return ['case', ['==', ['get', 'k'], 'h'], ['concat', ['get', 'icon2'], '-k'], ['get', 'icon']];
    return this.real ? ['case', ['==', ['get', 'k'], 'h'], ['get', 'icon2'], ['get', 'icon']] : ['get', 'icon'];
  }
  /**
   * The view changed: refresh once the camera has settled. A user gesture or a MapLibre ease ends with one `moveend`, but the app's own
   * camera animation (scene frames) calls `jumpTo` every frame and each call fires `moveend`: those wait for `onSettle`.
   */
  private onMoveEnd = () => {
    if (this.camera?.moving) return;
    this.onSettle();
  };
  private onSettle = () => {
    // riding moves the camera every frame, but its heads follow the bus's progress, not the view (setRideProgress); a ride without a
    // route shape has no progress, so its heads are the ones in view, as off a ride
    if (!this.dir || !this.enabled || (this.ride && this.rideRoute)) return;
    this.refresh();
  };
  /** TSDM bundle (per-approach model). Its controllers replace the two-axis model's lights; the rest keep the older model. */
  setDirBundle(b: DirBundle | null) {
    this.dir = b;
    this.dirCs = (b?.controllers ?? []).filter(dirCovers);
    this.dirById = new Map(this.dirCs.map(c => [c.id, c]));
    this.covered = new Set(this.dirCs.map(c => c.id));
    this.uses = this.routeLines && b ? usesById(routeUses(b, this.routeLines)) : null;
    this.ridePasses();
    (this.map.getSource('sig-static') as maplibregl.GeoJSONSource | undefined)?.setData(
      this.debug && this.bundle ? toFC(staticFeatures(this.bundle, this.covered)) : EMPTY,
    );
    this.sig = '';
    this.refresh();
  }
  /** The route whose shape is being loaded for setRoute (null: none). */
  routeWant: string | null = null;
  wantRoute(key: string | null) {
    if (key === this.routeWant) return;
    this.routeWant = key;
    this.setRoute(null, key);
  }
  /** The selected route's lines ([lon, lat], travel order) or null: heads it uses are emphasised (with the movement ringed) and the rest dim. */
  setRoute(lines: [number, number][][] | null, key: string | null = null) {
    if (key !== this.routeWant) return; // a later route (or none) was asked for meanwhile
    this.routeLines = lines && lines.length ? lines : null;
    this.uses = this.routeLines && this.dir ? usesById(routeUses(this.dir, this.routeLines)) : null;
    this.sig = '';
    this.refresh();
  }
  /** Chevrons or realistic heads, by what fits at this zoom and pitch (hysteresis in realisticMode). Only a flip touches the layers. */
  private onCamera = () => {
    if (!this.ready || !styleWritable(this.map)) return; // restoreMapState calls this again once MapLibre has rebuilt its style
    const z = this.map.getZoom(),
      p = this.map.getPitch(),
      real = realisticMode(z, p, this.real);
    if (real !== this.real) {
      this.real = real;
      this.map.setLayoutProperty('sig-live', 'icon-image', this.headImage());
    }
    // zooming in past LIVE_MINZOOM during a gesture: write the source now (the last refresh skipped it), so the pins fade in with the zoom
    // as they did when the source was always written; during the app's own animation the settle refreshes
    if (!this.liveDrawn && z >= LIVE_MINZOOM && !this.camera?.moving) this.refresh();
  };
  /** Whether `sig-live` holds any feature now. */
  private liveFull = false;
  /** Whether the last refresh was at a zoom where `sig-live` draws (and so wrote its source). */
  private liveDrawn = false;
  /** Cross-check the device clock against the bus feed's own timestamp (see clockBoundS): every reading replaces the bound, so it also recovers when the device clock is corrected. */
  observeSourceClock(sourceMs: number, deviceMs = this.now()) {
    const u = clockBoundS(sourceMs, deviceMs);
    if (u === this.clockUncertaintyS) return;
    this.clockUncertaintyS = u;
    this.sig = '';
    this.refresh();
  }
  private onVis = () => {
    if (!document.hidden) this.refresh();
    else clearTimeout(this.timer);
  };
  setBundle(b: SignalStateBundle | null) {
    this.bundle = b;
    this.nonStandard = new Set(b?.nonStandardDays ?? []);
    this.sig = '';
    this.byId = new Map((b?.intersections ?? []).map(i => [i.id, i]));
    (this.map.getSource('sig-static') as maplibregl.GeoJSONSource | undefined)?.setData(
      this.debug && b ? toFC(staticFeatures(b, this.covered)) : EMPTY,
    );
    this.onCamera();
    this.refresh();
  }
  get isRequested() {
    return this.requested;
  }
  private requested = false;
  setRouteContext(on: boolean) {
    this.routeContext = on;
    this.setEnabled(this.requested);
  }
  setEnabled(requested: boolean) {
    this.requested = requested;
    const on = requested && (this.routeContext || this.debug);
    if (on === this.enabled) return;
    this.enabled = on;
    if (this.ready && styleWritable(this.map))
      for (const id of ['sig-foot-s', 'sig-foot-l', 'sig-sel', 'sig-pin-s', 'sig-live', 'sig-cd'])
        this.map.setLayoutProperty(
          id,
          'visibility',
          on && (id === 'sig-live' || ((id === 'sig-cd') === this.ride && !(id === 'sig-cd' && this.cdCanvas))) ? 'visible' : 'none',
        );
    if (on) {
      this.onCamera();
      this.refresh();
    } else {
      this.wantRoute(null);
      clearTimeout(this.timer);
      this.select(null);
    }
  }
  /** Recompute the heads for the current clock; push to the map only if a drawn icon changed; arm the next wake-up. */
  refresh() {
    clearTimeout(this.timer);
    const src = this.map.getSource('sig-live') as maplibregl.GeoJSONSource | undefined;
    if (!this.enabled || !src) return;
    const t = this.now();
    if (!this.dir) {
      // the bundle went away: take down what it drew (`sig` may already be reset by setDirBundle, so `liveFull` says)
      if (this.liveFull) src.setData(EMPTY);
      this.liveFull = false;
      this.sig = '';
      this.updateCountdowns([], t);
      return;
    }
    // Below LIVE_MINZOOM the live layers draw nothing: leave the source (and `sig`, which still describes it) alone. A ride still needs
    // its heads for the countdown badges (sig-cd has no minzoom).
    const drawn = (this.liveDrawn = this.map.getZoom() >= LIVE_MINZOOM),
      d = drawn || this.ride ? this.dirLive(t) : NO_DIR;
    if (drawn && d.sig !== this.sig) {
      this.sig = d.sig;
      this.liveFull = d.features.length > 0;
      src.setData({ type: 'FeatureCollection', features: d.features.map((f, i) => ({ ...dirToFeature(f), id: i })) });
    }
    const tick = this.updateCountdowns(d.features, t);
    this.onRefresh?.(); // an open card re-evaluates at every boundary, so it never outlives the colour it shows
    const delay = tick ?? (d.heads || this.lastPick?.id.startsWith('d:') ? 1000 : RECONCILE_MS);
    this.timer = setTimeout(() => this.refresh(), delay);
  }
  /**
   * Ride countdown badges for the placed heads. Returns the delay (ms) to the next whole-second step of the nearest count, so the numbers
   * tick on the second instead of drifting with a flat 1 s timer (null: no countdown shows).
   */
  private updateCountdowns(fs: DirFeature[], t: number): number | null {
    const cds = this.ride ? fs.filter((f): f is DirFeature & { cd: RideCountdown } => !!f.cd) : [],
      keys = cds.map(f => countdownKey(f.cd.go, f.cd.s)),
      sig = cds.map((f, i) => `${keys[i]}@${f.lon},${f.lat}`).join('|');
    this.cdMost = Math.max(this.cdMost, cds.length);
    if (sig !== this.cdSig && this.cdCanvas) {
      // the low-power ride: the badges go to the bus canvas, so a tick redraws a 2D canvas instead of re-tiling a map source
      this.cdSig = sig;
      this.canvasBadges = cds.map((f, i) => ({ lon: f.lon, lat: f.lat, key: keys[i]!, tall: !!f.tall }));
      this.onBadges?.();
    } else if (sig !== this.cdSig) {
      this.cdSig = sig;
      (this.map.getSource('sig-cd') as maplibregl.GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: cds.map((f, i) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
          // the head's own id and travel too, so a tap on the badge opens the head's card
          properties: { cd: keys[i], tall: f.tall ?? 0, id: f.id, k: 'h', tr: f.tr ?? 0, ax: 0 },
          id: i,
        })),
      });
      this.pruneCountdowns(new Set(keys));
    }
    let next: number | null = null;
    for (const f of cds) {
      const ms = (((f.cd.atMs - t) % 1000) + 1000) % 1000 || 1000;
      next = next === null ? ms : Math.min(next, ms);
    }
    return next === null ? null : next + CD_TICK_SLACK_MS;
  }
  /** Draw Smart Follow countdown badges on the bus canvas rather than as the `sig-cd` map layer. */
  private cdCanvas = false;
  /** The badges for the canvas while `cdCanvas`: where, which image, and its height. */
  canvasBadges: CanvasBadge[] = [];
  /** Called when `canvasBadges` changed. */
  onBadges: (() => void) | null = null;
  private badgeImages = new Map<string, HTMLCanvasElement | null>();
  setCountdownsOnCanvas(on: boolean) {
    if (on === this.cdCanvas) return;
    this.cdCanvas = on;
    this.cdSig = ''; // the next update writes the badges to their new place
    this.canvasBadges = [];
    this.badgeImages.clear();
    if (this.ready && styleWritable(this.map)) {
      (this.map.getSource('sig-cd') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
      this.map.setLayoutProperty('sig-cd', 'visibility', this.ride && this.enabled && !on ? 'visible' : 'none');
    }
    this.onBadges?.();
    if (this.ready && this.enabled) this.refresh();
  }
  /** A badge's image as a canvas (CSS size: its pixels / SCALE), and the offset the map layer would draw it at. */
  badgeImage(key: string): HTMLCanvasElement | null {
    let c = this.badgeImages.get(key);
    if (c === undefined) {
      const img = drawHeadImage(key);
      c = null;
      if (img && typeof document !== 'undefined') {
        c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        c.getContext('2d')?.putImageData(img, 0, 0);
      }
      if (this.badgeImages.size > 200) this.badgeImages.clear();
      this.badgeImages.set(key, c);
    }
    return c;
  }
  private cdKeep = new Set<string>();
  /** Drop badge images no longer shown (kept for one more update: the previous data may still be drawing them). */
  private pruneCountdowns(keep: Set<string>) {
    if (this.cdImages.size > CD_IMAGES_MAX)
      for (const id of this.cdImages)
        if (!keep.has(id) && !this.cdKeep.has(id)) {
          if (this.map.hasImage(id)) this.map.removeImage(id);
          this.cdImages.delete(id);
        }
    this.cdKeep = keep;
  }
  /** The heads the signals channel draws now (its gate: a ride's heads ahead, else up to 60 controllers in view from zoom 15.5), and in
   *  debug builds the junction pin of each controller the gate lets through. */
  private dirLive(t: number): DirLive {
    if (!this.dir || !this.dirCs.length) return { features: [], sig: '', heads: false };
    const zoom = () => this.map.getZoom(),
      bounds = () => {
        const bb = this.map.getBounds();
        return { west: bb.getWest(), south: bb.getSouth(), east: bb.getEast(), north: bb.getNorth() };
      };
    const heads = signalFeatures({
      dir: this.dir,
      ride: this.ride,
      rideRoute: this.rideRoute,
      rideAhead: this.rideAhead,
      dirById: this.dirById,
      dirCs: this.dirCs,
      uses: this.uses,
      zoom,
      bounds,
      nowMs: t,
      clockUncertaintyS: this.clockUncertaintyS,
    });
    if (this.ride) {
      // riding draws only the heads the route's own movements use (the ride filter, and native's nativeSignalHeads): count only those
      const ride = heads.filter(f => f.ru === 1);
      return {
        features: ride,
        sig: '|ride' + ride.map(f => `${f.id}${f.tr}${f.icon2}${f.ru ?? ''}@${f.s ?? ''}`).join(','),
        heads: ride.length > 0,
      };
    }
    const pins = this.debug ? dirJunctionFeatures(signalGate(this.dirCs, zoom, bounds)) : [],
      features = [...pins, ...heads];
    return {
      features,
      sig: '|' + features.map(f => `${f.id}${f.k}${f.tr ?? ''}${f.icon}${f.icon2 ?? ''}${f.ru ?? ''}`).join(','),
      heads: heads.length > 0,
    };
  }
  /** The light under a tap (a pin's body, or its foot), or null. Pure lookup; `tap` opens it. */
  pick(point: maplibregl.Point): PickedLight | null {
    if (!this.debug || !this.enabled || !this.ready || !styleWritable(this.map)) return null;
    const staticOn =
        (this.map.tapProjection?.zoom ?? this.map.getZoom()) >= 17.5 && Number(this.map.getGlobalState?.()?.[STATE_KEY] ?? 0) < 0.5,
      layers = ['sig-live', ...(staticOn ? ['sig-pin-s'] : []), ...(this.ride ? ['sig-cd'] : [])].filter(id => this.map.getLayer(id)),
      box: [[number, number], [number, number]] = [
        [point.x - 8, point.y - 8],
        [point.x + 8, point.y + 8],
      ];
    const hits = this.map.queryRenderedFeatures(box, { layers }).filter(f => f.geometry.type === 'Point');
    const [bx, by] = this.ride ? [RIDE_HEAD_W / 2, RIDE_HEAD_H * 0.65] : [0, 12],
      near = (f: maplibregl.MapGeoJSONFeature) => {
        const p = projectTapPosition(this.map, (f.geometry as GeoJSON.Point).coordinates as [number, number]);
        return Math.hypot(p.x + bx - point.x, p.y - by - point.y);
      }; // the pin body is ~12 px above its foot (a ride head's is up and to the right of its post)
    const f = hits.sort((a, b) => near(a) - near(b))[0];
    if (!f) return null;
    const c = (f.geometry as GeoJSON.Point).coordinates as [number, number],
      pr = f.properties!;
    return this.describe(
      String(pr.id),
      pr.k as 'a' | 'j' | 'p' | 'h',
      (Number(pr.ax) === 1 ? 1 : 0) as 0 | 1,
      pr.k === 'h' ? Number(pr.tr) : Number(pr.hd) || 0,
      c[0],
      c[1],
    );
  }
  /** Details of one light at the current clock (the same evaluation as the map). */
  private describe(id: string, kind: 'a' | 'j' | 'p' | 'h', ax: 0 | 1, hd: number, lon: number, lat: number): PickedLight | null {
    const t = this.now();
    if (id.startsWith('d:')) {
      const c = this.dirById.get(id.slice(2));
      if (!c || !this.dir) return null;
      this.lastPick = { id, kind, ax, hd, lon, lat };
      const views = controllerView(this.dir, c, t, this.clockUncertaintyS),
        focus = kind === 'h' ? (views.find(v => angDiff(v.travel, hd) < 1)?.travel ?? null) : null;
      return {
        id,
        kind,
        ax,
        heading: focus != null ? views.find(v => v.travel === focus)!.bearing : 0,
        lon,
        lat,
        details: [],
        name: c.n.replace(/\s+/g, ' ').trim(),
        devices: [c.id],
        dir: {
          id: c.id,
          name: c.n.replace(/\s+/g, ' ').trim(),
          focus,
          views,
          junction: junctionView(this.dir, c, t, this.clockUncertaintyS),
          atMs: t,
          route: (this.uses?.get(c.id) ?? []).find(u => u.travel === focus) ?? this.uses?.get(c.id)?.[0] ?? null,
        },
      };
    }
    const bundle = this.bundle;
    if (!bundle) return null;
    const closed = beyondCalendar(bundle, t),
      clockU = closed ? Infinity : this.clockUncertaintyS;
    const it0 = this.byId.get(id),
      site = id.startsWith('site:'),
      row = site ? bundle.sites?.[Number(id.slice(5))] : undefined;
    const it: SignalIntersection | undefined =
      it0 ??
      (row
        ? {
            id,
            lat: row[1],
            lon: row[2],
            axisDeg: 0,
            quality: 'unsupported',
            plans: [],
            controller: { deviceId: Array.isArray(row[0]) ? row[0][0]! : row[0], match: 'site' },
          }
        : undefined);
    if (!it) return null;
    const details =
      kind === 'a' || kind === 'h'
        ? [lightDetail(it, ax, t, clockU, this.nonStandard)]
        : [lightDetail(it, 0, t, clockU, this.nonStandard), lightDetail(it, 1, t, clockU, this.nonStandard)];
    this.lastPick = { id, kind, ax, hd, lon, lat };
    return {
      id,
      kind,
      ax,
      heading: hd,
      lon,
      lat,
      details,
      name: siteName(bundle, id),
      devices: site ? (Array.isArray(row![0]) ? row![0] : [row![0] as string]) : it0?.controller ? [it0.controller.deviceId] : undefined,
    };
  }
  private onRefresh: (() => void) | null = null;
  setOnRefresh(f: (() => void) | null) {
    this.onRefresh = f;
  }
  /** Screen rects of the lights currently drawn, so stop labels keep clear of them. */
  obstacleRects(): { x0: number; y0: number; x1: number; y1: number }[] {
    const m = this.map,
      z = m.getZoom();
    if (!this.enabled || !this.ready || z < LIVE_MINZOOM) return []; // no light layer draws below that (sig-pin-s starts at 17)
    const sz = z >= 19 ? 1 : z >= 18 ? 0.9 : 0.8,
      out: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const f of m.queryRenderedFeatures({ layers: ['sig-live', ...(z >= 17.5 ? ['sig-pin-s'] : [])] })) {
      if (f.geometry.type !== 'Point') continue;
      const q = m.project(f.geometry.coordinates as [number, number]);
      if (this.ride && f.layer.id === 'sig-live')
        out.push({ x0: q.x, x1: q.x + RIDE_HEAD_W, y0: q.y - RIDE_HEAD_H - CD_H, y1: q.y }); // with its countdown badge
      else out.push({ x0: q.x - 9 * sz, x1: q.x + 9 * sz, y0: q.y - 40 * sz, y1: q.y });
    }
    return out;
  }
  private lastPick: { id: string; kind: 'a' | 'j' | 'p' | 'h'; ax: 0 | 1; hd: number; lon: number; lat: number } | null = null;
  /** Re-evaluate the light a card is showing (its countdown ran out, or the clock bound changed). */
  repick(): PickedLight | null {
    const p = this.lastPick;
    return p ? this.describe(p.id, p.kind, p.ax, p.hd, p.lon, p.lat) : null;
  }
  /** A tap on a light opens its card through `onPick`. Returns true when the tap was a light's. */
  tap(point: maplibregl.Point): boolean {
    const p = this.pick(point);
    if (!p) return false;
    this.open(p);
    return true;
  }
  /** Open a picked light: its ring and its card (`onPick`), refreshed a second later when it has a direction. */
  open(p: PickedLight) {
    this.select(p);
    this.onPick?.(p);
    if (p.dir) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.refresh(), 1000);
    }
  }
  /** Ring the selected light's foot (null clears it). */
  select(p: Pick<PickedLight, 'lon' | 'lat'> | null) {
    if (!p) this.lastPick = null;
    (this.map.getSource('sig-sel') as maplibregl.GeoJSONSource | undefined)?.setData(
      p
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: {} }],
          }
        : EMPTY,
    );
  }
  destroy() {
    clearTimeout(this.timer);
    this.map.off('moveend', this.onMoveEnd);
    this.offSettle?.();
    this.map.setMissingStyleImageResolver(this.otherImages);
    document.removeEventListener('visibilitychange', this.onVis);
    this.map.off('zoom', this.onCamera);
    this.map.off('pitch', this.onCamera);
  }
}
/** Head and junction-pin sizes by zoom, for the live layer. */
const size = (head: number[], junc: number[]) =>
  [
    'interpolate',
    ['linear'],
    ['zoom'],
    LIVE_MINZOOM,
    ['match', ['get', 'k'], 'h', head[0]!, junc[0]!],
    17,
    ['match', ['get', 'k'], 'h', head[1]!, junc[1]!],
    18,
    ['match', ['get', 'k'], 'h', head[2]!, junc[2]!],
    19,
    ['match', ['get', 'k'], 'h', head[3]!, junc[3]!],
    20,
    ['match', ['get', 'k'], 'h', head[4]!, junc[4]!],
  ] as any;
/** A ride countdown badge for the bus canvas (`SignalLayer.setCountdownsOnCanvas`). */
export interface CanvasBadge {
  lon: number;
  lat: number;
  key: string;
  tall: boolean;
}
/** Ride countdown badge offsets from the post (px at icon-size 1): over the middle of the head, overlapping its top by 2 px. */
export const CD_OFFSET = [20, -32],
  CD_OFFSET_TALL = [20, -44];
/** Badge images kept before unused ones are dropped, and how late after a whole second the count is redrawn (ms). */
const CD_IMAGES_MAX = 40,
  /** How far a badge rises above its head, px. */
  CD_H = 18,
  CD_TICK_SLACK_MS = 15;
/** Where the kerb post stands in a ride head's image (signal-heads-draw `frame`, kerb): the anchor is shifted onto it. */
const RIDE_STEM_X = 2.5,
  /** A ride head's largest drawn size on screen (three-lamp head at icon-size 1.5), px. */
  RIDE_HEAD_W = 48,
  RIDE_HEAD_H = 46;
const NO_DIR: DirLive = { features: [], sig: '', heads: false };
const SIG_LIVE_SIZE = size([0.8, 0.8, 0.9, 1, 1.1], [0.62, 0.72, 0.8, 0.85, 0.9]);
const toFC = (fs: PinFeature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: fs.map(f => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
    properties: { id: f.id, k: f.k, icon: f.icon, ax: f.ax, hd: Math.round(f.hd) },
  })),
});

/** Realistic heads replace the chevrons when an arm is about this long on screen, kept until the shorter exit length so the look does
 *  not flap. */
const REAL_ENTER_PX = 90,
  REAL_EXIT_PX = 78;
export function realisticMode(zoom: number, pitchDeg: number, prev: boolean): boolean {
  const armPx = metresToPx(ARM_M, zoom) * Math.cos((pitchDeg * Math.PI) / 180);
  return prev ? armPx >= REAL_EXIT_PX : armPx >= REAL_ENTER_PX;
}
const dirToFeature = (f: DirFeature): GeoJSON.Feature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
  properties: {
    id: f.id,
    k: f.k,
    icon: f.icon,
    icon2: f.icon2 ?? f.icon,
    ru: f.ru ?? -1,
    tr: f.tr ?? 0,
    ax: 0,
    hd: Math.round(f.hd),
  },
});
