import { overlayPixelRatio, type AppMap } from '../../ui/map-api';
// The selected direction's lane chevrons, drawn on a 2D canvas above the map instead of a GeoJSON symbol layer. Marching them through a
// map source meant a `setData` every 50 ms: MapLibre re-tiled the source in its worker and re-rendered the whole map each step, which
// made most of the stop view's garbage (iOS: ~100 GCs in 40 s on the page and a map worker; none without the march). Here a march step
// is a canvas redraw from screen positions cached per camera; the map itself stays idle. `?nochevoverlay` restores the symbol layer.
import { chevronSlots, chevronMetres, densifyLane, sampleAt, zoomStrength, type LaneKind, type LaneSamples } from '../../core/chevrons';
import { palOf } from '../../core/theme';
import { TOKENS } from '../../presentation/tokens';

const STEP_M = 2; // lane resampling: at 2 m the straight screen-space lerp between samples is indistinguishable from projecting each point
const MAX_SLOTS = 160; // a lane is cut at LANE_FADE_M (180 m): at the tightest spacing (3 m) it has 61; room for a longer cut

interface Lane extends LaneSamples {
  ci: number;
  kind: LaneKind;
  /** Screen positions of the centre line and of the left/right wing lines, rebuilt when the camera moves. */
  cx: Float32Array;
  cy: Float32Array;
  lx: Float32Array;
  ly: Float32Array;
  rx: Float32Array;
  ry: Float32Array;
}
export interface ChevronLane {
  ci: number;
  k: LaneKind;
  coords: [number, number][];
  cum: number[];
}
export interface ChevronStyle {
  spacing: number;
  fadeLen: number;
  size: number;
  /** chevOpacity × stylized: 0 hides the overlay. */
  opacity: number;
  /** Opacity at zoom 15 relative to 19. */
  low: number;
}

export class ChevronOverlay {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private lanes: Lane[] = [];
  private phase = 0;
  private style: ChevronStyle = { spacing: 14, fadeLen: TOKENS.lane.fadeLenM, size: 1, opacity: 0, low: 1 };
  private stale = true; // screen positions no longer match the camera
  private wingM = -1; // wing half-width the cached left/right lines were built for
  private drawnEmpty = true;
  private readonly slots = new Float32Array(2 * MAX_SLOTS);
  /** Chevron shape in metres at `dimZoom` and `dimSize`: rebuilt only when either changes, so a march frame allocates nothing. */
  private dim = chevronMetres(18, 1);
  private dimZoom = 18;
  private dimSize = 1;
  constructor(private map: AppMap) {
    map.on('move', () => (this.stale = true));
    map.on('resize', () => (this.stale = true));
    // Draw in the same frame the map renders, so the chevrons stay glued to the road while the camera moves.
    map.on('render', () => {
      if (this.stale) this.draw();
    });
  }

  /** Lanes are drawn: the canvas follows the camera on every frame. */
  get active(): boolean {
    return this.lanes.length > 0;
  }
  /** The selected direction's lanes (their polylines from the stop outwards). An empty list clears the canvas. */
  setLanes(lanes: ChevronLane[]) {
    this.lanes = lanes
      .filter(l => l.coords.length > 1)
      .map(l => {
        const s = densifyLane(l.coords, l.cum, STEP_M),
          f = () => new Float32Array(s.count);
        return { ...s, ci: l.ci, kind: l.k, cx: f(), cy: f(), lx: f(), ly: f(), rx: f(), ry: f() };
      });
    this.stale = true;
    this.draw();
  }
  setStyle(style: ChevronStyle) {
    if (style.size !== this.style.size) this.stale = true;
    this.style = style;
    this.draw();
  }
  /** Shift the chevrons `phase` metres along travel and redraw. */
  setPhase(phase: number) {
    this.phase = phase;
    this.draw();
  }

  private ensureCanvas(): HTMLCanvasElement {
    if (this.canvas) return this.canvas;
    const c = document.createElement('canvas');
    c.className = 'chev-overlay';
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;';
    // Stacking: right after `.maplibregl-canvas-container`, above the map and below the bus overlay (which inserts itself after this one)
    // and the controls. Markers live inside that container, before this canvas: only a marker with a z-index of its own paints above the
    // chevrons (see BusLayer.ensureOverlay). So the chevrons cover map layers that used to sit above the symbol layer (zebra crossings,
    // islands); only a custom WebGL layer could slot them back between map layers, and it would bring back a map render per march step.
    const host = this.map.getContainer(),
      after = this.map.getCanvas().parentElement;
    host.insertBefore(c, after ? after.nextSibling : null);
    this.canvas = c;
    this.ctx = c.getContext('2d');
    return c;
  }

