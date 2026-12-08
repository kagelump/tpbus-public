import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppMarker, MarkerCtor } from './map-kit';
import type * as maplibregl from 'maplibre-gl';
import { palOf } from '../../core/theme';
import type { SidePill } from './context-draw';
import {
  placeLabels,
  buildOcc,
  distanceField,
  DEFAULTS,
  type Circle,
  type LabelIn,
  type Rect,
  type Scene,
  type Stroke,
  type Vec,
} from '../../core/labelplace';

interface Item {
  pill: SidePill;
  wrap: HTMLDivElement;
  el: HTMLButtonElement;
  marker: AppMarker;
  lead: HTMLDivElement;
}
import { tune, fadeStops } from '../../ui/tune';
import { debugField, onDebugField } from '../../ui/debugfield';
const M_PER_DEG = 111195,
  GPS_RADIUS = 14,
  GPS_JITTER = 5,
  CAMERA_SETTLE_MS = 180;
type Point = [number, number];
type Reason =
  | 'moveend'
  | 'resize'
  | 'gps'
  | 'lanes'
  | 'headings'
  | 'tuning'
  | 'compass'
  | 'debug'
  | 'set'
  | 'selection'
  | 'show'
  | 'measure'
  | 'manual';
interface CameraGeometry {
  center: Point;
  zoom: number;
  pitch: number;
  bearing: number;
  padding: maplibregl.PaddingOptions;
  width: number;
  height: number;
}
interface LayoutInput {
  key: string;
  cameraKey: string;
  labels: LabelIn[];
  avoid: Point | null;
}
/** Lane highlight geometry for placement: lon/lat from the stop outward, and how strongly it is drawn (1 = the selected side). */
export interface LaneForLabels {
  coords: Point[];
  dim: number;
  width?: number;
}
/** Prototype-style pills ("往 X": white pill, 2 px palette border; selected = filled) as DOM markers. One persistent marker per side
 *  (centre-anchored; offsets from measured size), a wrapper element owns MapLibre's transform/opacity, the button inside carries the look.
 *  Placement (core/labelplace.ts) scores a ring of spots around each pin against the lane highlights, the you-dot, the compass and the other
 *  pills, and runs only when the camera settles, never mid-scrub. */
