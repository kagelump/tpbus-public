import type { Map as MapLibreMap } from 'maplibre-gl';
import type * as maplibregl from 'maplibre-gl';
import type { SignalHead, SignalLight } from '../../renderer-api';
import { metresToPx, ARM_M } from '../../core/signals/display';
import type { LightDetail } from '../../core/signals/detail';
import { styleWritable } from './map-rebuild';
import { COUNTDOWN_MAX_S, countdownSeconds, type ApproachView, type JunctionView, type RouteUse } from '../../core/signals/heads';
import { countdownKey, drawHeadImage } from './signal-heads-draw';
import type { AppCamera } from '../../presentation/app-camera';
import { TOKENS } from '../../presentation/tokens';

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
/** Route context weights the selected movement independently of whether a signal is verified. */
const LIVE_OPACITY = ['case', ['==', ['get', 'ru'], 1], 1, ['==', ['get', 'ru'], 0], 0.4, ['global-state', 'ctxOn'], 0.6, 1];
/** Tile zoom of the live sources (see the constructor). */
const LIVE_MAXZOOM = 15;
/** Below this zoom `sig-live` and `sig-foot-l` draw nothing (their minzoom: the signal gate's, TOKENS.signal), so nothing is written to
 *  their source. */
const LIVE_MINZOOM = TOKENS.signal.minZoom;
/** Pixel ratio of the head and badge images (exported for the bus canvas's countdown badges). */
export const HEAD_IMAGE_SCALE = 3;
const SCALE = HEAD_IMAGE_SCALE;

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
/** A tapped light as the signal card reads it (ui/map-card.ts; the signal coordinator's `NativeSignalPick` is one). */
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

/** A head's light as a key's light code (signal-heads-draw.ts): g y r, f F flashing amber and red, u unknown. */
function lightCode(l: SignalLight | undefined): string {
  if (!l) return 'u';
  switch (l.state) {
    case 'green':
      return 'g';
    case 'amber':
      return l.flashing ? 'f' : 'y';
    case 'red':
      return l.flashing ? 'F' : 'r';
    default:
      return 'u';
  }
}
const MOVES = ['L', 'S', 'R'] as const;
/**
 * The image keys of a head (signal-heads-draw.ts): its chevron head (one arrow per movement, `dc-`) and its Taipei-style head (balls and
 * arrow lamps, `dh-`), from its look (`SignalHead.look`, the `signalDetail` capability); a head without one is drawn from its balls and
 * lamps. The evidence tier in the keys is not drawn: every key carries `v`.
 */
export function headImageKeys(h: SignalHead): { chevron: string; real: string } {
  const em = h.emphasisMove ? `-m${h.emphasisMove}` : '',
    ball = h.look?.ball ?? h.phases[0],
    codes = MOVES.map(m => {
      if (h.look) {
        const l = h.look.movements.find(x => x.move === m);
        return l ? lightCode(l) : '-';
      }
      const lamp = h.arrowLamps?.find(x => x.move === m);
      return lamp ? (lamp.windows[0]?.on ? 'g' : 'r') : m === 'S' ? lightCode(ball) : '-';
    }).join(''),
    lamps = MOVES.map(m => {
      const lamp = h.arrowLamps?.find(x => x.move === m);
      return lamp ? (lamp.windows[0]?.on ? 'A' : 'o') : '-';
    }).join('');
  return { chevron: `dc-v-${codes}${em}`, real: `dh-v-${lamps}-${lightCode(ball)}${em}` };
}

/** A head's countdown at `now`: its colour (the route's movement now) and whole seconds to its change, or null when it shows none. */
export function headCountdown(h: SignalHead, now: number): { go: boolean; s: number; atMs: number } | null {
  const p = h.phases[0];
  if (!h.showCountdown || !p) return null;
  const s = countdownSeconds(p.validUntilEpochMs, now);
  return s > COUNTDOWN_MAX_S ? null : { go: p.state === 'green', s, atMs: p.validUntilEpochMs };
}

/**
 * The scene's signal heads (contract §7, `SceneSnapshot.signals`), drawn with the web map's look (`signalDetail`). Three small GeoJSON
 * sources, four layers, no DOM:
 *  - `sig-live`: the heads, chevrons or realistic heads by zoom and pitch (`realisticMode`), dimmed when a selected route does not use
 *    them; a head on a kerb post (the follow view's) stands on it at its left edge. Written only when the heads change, and only from
 *    the gate's zoom, where its layers draw;
 *  - `sig-cd`: the countdown badges, ticked here every second on the device clock (`now`), or drawn on the bus canvas instead
 *    (`setCountdownsOnCanvas`, Smart Follow); `sig-sel`: the ring of the head whose card is open; `sig-foot-l`: each head's foot.
 * The heads come from the host's signal coordinator, which sends them again whenever their look changes.
 */