  /** Re-project every lane's centre and wing lines for the current camera. Runs only after the camera moved. */
  private reproject(half: number) {
    const m = this.map,
      pt: [number, number] = [0, 0];
    for (const l of this.lanes)
      for (let i = 0; i < l.count; i++) {
        const lon = l.lon[i]!,
          lat = l.lat[i]!,
          dl = l.nLon[i]! * half,
          dt = l.nLat[i]! * half;
        pt[0] = lon;
        pt[1] = lat;
        let p = m.project(pt);
        l.cx[i] = p.x;
        l.cy[i] = p.y;
        pt[0] = lon + dl;
        pt[1] = lat + dt;
        p = m.project(pt);
        l.lx[i] = p.x;
        l.ly[i] = p.y;
        pt[0] = lon - dl;
        pt[1] = lat - dt;
        p = m.project(pt);
        l.rx[i] = p.x;
        l.ry[i] = p.y;
      }
    this.wingM = half;
    this.stale = false;
  }

  draw() {
    const st = this.style,
      visible = st.opacity > 0.001 && this.lanes.length > 0;
    if (!visible) {
      // No lanes means the stop view closed: give back the canvas's backing store (~3 MB at 1.5x) instead of keeping it cleared.
      // A fade to opacity 0 keeps it, since the lanes come straight back.
      if (this.lanes.length === 0) this.release();
      else if (!this.drawnEmpty) this.clear();
      return;
    }
    const c = this.ensureCanvas(),
      g = this.ctx;
    if (!g) return;
    const cv = this.map.getCanvas(),
      W = cv.clientWidth,
      H = cv.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(1.5, overlayPixelRatio(this.map, cv)), // 1.5x keeps thin strokes sharp without compositing at 3x
      pw = Math.round(W * dpr),
      ph = Math.round(H * dpr);
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
    }
    const zoom = this.map.getZoom();
    if (zoom !== this.dimZoom || st.size !== this.dimSize) {
      this.dim = chevronMetres(zoom, st.size);
      this.dimZoom = zoom;
      this.dimSize = st.size;
    }
    const dim = this.dim;
    if (this.stale || Math.abs(dim.half - this.wingM) > 1e-6) this.reproject(dim.half);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const alpha = st.opacity * zoomStrength(zoom, st.low),
      out = this.slots;
    for (const l of this.lanes) {
      const n = chevronSlots(l.len, st.spacing, this.phase, l.kind, true, st.fadeLen, out),
        fwd = l.kind === 'out' ? 1 : -1, // 'in' chevrons point back towards the stop
        colour = palOf(l.ci).c;
      for (let i = 0; i < n; i++) {
        const s = out[2 * i]!,
          a = out[2 * i + 1]! * alpha;
        if (a < 0.004) continue;
        const sTip = s + fwd * dim.tip,
          sWing = s - fwd * dim.back,
          tx = sampleAt(l.cx, l, sTip),
          ty = sampleAt(l.cy, l, sTip),
          lx = sampleAt(l.lx, l, sWing),
          ly = sampleAt(l.ly, l, sWing),
          rx = sampleAt(l.rx, l, sWing),
          ry = sampleAt(l.ry, l, sWing);
        if (!(tx === tx && lx === lx && rx === rx)) continue; // NaN: part of the chevron would fall off the lane
        const pxPerM = Math.hypot(rx - lx, ry - ly) / (2 * dim.half);
        if (!(pxPerM > 0)) continue;
        // Fade the chevron as one shape, as the symbol layer faded its icon: the casing first, then the colour stroke punched through it
        // (destination-out) and drawn into the hole, so the colour never mixes with the white underneath. Chevrons never overlap each other.
        g.beginPath();
        g.moveTo(lx, ly);
        g.lineTo(tx, ty);
        g.lineTo(rx, ry);
        g.globalAlpha = a;
        g.strokeStyle = 'rgba(255,255,255,0.75)';
        g.lineWidth = dim.casing * pxPerM;
        g.stroke();
        g.lineWidth = dim.stroke * pxPerM;
        g.globalCompositeOperation = 'destination-out';
        g.globalAlpha = 1;
        g.stroke();
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = a;
        g.strokeStyle = colour;
        g.stroke();
      }
    }
    g.globalAlpha = 1;
    this.drawnEmpty = false;
  }

  /** Shrink the canvas to 0x0, which frees its pixels; the next draw sizes it again. */
  private release() {
    const c = this.canvas;
    this.drawnEmpty = true;
    if (c && (c.width || c.height)) {
      c.width = 0;
      c.height = 0;
    }
  }

  clear() {
    const c = this.canvas,
      g = this.ctx;
    this.drawnEmpty = true;
    if (!c || !g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
  }
}