export class LabelLayer {
  private items: Item[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private st = 0;
  private selected: string | null = null;
  private key = '';
  private ready = false;
  onTap: (locationId: string, e: MouseEvent) => void = () => {};
  private avoid: Point | null = null;
  private lanes: LaneForLabels[] = [];
  private heads = new Map<string, [Point, Point]>();
  private lanesKey = '[]';
  private headsKey = '[]';
  private prev = new Map<string, Vec>();
  private lastInput: LayoutInput | null = null;
  private observedCamera = '';
  private cameraSettleUntil = 0;
  private reasons = new Set<Reason>();
  private dbgCanvas: HTMLCanvasElement | null = null;
  private sizes = new ResizeObserver(() => this.schedule(60, 'measure'));

  constructor(
    private map: MapLibreMap,
    private Marker: MarkerCtor,
  ) {
    this.apply();
    map.on('moveend', () => {
      if (!this.items.length || this.st < 0.5) return;
      const cameraKey = JSON.stringify(this.cameraGeometry());
      const needsRetry = this.timer === undefined && this.reasons.size > 0;
      if (!needsRetry && (cameraKey === this.observedCamera || cameraKey === this.lastInput?.cameraKey)) return;
      this.observedCamera = cameraKey;
      this.cameraSettleUntil = performance.now() + CAMERA_SETTLE_MS;
      this.schedule(CAMERA_SETTLE_MS, 'moveend');
    });
    map.on('resize', () => this.schedule(CAMERA_SETTLE_MS, 'resize'));
    for (const id of ['compass', 'maphint']) {
      const obstacle = document.getElementById(id);
      if (obstacle) this.sizes.observe(obstacle);
    }
    onDebugField(() => {
      if (!debugField.on) this.paintField(null);
      else this.schedule(0, 'debug');
    });
  }

  private cameraGeometry(): CameraGeometry {
    const center = this.map.getCenter(),
      canvas = this.map.getCanvas();
    return {
      center: [center.lng, center.lat],
      zoom: this.map.getZoom(),
      pitch: this.map.getPitch(),
      bearing: this.map.getBearing(),
      padding: this.map.getPadding(),
      width: canvas.clientWidth,
      height: canvas.clientHeight,
    };
  }

  /** A ground point (the "you are here" dot) that pills must keep clear of. */
  setAvoid(p: Point | null) {
    if (this.avoid?.[0] === p?.[0] && this.avoid?.[1] === p?.[1]) return;
    this.avoid = p;
    const input = this.lastInput;
    if (p && input?.avoid && input.cameraKey === JSON.stringify(this.cameraGeometry())) {
      const q = this.map.project(p),
        before = this.map.project(input.avoid);
      if (
        Math.hypot(q.x - before.x, q.y - before.y) <= GPS_JITTER + 1e-5 &&
        input.labels.every(label => {
          const offset = this.prev.get(label.id);
          if (!offset) return false;
          const dx = Math.max(0, Math.abs(q.x - label.pin.x - offset.x) - label.w / 2);
          const dy = Math.max(0, Math.abs(q.y - label.pin.y - offset.y) - label.h / 2);
          return dx * dx + dy * dy >= GPS_RADIUS * GPS_RADIUS;
        })
      )
        return;
    }
    this.schedule(60, 'gps');
  }

  /** Drawn lane highlights that pills should keep clear. */
  setLanes(lanes: LaneForLabels[]) {
    const key = JSON.stringify(lanes);
    if (key === this.lanesKey) return;
    this.lanes = lanes;
    this.lanesKey = key;
    this.schedule(60, 'lanes');
  }

  /** Travel direction per stop (two lon/lat points along it), used to prefer the kerb side. */
  setHeadings(heads: Map<string, [Point, Point]>) {
    const key = JSON.stringify([...heads.keys()].sort().map(id => [id, heads.get(id)]));
    if (key === this.headsKey) return;
    this.heads = heads;
    this.headsKey = key;
    this.schedule(60, 'headings');
  }

  /** Debug: heatmap of each pixel's distance to the nearest obstacle (red = touching, green = >= 80 px clear) over the label band, with the placed pills on top. */
  private paintField(scene: Scene | null) {
    if (!scene || !debugField.on) {
      this.dbgCanvas?.remove();
      this.dbgCanvas = null;
      return;
    }
    const g = buildOcc(scene, DEFAULTS.cell),
      d = distanceField(g, scene);
    if (!this.dbgCanvas) {
      const c = document.createElement('canvas');
      c.id = 'dbg-field';
      c.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:2';
      this.map.getContainer().appendChild(c);
      this.dbgCanvas = c;
    }
    const c = this.dbgCanvas;
    c.width = g.nx;
    c.height = g.ny;
    c.style.left = `${g.x0}px`;
    c.style.top = `${g.y0}px`;
    c.style.width = `${g.nx * g.cell}px`;
    c.style.height = `${g.ny * g.cell}px`;
    const ctx = c.getContext('2d')!,
      img = ctx.createImageData(g.nx, g.ny),
      FAR = 80;
    for (let k = 0; k < d.length; k++) {
      const t = Math.min(1, d[k]! / FAR),
        hue = 120 * t; // 0 = red … 120 = green
      const [r, gg, b] = hsl(hue, 85, 48);
      img.data.set([r, gg, b, d[k]! <= 0 ? 150 : 105], k * 4);
    }
    ctx.putImageData(img, 0, 0);
  }
  /** The boarding sides' pills (the callouts channel's, backends/gl-js/context-draw.ts `sidePills`). Same pills as before → only the highlight
   *  changes (no rebuild, no jump). */
  set(pills: readonly SidePill[], selectedId: string | null) {
    const key = JSON.stringify(pills.map(p => [p.lid, p.lon, p.lat, p.text, p.ci]));
    if (key === this.key) {
      this.setSelected(selectedId);
      return;
    }
    this.clear();
    this.key = key;
    this.selected = selectedId;
    this.ready = false; // new pills start hidden: until placement has run they all sit on their pins, stacked
    this.items = pills.map(pill => {
      const wrap = document.createElement('div'),
        el = document.createElement('button'),
        pal = palOf(pill.ci);
      wrap.className = 'tagwrap pending';
      el.type = 'button';
      const lead = document.createElement('div');
      lead.className = 'lead';
      wrap.appendChild(lead);
      el.className = 'tag' + (pill.lid === selectedId ? ' sel' : '');
      el.setAttribute('aria-pressed', String(pill.lid === selectedId));
      el.textContent = pill.text;
      wrap.style.setProperty('--p', pal.c);
      wrap.appendChild(el);
      el.addEventListener('click', e => {
        e.stopPropagation();
        this.onTap(pill.lid, e);
      });
      // Subpixel: MapLibre rounds a marker to whole pixels on every update but `move`, and the scene's per-frame jumpTo ends each frame
      // with `moveend`: rounded, a pill in a slow sheet drag steps a whole pixel at a time against a map gliding a fraction of one.
      const marker = new this.Marker({ element: wrap, anchor: 'center', subpixelPositioning: true })
        .setLngLat([pill.lon, pill.lat])
        .addTo(this.map);
      this.sizes.observe(el, { box: 'border-box' });
      return { pill, wrap, el, marker, lead };
    });
    this.apply();
    this.schedule(60, 'set');
  }
  setSelected(id: string | null) {
    if (id === this.selected) return;
    this.selected = id;
    for (const it of this.items) {
      const on = it.pill.lid === id;
      it.el.classList.toggle('sel', on);
      it.el.setAttribute('aria-pressed', String(on));
    }
    this.schedule(60, 'selection');
  }
  /** Crossfade with the scene: 1 = stop view. Faded-out pills are inert (no taps, no focus, hidden from assistive tech). */
  setStylized(v: number) {
    if (v === this.st) return;
    const was = this.st;
    this.st = v;
    this.apply();
    if (was < 0.5 && v >= 0.5) this.schedule(CAMERA_SETTLE_MS, 'show');
  } // placement is skipped while the scene is still crossfading in; run it once it is
  private apply() {
    const c = this.map.getContainer();
    c.style.setProperty('--st', String(this.st));
    const off = this.st < 0.5;
    c.classList.toggle('st-off', off);
    for (const it of this.items) {
      it.wrap.inert = off;
      it.wrap.style.visibility = this.st < 0.02 ? 'hidden' : '';
    }
  }
  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.reasons.clear();
    for (const it of this.items) {
      this.sizes.unobserve(it.el);
      it.marker.remove();
    }
    this.items = [];
    this.key = '';
    this.prev.clear();
    this.lastInput = null;
    this.observedCamera = '';
    this.ready = false;
    this.paintField(null);
  }
  schedule(ms = CAMERA_SETTLE_MS, reason: Reason = 'manual') {
    if (!this.items.length || this.st < 0.5) return;
    this.reasons.add(reason);
    // A stream of fixes can be faster than the placement delay. Use the newest fix
    // when the queued placement runs instead of postponing it on every update.
    if (reason === 'gps' && this.timer !== undefined) return;
    clearTimeout(this.timer);
    // UI measurements and GPS fixes can arrive during programmatic camera frames.
    const delay = Math.max(ms, this.cameraSettleUntil - performance.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.place();
    }, delay);
  }
  /** Lane polylines → screen strokes: resampled to ≤10 vertices, each with a perspective-correct half-width (project the vertex and a point half a lane width to its side)
   *  and a weight that follows the highlight's own fade (strong at the stop, faint along the tail). */
  private strokes(): Stroke[] {
    const out: Stroke[] = [],
      { mid, tail } = fadeStops();
    const start = tune.fadeStartA!,
      midAlpha = tune.fadeMidA!,
      tailAlpha = tune.fadeTailA!,
      end = tune.fadeEndA!;
    const fade = (t: number): number =>
      t < mid
        ? start + (midAlpha - start) * (t / mid)
        : t < tail
          ? midAlpha + (tailAlpha - midAlpha) * ((t - mid) / (tail - mid))
          : tailAlpha + (end - tailAlpha) * ((t - tail) / (1 - tail));
    for (const ln of this.lanes) {
      const c = ln.coords;
      if (c.length < 2) continue;
      const laneHalfM = (ln.width ?? tune.washWidth!) / 2;
      const kx = M_PER_DEG * Math.cos((c[0]![1] * Math.PI) / 180),
        cum = [0];
      for (let i = 1; i < c.length; i++)
        cum.push(cum[i - 1]! + Math.hypot((c[i]![0] - c[i - 1]![0]) * kx, (c[i]![1] - c[i - 1]![1]) * M_PER_DEG));
      const total = cum[cum.length - 1]!;
      if (total < 1) continue;
      const n = Math.min(10, Math.max(2, Math.ceil(total / 30)) + 1),
        pts: Vec[] = [],
        halfW: number[] = [],
        w: number[] = [];
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1),
          d = t * total;
        let j = 1;
        while (j < c.length - 1 && cum[j]! < d) j++;
        const seg = Math.max(1e-6, cum[j]! - cum[j - 1]!),
          f = Math.min(1, Math.max(0, (d - cum[j - 1]!) / seg)),
          a = c[j - 1]!,
          b = c[j]!;
        const lon = a[0] + (b[0] - a[0]) * f,
          lat = a[1] + (b[1] - a[1]) * f,
          dE = (b[0] - a[0]) * kx,
          dN = (b[1] - a[1]) * M_PER_DEG,
          len = Math.hypot(dE, dN) || 1;
        const p = this.map.project([lon, lat]),
          q = this.map.project([lon + ((-dN / len) * laneHalfM) / kx, lat + ((dE / len) * laneHalfM) / M_PER_DEG]);
        pts.push({ x: p.x, y: p.y });
        halfW.push(Math.max(2, Math.hypot(q.x - p.x, q.y - p.y)));
        w.push(fade(t) * (0.4 + 0.6 * ln.dim));
      }
      out.push({ pts, halfW, w });
    }
    return out;
  }
  /** Read the canvas/UI geometry once, place every pill with the pure scorer, write all offsets once. */
  place() {
    if (!this.items.length || this.st < 0.5 || this.map.isMoving()) return;
    const reasons = [...this.reasons];
    this.reasons.clear();
    const camera = this.cameraGeometry(),
      cameraKey = JSON.stringify(camera);
    const cr = this.map.getCanvas().getBoundingClientRect(),
      pad = camera.padding;
    let top = (pad.top ?? 0) + 2;
    const bottom = camera.height - (pad.bottom ?? 0) - 6;
    const hint = document.getElementById('maphint');
    if (hint && !hint.hidden) top = Math.max(top, hint.getBoundingClientRect().bottom - cr.top + 6);
    const hardRects: Rect[] = [],
      hardDots: Circle[] = [],
      c = document.getElementById('compass');
    if (c && !c.hidden) {
      const r = c.getBoundingClientRect();
      hardRects.push({ x0: r.left - cr.left - 8, y0: r.top - cr.top - 8, x1: r.right - cr.left + 8, y1: r.bottom - cr.top + 8 });
    }
    if (this.avoid) {
      const q = this.map.project(this.avoid);
      hardDots.push({ x: q.x, y: q.y, r: GPS_RADIUS });
    }
    const pins = this.items.map(it => this.map.project([it.pill.lon, it.pill.lat])),
      n = pins.length,
      cx = pins.reduce((t, q) => t + q.x, 0) / n,
      cy = pins.reduce((t, q) => t + q.y, 0) / n;
    const labels: LabelIn[] = this.items.map((it, i) => {
      const q = pins[i]!,
        hd = this.heads.get(it.pill.lid),
        a = hd && this.map.project(hd[0]),
        b = hd && this.map.project(hd[1]),
        hl = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
      let prefer: Vec;
      if (a && b && hl > 1)
        prefer = { x: -(b.y - a.y) / hl, y: (b.x - a.x) / hl }; // right of travel on screen (y is down): the kerb / building side
      else {
        const dx = q.x - cx,
          dy = q.y - cy,
          len = Math.hypot(dx, dy);
        prefer = len < 6 ? { x: 0, y: -1 } : { x: dx / len, y: dy / len };
      }
      return { id: it.pill.lid, w: (it.el.offsetWidth || 90) + 6, h: (it.el.offsetHeight || 26) + 4, pin: { x: q.x, y: q.y }, prefer }; // +slack: the selected pill is a little larger
    });
    const reach = Math.max(160, tune.labelSide! * 2);
    const band = { x0: (pad.left ?? 0) + 6, y0: top, x1: camera.width - (pad.right ?? 0) - 6, y1: bottom };
    const scene: Scene = { band, strokes: this.strokes(), softDots: pins.map(q => ({ x: q.x, y: q.y, r: 8 })), hardRects, hardDots };
    const opts = { gaps: [12, 32, 56, 88, 130, reach], maxLeader: reach, minGap: tune.labelSep! + 12 };
    const key = JSON.stringify([labels, scene, opts]);
    const unchanged = key === this.lastInput?.key;
    this.lastInput = { key, cameraKey, labels, avoid: this.avoid };
    this.observedCamera = cameraKey;
    if (debugField.on && (!unchanged || !this.dbgCanvas)) this.paintField(scene);
    if (unchanged) return;

    const placed = placeLabels(labels, scene, this.prev, opts);
    const displacements: (number | null)[] = [];
    placed.forEach((p, i) => {
      const it = this.items[i]!,
        q = pins[i]!,
        dx = p.x - q.x,
        dy = p.y - q.y;
      const old = this.prev.get(it.pill.lid),
        displacement = old ? Math.hypot(dx - old.x, dy - old.y) : null;
      displacements.push(displacement);
      if (displacement !== null && displacement < 1e-8) return;
      this.prev.set(it.pill.lid, { x: dx, y: dy });
      it.marker.setOffset([dx, dy]);
      it.lead.style.width = `${Math.hypot(dx, dy)}px`;
      it.lead.style.transform = `rotate(${Math.atan2(-dy, -dx)}rad)`;
    });
    if (debugField.on) {
      let hash = 2166136261;
      for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
      console.debug('[tpbus] stop label layout', {
        reasons,
        hash: (hash >>> 0).toString(16),
        camera,
        labels,
        band,
        hardRects,
        hardDots,
        placed: placed.map((p, i) => ({ ...p, displacement: displacements[i] })),
      });
    }
    if (!this.ready) {
      this.ready = true;
      const items = this.items;
      requestAnimationFrame(() => {
        for (const it of items) it.wrap.classList.remove('pending');
      });
    } // offsets are applied: fade the pills in where they belong
  }
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12,
    a = s * Math.min(l, 1 - l),
    f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}