export class SignalLayer {
  private ready = false;
  private heads: readonly SignalHead[] = [];
  private real = false;
  /** The heads are newer than `sig-live` (they came below its minzoom, where it is not written). */
  private liveStale = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private cdSig = '';
  /** Countdown badge images added so far (one per number and colour); unused ones are dropped as a ride goes on. */
  private cdImages = new Set<string>();
  private cdKeep = new Set<string>();
  /** The head whose card is open (its ring), or null. */
  private selected: string | null = null;
  /** The device clock the heads' windows are on (platform.ts: the real clock even when perf scenarios pin `Date.now`). */
  now: () => number = () => Date.now();
  /**
   * `otherImages`: the map's resolver for images that are not signal heads (MapLibre keeps one resolver per map). `camera`: the adapter's
   * camera animation, during which a zoom past the gate waits for the settle to write the heads.
   */
  constructor(
    private map: MapLibreMap,
    private otherImages: ((id: string) => void) | null = null,
    private camera: AppCamera | null = null,
  ) {
    const m = map;
    // The heads and badges change every second or so, and every change re-tiles the whole source: tiled to z15 rather than z18, a pitched
    // ride view spans a few tiles instead of a dozen or more (z15 still places a point to ~0.15 m).
    for (const id of ['sig-live', 'sig-sel', 'sig-cd'])
      m.addSource(id, { type: 'geojson', data: EMPTY, ...(id === 'sig-sel' ? {} : { maxzoom: LIVE_MAXZOOM }) });
    m.setGlobalStateProperty('ctxOn', false);
    m.setMissingStyleImageResolver(this.resolveHeadImage);
    const vis = { visibility: 'none' } as const;
    const pin = {
      'icon-anchor': 'bottom',
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'symbol-z-order': 'viewport-y',
    } as const;
    m.addLayer({
      id: 'sig-foot-l',
      type: 'circle',
      source: 'sig-live',
      minzoom: LIVE_MINZOOM,
      layout: vis,
      filter: ['!=', ['get', 'kerb'], 1], // a head on a kerb post has its post instead
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 2, 19, 3.5],
        'circle-color': '#2B3138',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1,
        'circle-pitch-alignment': 'map',
        'circle-pitch-scale': 'map',
      } as any,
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
      id: 'sig-live',
      type: 'symbol',
      source: 'sig-live',
      minzoom: LIVE_MINZOOM,
      layout: {
        ...pin,
        ...vis,
        'icon-image': this.headImage(),
        'icon-size': SIG_LIVE_SIZE,
        // a kerb head stands on a post at its left edge, the post on the kerb point, so the head never covers the highlighted road
        'icon-anchor': ['case', KERB, 'bottom-left', 'bottom'],
        'icon-offset': ['case', KERB, ['literal', [-RIDE_STEM_X, 0]], ['literal', [0, 0]]],
      } as any,
      paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], LIVE_MINZOOM, 0, LIVE_MINZOOM + 0.3, LIVE_OPACITY] } as any,
    });
    // countdowns: a badge on top of each head, on its own source so the heads are not rewritten every second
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
    this.real = realisticMode(m.getZoom(), m.getPitch(), false);
    m.setLayoutProperty('sig-live', 'icon-image', this.headImage());
    document.addEventListener('visibilitychange', this.onVis);
    m.on('zoom', this.onCamera);
    m.on('pitch', this.onCamera);
    m.on('moveend', this.onCamera);
    this.offSettle = camera?.onSettle(this.onCamera) ?? null;
  }
  private offSettle: (() => void) | null = null;

  /** The scene's heads (sent again whenever their look changes): drawn, and their countdowns ticked from now on. */
  setHeads(heads: readonly SignalHead[]) {
    this.heads = heads;
    if (!this.ready) return;
    this.drawRing(); // the open card's head, while it is drawn (it rings again if it comes back while the card is open)
    this.writeLive();
    this.updateCountdowns();
  }

  /** `sig-live` from the heads, now when the map is at the gate's zoom (else at the first camera change that reaches it). */
  private writeLive() {
    if (!styleWritable(this.map)) return; // restoreMapState writes it once MapLibre has rebuilt its style
    if (this.map.getZoom() < LIVE_MINZOOM) {
      // its layers draw nothing here: no write (each re-tiles the source); an empty set only hides them at once
      this.liveStale = true;
      if (!this.heads.length) for (const id of ['sig-live', 'sig-foot-l'] as const) this.map.setLayoutProperty(id, 'visibility', 'none');
      return;
    }
    this.liveStale = false;
    (this.map.getSource('sig-live') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: this.heads.map((h, i) => headFeature(h, i)),
    });
    const on = this.heads.length > 0;
    for (const id of ['sig-live', 'sig-foot-l'] as const) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }

  /**
   * The countdown badges for the heads now. Returns nothing; arms the next tick at the next whole-second step of the nearest count, so the
   * numbers tick on the second instead of drifting with a flat 1 s timer.
   */
  private updateCountdowns() {
    clearTimeout(this.timer);
    const t = this.now(),
      cds = this.heads.flatMap(h => {
        const cd = headCountdown(h, t);
        return cd ? [{ h, cd, key: countdownKey(cd.go, cd.s), tall: (h.arrowLamps?.length ?? 0) > 0 }] : [];
      }),
      sig = cds.map(c => `${c.key}@${c.h.coordinate[0]},${c.h.coordinate[1]}`).join('|');
    if (sig !== this.cdSig && this.cdCanvas) {
      // Smart Follow: the badges go to the bus canvas, so a tick redraws a 2D canvas instead of re-tiling a map source
      this.cdSig = sig;
      this.canvasBadges = cds.map(c => ({ lon: c.h.coordinate[0], lat: c.h.coordinate[1], key: c.key, tall: c.tall }));
      this.onBadges?.();
    } else if (sig !== this.cdSig && styleWritable(this.map)) {
      this.cdSig = sig;
      (this.map.getSource('sig-cd') as maplibregl.GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: cds.map((c, i) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.h.coordinate[0], c.h.coordinate[1]] },
          // the head's own id too, so a tap on the badge is a tap on its head
          properties: { cd: c.key, tall: c.tall ? 1 : 0, id: c.h.id, kerb: c.h.placement === 'kerbPost' ? 1 : 0 },
          id: i,
        })),
      });
      this.map.setLayoutProperty('sig-cd', 'visibility', cds.length ? 'visible' : 'none');
      this.pruneCountdowns(new Set(cds.map(c => c.key)));
    }
    if (!cds.length || (typeof document !== 'undefined' && document.hidden)) return;
    let next = Infinity;
    for (const c of cds) next = Math.min(next, (((c.cd.atMs - t) % 1000) + 1000) % 1000 || 1000);
    this.timer = setTimeout(() => this.updateCountdowns(), next + CD_TICK_SLACK_MS);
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
      this.map.setLayoutProperty('sig-cd', 'visibility', 'none');
    }
    this.onBadges?.();
    if (this.ready) this.updateCountdowns();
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

  /**
   * MapLibre rebuilt its style (backends/gl-js/map-rebuild.ts): the layers and their data are as they were when it was lost. Writes the
   * look for the current zoom, the heads, their badges and the ring afresh.
   */
  restoreMapState() {
    if (!this.ready) return;
    this.map.setLayoutProperty('sig-live', 'icon-image', this.headImage());
    this.writeLive();
    this.cdSig = '';
    this.updateCountdowns();
    this.drawRing();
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
    return ['case', KERB, ['concat', ['get', 'icon2'], '-k'], ['get', this.real ? 'icon2' : 'icon']];
  }
  /**
   * Chevrons or realistic heads, by what fits at this zoom and pitch (hysteresis in realisticMode): only a flip touches the layer. Heads
   * that came below the gate's zoom (a ride's: off a ride the gate sends none there) are written once the map reaches it, at the settle
   * during the app's own camera animation. Off a ride, zooming in past the gate shows the heads when the camera settles (the coordinator
   * picks them then), not during the gesture.
   */
  private onCamera = () => {
    if (!this.ready || !styleWritable(this.map)) return; // restoreMapState writes the layers once MapLibre has rebuilt its style
    const z = this.map.getZoom(),
      real = realisticMode(z, this.map.getPitch(), this.real);
    if (real !== this.real) {
      this.real = real;
      this.map.setLayoutProperty('sig-live', 'icon-image', this.headImage());
    }
    if (this.liveStale && z >= LIVE_MINZOOM && !this.camera?.moving) this.writeLive();
  };
  private onVis = () => {
    if (!document.hidden) this.updateCountdowns();
    else clearTimeout(this.timer);
  };

  /** The head under a tap (its body, its foot or its badge): its id and where it stands, or null. A pure lookup. */
  pick(point: { x: number; y: number }): { id: string; lon: number; lat: number } | null {
    if (!this.ready || !this.heads.length || !styleWritable(this.map)) return null;
    const layers = ['sig-live', 'sig-cd'].filter(id => this.map.getLayer(id)),
      box: [[number, number], [number, number]] = [
        [point.x - 8, point.y - 8],
        [point.x + 8, point.y + 8],
      ];
    const hits = this.map.queryRenderedFeatures(box, { layers }).filter(f => f.geometry.type === 'Point');
    const near = (f: maplibregl.MapGeoJSONFeature) => {
      const [bx, by] = f.properties?.kerb === 1 ? [RIDE_HEAD_W / 2, RIDE_HEAD_H * 0.65] : [0, 12], // the body over its foot (a kerb head's is up and to the right of its post)
        p = this.map.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
      return Math.hypot(p.x + bx - point.x, p.y - by - point.y);
    };
    const f = hits.sort((a, b) => near(a) - near(b))[0],
      head = f && this.heads.find(h => h.id === String(f.properties?.id));
    return head ? { id: head.id, lon: head.coordinate[0], lat: head.coordinate[1] } : null;
  }
  /** Ring the head whose card is open (null clears it); a kerb head has no ring. */
  select(headId: string | null) {
    this.selected = headId;
    this.drawRing();
  }
  private drawRing() {
    if (!this.ready || !styleWritable(this.map)) return;
    const id = this.selected,
      h = id ? this.heads.find(x => x.id === id && x.placement !== 'kerbPost') : undefined;
    (this.map.getSource('sig-sel') as maplibregl.GeoJSONSource | undefined)?.setData(
      h
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [h.coordinate[0], h.coordinate[1]] }, properties: {} }],
          }
        : EMPTY,
    );
    this.map.setLayoutProperty('sig-sel', 'visibility', h ? 'visible' : 'none');
  }
  /** Screen rects of the heads drawn now, so stop labels keep clear of them. */
  obstacleRects(): { x0: number; y0: number; x1: number; y1: number }[] {
    const m = this.map,
      z = m.getZoom();
    if (!this.ready || !this.heads.length || z < LIVE_MINZOOM) return []; // no head draws below that
    const sz = z >= 19 ? 1 : z >= 18 ? 0.9 : 0.8,
      out: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const f of m.queryRenderedFeatures({ layers: ['sig-live'] })) {
      if (f.geometry.type !== 'Point') continue;
      const q = m.project(f.geometry.coordinates as [number, number]);
      if (f.properties?.kerb === 1)
        out.push({ x0: q.x, x1: q.x + RIDE_HEAD_W, y0: q.y - RIDE_HEAD_H - CD_H, y1: q.y }); // with its countdown badge
      else out.push({ x0: q.x - 9 * sz, x1: q.x + 9 * sz, y0: q.y - 40 * sz, y1: q.y });
    }
    return out;
  }
  destroy() {
    clearTimeout(this.timer);
    this.offSettle?.();
    this.map.setMissingStyleImageResolver(this.otherImages);
    document.removeEventListener('visibilitychange', this.onVis);
    this.map.off('zoom', this.onCamera);
    this.map.off('pitch', this.onCamera);
    this.map.off('moveend', this.onCamera);
  }
}
/** A head on a kerb post (the follow view's placement). */
const KERB = ['==', ['get', 'kerb'], 1];
/** A head's size by zoom on the live layer; a kerb head is drawn at 1.5 at every zoom. */
const size = (head: number[]) =>
  ['interpolate', ['linear'], ['zoom'], ...[LIVE_MINZOOM, 17, 18, 19, 20].flatMap((z, i) => [z, ['case', KERB, 1.5, head[i]!]])] as any;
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
const SIG_LIVE_SIZE = size([0.8, 0.8, 0.9, 1, 1.1]);

/** Realistic heads replace the chevrons when an arm is about this long on screen, kept until the shorter exit length so the look does
 *  not flap. */
const REAL_ENTER_PX = 90,
  REAL_EXIT_PX = 78;
export function realisticMode(zoom: number, pitchDeg: number, prev: boolean): boolean {
  const armPx = metresToPx(ARM_M, zoom) * Math.cos((pitchDeg * Math.PI) / 180);
  return prev ? armPx >= REAL_EXIT_PX : armPx >= REAL_ENTER_PX;
}
/** A head as a `sig-live` feature: its image keys, its route use (1 used, 0 not, -1 no route) and whether it stands on a kerb post. */
function headFeature(h: SignalHead, i: number): GeoJSON.Feature {
  const keys = headImageKeys(h),
    ru = h.look?.routeUse;
  return {
    type: 'Feature',
    id: i,
    geometry: { type: 'Point', coordinates: [h.coordinate[0], h.coordinate[1]] },
    properties: {
      id: h.id,
      k: 'h',
      icon: keys.chevron,
      icon2: keys.real,
      ru: ru === undefined ? -1 : ru ? 1 : 0,
      kerb: h.placement === 'kerbPost' ? 1 : 0,
      hd: Math.round(h.bearingDeg),
    },
  };
}
