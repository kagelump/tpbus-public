import type { Map as MapLibreMap } from 'maplibre-gl';
// Live buses on the map: the renderer contract's vehicle tracks (contract §7), moved along their paths on this layer's own clock
// (core/fleet-motion.ts, the native renderers' motion) and drawn on a canvas overlay above the map: one flat dot per bus, a route
// label and its fading GPS report dots; rectangles in the route view and the ride, 3D buses close in. What a bus looks like (role,
// colour, label, muted, passed, chip) comes with its track (presentation/fleet-channel.ts), so the web and native maps draw the same
// fleet from the same data: the fleet coordinator (renderer-host/fleet-coordinator.ts) sends it on both.
import type * as maplibregl from 'maplibre-gl';
import type { LonLat, MotionPath, RenderProfile, VehicleTrack } from '../../renderer-api';
import { TOKENS } from '../../presentation/tokens';
import { BUS_HALF, squareAt, type Size } from '../../core/focusplace';
import type { Rect, Seg } from '../../core/stoplabels';
import type { FocusBus } from './route-focus';
import { withLocalCjk } from '../../data/base-style';
import { onTune } from '../../ui/tune';
import { busMode, dotInterval, busSolid, BUS_SCALE } from './bus-bands';
import { busFootprint, busParts, partCorners, partFaces, shadeHex, type BusPaint, type BusFace } from '../../core/bus-box';
import { CD_OFFSET, CD_OFFSET_TALL, HEAD_IMAGE_SCALE, type CanvasBadge } from './signal-layer';
import {
  rideMaySleep,
  rideOverlaySig,
  rideProfile,
  rideStepMs,
  screenMoved,
  smartOverlayInterval,
  type RideProfile,
} from '../../core/ride-power';
import type { ProjectAlt } from '../../core/prism';
import { MUTED_BUS_ALPHA, mutedHex } from '../../core/stop-buses';
import { FleetMotion, pathPoint, type FleetTrack, type MovedVehicle } from '../../core/fleet-motion';
import { altProjector } from './alt-projector';
import { nowMs, perfOn, perfFlag, tlog } from '../../perf';
import { startLoadHud, type LoadHud } from '../../ui/load-hud';

const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
/** The map's own bus sources and their layers (same ids): only the `?nooverlay` path draws through them; the canvas draws everything else. */
const MAP_IDS = ['bus-fix', 'bus-trail', 'bus-pt', 'bus-label'];
const HIDDEN = { visibility: 'none' } as const;
/** A coarse pointer (a phone): the ride steps slower than on a desktop, since the pitched repaint is the cost (core/ride-power.ts). */
export const COARSE_POINTER = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const FRAME_MS = 1000 / 15,
  OVERLAY_MS = 1000 / 12,
  FIX_MAX = 120,
  FALLBACK_HEX = TOKENS.bus.fallbackHex,
  TAU = Math.PI * 2;
const APPROACH_COLOUR = TOKENS.bus.approachHex;
/** The route stop dot's outer radius (gl-scene.ts `rt-stop`: 5 px plus its 2.5 px ring): the approach stops this far short of it. */
const STOP_DOT_R = 7.5;
/** The chip's height, and its offset below the bus when nothing places it. */
const CHIP_H = 22,
  CHIP_BELOW = 29;
/** The path's radius as the stop labels see it: under its drawn half-width, so a gently sloping path still leaves room above and below a stop. */
const PATH_LABEL_R = 3;
/** How far the next bus and its chip may move before the stop labels are placed again. */
const LABEL_SLACK_PX = 10;
const contains = (outer: Rect, r: Rect) => r.x0 >= outer.x0 && r.y0 >= outer.y0 && r.x1 <= outer.x1 && r.y1 <= outer.y1;
/** How a bus already past the selected stop is drawn: the rider cannot board it. */
const PASSED_ALPHA = 0.5,
  PASSED_SCALE = 0.8,
  AHEAD_ALPHA = 0.92;
/** The dotted line joining a bus's reports to its dot: 1.5 px round dots every 5 px, so it reads as a trail and not as a route. */
const TRAIL_W = 1.5,
  TRAIL_DASH = [1.5, 3.5];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Dot radius by zoom: the old circle layer's 2 -> 4.5 px ramp, a little larger close in, where a bus really is 12 m long. */
const dotRadius = (z: number) => 2.5 + 2.5 * clamp01((z - 11) / 4.5) + 2.5 * clamp01((z - 17) / 2);
/** Rectangle size by zoom: 60% zoomed out, so neighbouring buses do not pile into one block; full size from zoom 15. */
const rectScale = (z: number) => 0.6 + 0.4 * clamp01((z - 12) / 3);
/** Report-dot opacity by age: the same fade the map layer used (1 -> 0.45 at 90 s -> 0.08 at 180 s). */
const ageAlpha = (ageS: number) =>
  ageS <= 0 ? 1 : ageS >= 180 ? 0.08 : ageS >= 90 ? 0.45 - (0.37 * (ageS - 90)) / 90 : 1 - (0.55 * ageS) / 90;
/**
 * How opaque a bus dot (and its label) is drawn: the fleet motion's 0..1 fade, which eases a bus in over 600 ms when it enters and out
 * again when it leaves, and drops to 0 when a correction is too large to glide. Without it a corrected bus would teleport at full size
 * and a bus leaving the fleet would vanish between frames.
 */
const fadeAlpha = (fade: number) => clamp01(fade);
/** A hex colour at an alpha, for the trail's gradient (the livery and palette colours are all `#rrggbb`). */
const rgbaOf = (hex: string, a: number) => {
  const n = parseInt((/^#[0-9a-f]{6}$/i.test(hex) ? hex : FALLBACK_HEX).slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
};
/** How a bus looks, from its track. */
interface Look {
  role: VehicleTrack['role'];
  colorHex: string;
  muted: boolean;
  passed: boolean;
}
/** A bus as this step draws it: where the fleet motion put it, and its track. */
export interface Bus {
  id: string;
  lon: number;
  lat: number;
  heading: number;
  /** Metres along its track's path; null for a point track. */
  s: number | null;
  fade: number;
  track: VehicleTrack;
  look: Look;
}
/** A bus on screen. */
type Pt = { b: Bus; look: Look; x: number; y: number; top?: number };
const SKIRT = '#2d333b',
  GLASS = '#232b34',
  ROOF = '#e9ecef';
type Report = { lon: number; lat: number; atEpochMs: number; newest: boolean };
/** One bus's reports, oldest first, plus the colour its trail and dots are drawn in. */
type Trail = { veh: string; col: string; pts: Report[] };
type Box = { x0: number; y0: number; x1: number; y1: number };
/** The label above a bus: just the route; the report age only in debug builds (it crowds the map and means little to a rider). */
const AGE_LABELS = import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1';

const lookOf = (t: VehicleTrack): Look => ({
  role: t.role,
  colorHex: t.colorHex ?? FALLBACK_HEX,
  muted: !!t.muted,
  passed: !!t.passed,
});
const busOf = (v: MovedVehicle): Bus => ({
  id: v.track.id,
  lon: v.lon,
  lat: v.lat,
  heading: v.headingDeg,
  s: v.s,
  fade: v.fade,
  track: v.track,
  look: lookOf(v.track),
});
/** `pts` with its far end pulled back `px` along the line (dropping whole segments shorter than what is left to cut). */
function shortenEnd(pts: readonly { x: number; y: number }[], px: number): { x: number; y: number }[] {
  const out = pts.slice();
  let left = px;
  while (out.length >= 2 && left > 0) {
    const b = out[out.length - 1]!,
      a = out[out.length - 2]!,
      len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > left) {
      const k = (len - left) / len;
      out[out.length - 1] = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      return out;
    }
    left -= len;
    out.pop();
  }
  return out;
}

export class BusLayer {
  /** The device clock the tracks are on (the GL host sets the app's: perf builds pin `Date.now`, not this). */
  now: () => number = () => Date.now();
  private motion = new FleetMotion();
  /** Each track's path (null: a point track), by vehicle id, as last committed. */
  private paths = new Map<string, MotionPath | null>();
  private trackCount = 0;
  private raf = 0;
  private last = 0;
  /** The scene has a route open (its lines): the route view's look, rectangles that show which way each bus heads. */
  private routeScene = false;
  /** A bus is followed (the ride: the interaction policy's `anchorGesturesToCenter`). */
  private following = false;
  /** The scene's `nextBus` line (the route view's road from the first stop ahead of the next bus to the selected stop), or null. */
  private nextBusLine: readonly LonLat[] | null = null;
  private nextBusProjected: { line: readonly LonLat[]; camera: string; points: { x: number; y: number }[] } | undefined;
  /** Rectangles and the route view's focus (the route view and the ride), else dots: `routeScene || following`. */
  private rectangles = false;
  /** The free map and the stop view: their whole fleet in view, hidden far out (bus-bands.ts `busMode`). */
  private get fleet(): boolean {
    return !this.rectangles;
  }
  /** The focused track's bus (the route view's next bus, or the ridden bus), its chip text, and the ridden bus while following. */
  private focusedVehicle: string | undefined;
  private focusedLabel = '';
  private rideVehicle: string | null = null;
  /** A bus is followed (the ride's cadence, canvas and countdown badges), whether or not its track is in the fleet right now. */
  private riding = false;
  private approachPath: { path: MotionPath; to: number; segment: number; camera: string; points: { x: number; y: number }[] } | undefined;
  /** Places the stop pills and the chip each frame, and says where the chip goes. */
  focusLayout: ((bus: FocusBus | null, chip: Size | null) => Rect | null) | null = null;
  /** The next bus or its path is no longer where the stop labels were told it was. */
  onObstaclesStale: (() => void) | null = null;
  /** After each frame this layer draws (the GL renderer's framing watches: backends/gl-js/gl-map-driver.ts `fleetFrame`). */
  onFrameDrawn: (() => void) | null = null;
  /** The next bus (with its chip) and its path as last drawn, and the area the labels were last told to leave for them. */
  private focusBox: Rect | undefined;
  private pathSegs: Seg[] = [];
  private reserve: Rect | undefined;
  private staleSent = false;
  private chipW: { text: string; w: number } | undefined;
  /** What is drawn changed (3D buses, a direction, the ride) between steps: redraw from the buses already stepped on the next frame. */
  private camDirty = false;
  /**
   * The camera changed since the map last painted. The map paints that camera on one of its own frames (a gesture is only applied there),
   * so the dots are drawn from the map's `render` event, in the same frame and with the same camera, not from this layer's frame.
   */
  private camMoved = false;
  /** Time spent drawing from the map's paints since the last frame, counted into that frame's cost for the HUD and `measure`. */
  private paintMs = 0;
  /** How long the last frame wanted to wait before the next one (ms): the delay the far-zoom timer is set to. */
  private next = 1000;
  private timer = 0;
  private lodNow = false;
  private shown = false;
  obscured = false;
  private fixShown = false;
  private labelsShown = false;
  /** The bus sources that hold features: emptying an empty one would still cost a worker round trip and a reload of its tiles. */
  private filled = new Set<string>();
  /** Whether the bus map layers are visible. Hidden, an empty source loads no tiles (a visible one loads one per view tile on every move). */
  private mapLayersOn = false;
  /** The dots live on a 2D canvas above the map, not in a GeoJSON source: moving a source every frame makes MapLibre rebuild its tile and repaint the whole map, which is what dominated the iOS main-thread profile. */
  overlay: HTMLCanvasElement | null = null;
  private octx: CanvasRenderingContext2D | null = null;
  overlayOn = false;
  private overlayOff = perfFlag('nooverlay'); // A/B and rollback switch
  /** The buses of the last step, so a camera move can move the dots without stepping the fleet again. */
  lastBuses: Bus[] | null = null;
  /** Benchmark only: how many synthetic buses to draw instead of the fleet, the labels and colours they borrow, and their reports. */
  private fakeN = 0;
  private fakeLooks: { label: string; colorHex: string }[] = [];
  private fakeDots = new Map<string, Report[]>();
  /** Label widths by text: `measureText` per bus per frame is the most expensive part of a dense label pass, and route names repeat. */
  private labelW = new Map<string, number>();
  /** Each bus's recent GPS reports (oldest first), from its track, drawn straight onto the canvas: they never touch a map source. */
  private trails: Trail[] = [];
  /** Debug builds: the FPS and busy % readout, while the free map's fleet is drawn. */
  private hud: LoadHud | null = null;
  /** Buses in the last frame; read by `npm run perf:buses`. */
  counts = { drawn: 0, inView: 0 };
  /** 3D bus drawing cost, for measuring. */
  solidStats = { frames: 0, buses: 0, ms: 0, maxMs: 0, sumMs: 0 };
  /** The experimental 3D buses (the render profile's `detail: 'adaptive'`): off, every zoom draws dots. */
  private solid = false;
  private probe = { n: 0, sum: 0, max: 0, buses: 0, at: 0 };
  constructor(
    private map: MapLibreMap,
    before?: string,
  ) {
    const m = map;
    for (const id of MAP_IDS) m.addSource(id, { type: 'geojson', data: EMPTY });
    // The layers start hidden: with the canvas on (everything but `?nooverlay`) they never draw, and they stay as anchors for layer order.
    // Raw GPS reports around each bus: the same small dot the canvas draws, and only rebuilt when data arrives, so it costs nothing per frame.
    m.addLayer(
      {
        id: 'bus-fix',
        type: 'circle',
        source: 'bus-fix',
        layout: HIDDEN,
        paint: {
          'circle-pitch-alignment': 'map',
          'circle-radius': ['case', ['get', 'last'], 3.2, 2],
          'circle-color': ['get', 'col'],
          'circle-stroke-color': 'rgba(255,255,255,0.85)',
          'circle-stroke-width': 0.7,
          'circle-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 1, 90, 0.45, 180, 0.08],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 1, 90, 0.45, 180, 0.08],
        },
      },
      before,
    );
    // The trail, as a map layer: the same dotted line, only drawn when the canvas is off (`?nooverlay`).
    m.addLayer(
      {
        id: 'bus-trail',
        type: 'line',
        source: 'bus-trail',
        layout: { 'line-cap': 'round', 'line-join': 'round', ...HIDDEN },
        paint: { 'line-color': ['get', 'col'], 'line-width': TRAIL_W, 'line-opacity': 0.45, 'line-dasharray': TRAIL_DASH },
      },
      before,
    );
    // The dots, as a map layer: only drawn when the canvas is off (`?nooverlay`), but the layer also anchors the label layer and any restore.
    m.addLayer(
      {
        id: 'bus-pt',
        type: 'circle',
        source: 'bus-pt',
        layout: HIDDEN,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2.5, 15.5, 5, 19, 7.5],
          'circle-color': ['get', 'col'],
          'circle-stroke-color': 'rgba(255,255,255,0.92)',
          'circle-stroke-width': 1.25,
          'circle-opacity': ['get', 'op'],
          'circle-stroke-opacity': ['get', 'op'],
        },
      },
      before,
    );
    m.addLayer({
      id: 'bus-label',
      type: 'symbol',
      source: 'bus-label',
      layout: {
        ...HIDDEN,
        'text-field': ['get', 'name'],
        'text-font': withLocalCjk(['Noto Sans Bold']),
        'text-size': 12,
        'text-anchor': 'bottom',
        'text-offset': [0, -1.3],
        'text-allow-overlap': false,
        'text-ignore-placement': false,
        'symbol-sort-key': ['get', 'prio'],
        'text-pitch-alignment': 'viewport',
        'text-rotation-alignment': 'viewport',
      },
      paint: { 'text-color': '#1b2430', 'text-opacity': ['get', 'op'], 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2 },
    });
    onTune(k => {
      if (k === 'busMax' || k === 'busMidZoom' || k === 'busMinZoom' || k === '*') this.wake();
    });
    // An empty or hidden layer stops its loop: a camera change may bring buses into view.
    const camera = () => {
      if (!this.riding) this.preempt(); // the ride moves the camera every step: its loop runs anyway
    };
    m.on('moveend', camera);
    m.on('zoomend', camera);
    // A gesture leaves the far-zoom dot timer for display frames, so the buses are stepped at display rate while the camera moves.
    for (const ev of ['movestart', 'zoomstart']) m.on(ev as 'movestart', () => this.preempt());
    // The dots follow the camera from the map's own paint. A gesture changes the camera only inside the map's render (MapLibre queues the
    // change from the pointer event to its next frame), after this layer's frame has run, so a canvas drawn in that frame would be one
    // camera behind the map throughout a drag or a flick.
    const projectionChanged = () => {
      this.camMoved = true;
      if (this.riding) {
        this.rideSig = null;
        this.smartSample = null;
      }
    };
    m.on('move', projectionChanged);
    m.on('resize', projectionChanged);
    m.on('render', () => this.onMapPaint());
    m.on('webglcontextlost', () => {
      this.contextLost = true;
      if (this.riding) {
        this.pause();
        this.clearOverlay();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      else {
        this.reanchor(); // a long pause: each bus is placed where its track has it now, not glided there
      }
    });
  }

  // ---- The scene (GlSceneFeed hands each part over when it changed) ----

  /**
   * The committed fleet (GlJsRenderer, after validating its paths): a full replacement. New buses fade in, missing ones fade out where
   * they are, the rest glide onto their new tracks (fleet-motion.ts). Report trails and the focus are rebuilt from it.
   */
  setFleet(fleet: readonly FleetTrack[]) {
    this.motion.commit(fleet);
    this.paths = new Map(fleet.map(f => [f.track.id, f.path]));
    this.trackCount = fleet.length;
    const focus = fleet.find(f => f.track.role === 'focused')?.track;
    if (focus?.id !== this.focusedVehicle || (focus?.approachToMetres ?? null) !== this.focusTo) {
      this.reserve = undefined;
      this.staleSent = false; // the next frame reports the new place
      this.approachPath = undefined;
      if (!focus) {
        this.focusBox = undefined;
        this.pathSegs = [];
        this.onObstaclesStale?.();
      }
    }
    this.focusedVehicle = focus?.id;
    this.focusTo = focus?.approachToMetres ?? null;
    this.focusedLabel = focus?.chipText ?? '';
    this.syncRide();
    this.buildTrails(fleet);
    if (fleet.length && !this.hud && this.fleet && (import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1'))
      this.hud = startLoadHud(this.map);
    if (!fleet.length) {
      this.hud?.stop();
      this.hud = null;
    }
    this.camDirty = true;
    this.wake();
  }
  private focusTo: number | null = null;
  /** The scene's route lines (the route view's look) and its `nextBus` line (gl-scene-feed.ts, from the transit context). */
  setContext(routeScene: boolean, nextBus: readonly LonLat[] | null) {
    this.nextBusLine = nextBus;
    if (routeScene === this.routeScene) return;
    this.routeScene = routeScene;
    this.syncRide();
  }
  /** A bus is followed (the ride): the focused bus is the ridden one, drawn as a 3D bus, and the ride's cadence applies. */
  setFollowing(on: boolean) {
    if (on === this.following) return;
    this.following = on;
    this.syncRide();
  }
  /**
   * The render profile: `detail: 'adaptive'` draws 3D buses close in (the 3D-bus setting, or a ride); low power the low-power ride's
   * flat buses and slower steps (core/ride-power.ts); obscured stops drawing until the map is back.
   */
  setProfile(p: RenderProfile) {
    const solid = p.detail === 'adaptive',
      profile = p.power === 'low' ? rideProfile(true) : rideProfile(false);
    if (solid !== this.solid || profile.lowPower !== this.profile.lowPower) {
      this.solid = solid;
      this.profile = profile;
      this.smartSample = null;
      this.rideSig = null;
      this.quietSince = nowMs();
      this.camDirty = true;
      this.preempt();
    }
    this.setObscured(p.visibility === 'obscured');
  }
  /** The ride's state from the scene: who is ridden (the focused bus while following), and the look (rectangles while riding). */
  private syncRide() {
    const rectangles = this.routeScene || this.following,
      riding = this.following,
      ride = riding ? (this.focusedVehicle ?? null) : null;
    if (rectangles === this.rectangles && riding === this.riding && ride === this.rideVehicle) return;
    if (riding !== this.riding) {
      if (riding) this.next = 1000 / this.profile.maxOverlayHz;
      this.smartSample = null;
      this.quietSince = nowMs();
      this.last = -Infinity;
    }
    this.rectangles = rectangles;
    this.riding = riding;
    this.rideVehicle = ride;
    this.rideSig = null;
    this.camDirty = true;
    this.wake();
  }
  /** Each bus's reports as trails (rebuilt when a push brings new ones; each report's age is taken when it is drawn). */
  private buildTrails(fleet: readonly FleetTrack[]) {
    this.trails = [];
    if (fleet.length > FIX_MAX) return; // a report and its dot cost a projection each: only while the set is small
    for (const { track } of fleet) {
      const r = track.reports;
      if (!r?.length) continue;
      this.trails.push({
        veh: track.id,
        col: track.bodyHex ?? track.colorHex ?? FALLBACK_HEX,
        pts: r.map((p, i) => ({
          lon: p.coordinate[0],
          lat: p.coordinate[1],
          atEpochMs: p.atEpochMs,
          newest: i === r.length - 1,
        })),
      });
    }
    this.slowDirty = true;
  }
  /** The trails changed since the map layers (`?nooverlay`) were last written. */
  private slowDirty = false;

  /** The label above a bus: its track's (its pattern's route; none for a bus on no pattern yet), and in debug builds its report age. */
  private labelOf(b: Bus): string {
    const n = b.track.label,
      at = b.track.lastReportEpochMs;
    return AGE_LABELS && at !== undefined ? `${n} · ${Math.max(0, Math.round((this.now() - at) / 1000))}s` : n;
  }
  /** A bus's body colour: its livery (the track's `bodyHex` where its colour is the focus colour), never a stale grey. */
  private colour(b: Bus): string {
    return b.track.bodyHex ?? b.look.colorHex;
  }
  /** The ride's profile (core/ride-power.ts): the low-power ride draws flat buses, steps slower and sleeps while nothing moves. */
  private profile: RideProfile = rideProfile(false);
  /** Where Smart Follow last drew each bus (screen px, angle and fade): a step that would move none of them visibly is not drawn. */
  private rideSig: Map<string, number[]> | null = null;
  /** The same for the countdown badges, kept apart: a badge tick redraws, but does not keep the layer from sleeping. */
  private badgeSig: string | null = null;
  /** When the ride last drew a visible change (nowMs); after `idleSleep.afterMs` of none the loop sleeps between steps. */
  quietSince = 0;
  private smartSample: { sig: Map<string, number[]>; at: number } | null = null;
  private contextLost = false;
  /** The signal countdown badges Smart Follow draws on this canvas (backends/gl-js/signal-layer.ts `setCountdownsOnCanvas`). */
  badges: { list: () => readonly CanvasBadge[]; image: (key: string) => HTMLCanvasElement | null } | null = null;
  /** The badges changed (a count ticked): redraw from the buses already stepped, now. */
  badgesChanged() {
    this.camDirty = true;
    this.preempt();
  }
  /** What the stop labels must keep clear of: an area around the next bus and its chip, and the approach path. */
  labelObstacles(): { rects: Rect[]; segs: Seg[] } {
    const b = this.focusBox;
    this.reserve = b && { x0: b.x0 - LABEL_SLACK_PX, y0: b.y0 - LABEL_SLACK_PX, x1: b.x1 + LABEL_SLACK_PX, y1: b.y1 + LABEL_SLACK_PX };
    this.staleSent = false;
    return { rects: this.reserve ? [this.reserve] : [], segs: this.pathSegs };
  }
  /**
   * Benchmark only (perf builds): draw N synthetic buses spread over the camera instead of the fleet, so a worst-case fleet (the 600-bus
   * cap) can be panned in a place that does not happen to have 600 real buses. `npm run perf:buses` drives it.
   */
  setFakeFleet(n: number) {
    if (!perfOn()) return;
    this.fakeN = Math.max(0, Math.round(n));
    // Real labels and colours, so they cost what they cost with a real fleet (an empty name would skip most of the text work).
    const seen = new Set<string>();
    this.fakeLooks = (this.lastBuses ?? []).flatMap(b =>
      b.track.label && !seen.has(b.track.label) ? (seen.add(b.track.label), [{ label: b.track.label, colorHex: this.colour(b) }]) : [],
    );
    this.shown = false;
    this.wake();
  }
  /** N buses on a grid over the visible map box, each drifting along its own heading, so a pan shows the worst case: N dots on screen. */
  private fakeFleet(now: number): Bus[] {
    const n = this.fakeN,
      b = this.map.getBounds(),
      w = b.getWest(),
      e = b.getEast(),
      s = b.getSouth(),
      nn = b.getNorth();
    const cols = Math.ceil(Math.sqrt(n)),
      rows = Math.ceil(n / cols),
      t = now / 1000,
      out: Bus[] = [];
    const c = this.map.getCenter(),
      kx = 1 / (111320 * Math.cos((c.lat * Math.PI) / 180)),
      ky = 1 / 111320; // degrees per metre
    this.fakeDots.clear();
    this.trails = [];
    for (let k = 0; k < n; k++) {
      const fx = ((k % cols) + 0.5) / cols,
        fy = (Math.floor(k / cols) + 0.5) / rows; // a cell centre, inset from the edge
      const hdg = (k * 37) % 360,
        a = (hdg * Math.PI) / 180,
        drift = (12 * Math.sin(t * 0.12 + k * 1.7)) / 111320; // ~12 m of drift
      const lon = w + (e - w) * fx + Math.sin(a) * drift,
        lat = s + (nn - s) * fy + Math.cos(a) * drift,
        id = `tpe:fake-${k}` as const,
        look = this.fakeLooks[k % (this.fakeLooks.length || 1)] ?? { label: '', colorHex: FALLBACK_HEX };
      const track: VehicleTrack = {
        id,
        label: look.label,
        role: 'context',
        colorHex: look.colorHex,
        lastReportEpochMs: now - 3000,
        validUntilEpochMs: now + 90_000,
        correction: 'snap',
        pointPosition: { coordinate: [lon, lat], headingDeg: hdg },
      };
      out.push({ id, lon, lat, heading: hdg, s: null, fade: 1, track, look: lookOf(track) });
      // Three reports behind it, oldest first, so the trail and its dots are part of the benchmark too.
      const pts = [
        { d: 90, ageS: 128 },
        { d: 45, ageS: 68 },
        { d: 0, ageS: 8 },
      ].map(({ d, ageS }, i, arr) => ({
        lon: lon - Math.sin(a) * d * kx,
        lat: lat - Math.cos(a) * d * ky,
        atEpochMs: now - ageS * 1000,
        newest: i === arr.length - 1,
      }));
      this.fakeDots.set(id, pts);
      if (n <= FIX_MAX) this.trails.push({ veh: id, col: look.colorHex, pts });
    }
    return out;
  }
  private setObscured(v: boolean) {
    if (v === this.obscured) return;
    this.obscured = v;
    if (v) this.pause();
    else {
      this.last = -Infinity; // draw current positions on the first frame after uncovering the map
      this.smartSample = null;
      this.rideSig = null;
      this.wake();
    }
  }
  /**
   * Place every bus where its track has it now, without gliding there or holding a correction back (a page that was hidden; a flow that
   * rewinds a replayed bus, which the motion would otherwise hold where it was: it never runs a bus backwards).
   */
  reanchor() {
    this.motion.reanchor();
    if (this.riding) {
      this.last = -Infinity;
      this.smartSample = null;
      this.rideSig = null;
    }
    this.camDirty = true;
    this.wake();
  }
  /** Draw now, not at the next scheduled step, and leave a ride's idle sleep (a gesture's end, a resumed ride: the fleet coordinator's `kick`). */
  kick() {
    this.quietSince = nowMs();
    this.camDirty = true;
    this.preempt();
  }
  /** Stop drawing and forget the fleet (the map is being torn down). */
  destroy() {
    this.pause();
    this.hud?.stop();
    this.hud = null;
    this.motion.clear();
    this.overlay?.remove();
    this.overlay = null;
    this.octx = null;
  }
  /** Something to draw may have changed: make sure the animation is running. What is drawn changed (`camDirty`): draw on the next frame, not when the cadence timer fires. */
  wake() {
    if ((!this.motion.size && !this.fakeN && !this.shown && !this.riding) || document.hidden || this.obscured) return;
    if (this.contextLost && this.riding) return;
    if (this.camDirty && this.timer) {
      clearTimeout(this.timer);
      this.timer = 0;
    }
    this.schedule();
  }
  private pause() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.timer);
    this.timer = 0;
  }
  /**
   * A camera change: the dots have to move with the map now, not on the next tick of the far-zoom timer. Only the timer is dropped — a
   * display frame that is already queued is left to run, because the sheet's camera transitions fire `movestart`/`moveend` on every
   * `jumpTo` and cancelling that rAF each time would starve the canvas (the dots then look frozen while the map animates).
   */
  private preempt() {
    clearTimeout(this.timer);
    this.timer = 0;
    this.wake();
  }
  /** The map painted: if the camera moved, draw the dots it painted under, from the buses already stepped. */
  private onMapPaint() {
    if (!this.camMoved) return;
    this.camMoved = false;
    if (!this.overlayOn || !this.lastBuses || this.obscured || document.hidden || (this.contextLost && this.riding)) return;
    const z = this.map.getZoom(),
      m = busMode(z, this.fleet, this.overlayOff && !this.rectangles);
    if (!m.show || !m.overlay) return; // the next frame clears the canvas or hands the buses to the map
    const t0 = nowMs();
    this.drawOverlay(this.lastBuses, z, !m.far);
    this.camDirty = false;
    this.paintMs += nowMs() - t0;
  }
  private dropFocus() {
    this.focusBox = undefined;
    this.pathSegs = [];
    this.reserve = undefined;
    this.staleSent = false;
    this.focusLayout?.(null, null);
  }
  private clear() {
    if (!this.shown) return;
    this.dropFocus();
    this.shown = false;
    this.lastBuses = null;
    this.camDirty = false;
    this.clearOverlay();
    this.fixShown = this.labelsShown = false;
    for (const id of MAP_IDS) this.set(id, []);
    this.showMapLayers(false);
  }
  /**
   * MapLibre rebuilt its style (backends/gl-js/map-rebuild.ts): the bus sources hold what they held when it was lost, and writes made meanwhile went
   * nowhere. Empties them, and has the next frame write them again (with `?nooverlay`) or keep them empty (the canvas draws the buses).
   */
  restoreMapState() {
    this.contextLost = false;
    for (const id of ['bus-fix', 'bus-trail', 'bus-label', 'bus-pt']) this.set(id, []);
    this.fixShown = this.labelsShown = false;
    this.rideSig = this.badgeSig = this.smartSample = null;
    this.slowDirty = true;
    this.last = -Infinity;
    this.wake();
  }
  private schedule() {
    if (!this.raf && !this.timer)
      this.raf = requestAnimationFrame(t => {
        this.raf = 0;
        const t0 = nowMs(),
          more = this.frame(t),
          dt = nowMs() - t0 + this.paintMs;
        this.onFrameDrawn?.();
        this.paintMs = 0;
        this.hud?.work(dt);
        if (perfOn()) this.measure(dt);
        if (more && !this.obscured) {
          // A still map, no ride: nothing on the canvas changes before the next draw, so sleep until it is due rather than take every
          // display frame. An idle animation-frame loop keeps WebKit's rendering cycle running (iOS: the stop view's CPU). Camera moves
          // still draw at once, from the map's paint (onMapPaint); a ride keeps every frame, its camera moves with the bus.
          if (!this.riding && !this.map.isMoving()) {
            const due = this.lodNow ? this.next : Math.max(0, this.next - (nowMs() - this.last));
            this.timer = window.setTimeout(() => {
              this.timer = 0;
              this.schedule();
            }, due);
          } else if (this.riding && this.profile.timerSteps && !this.map.isMoving()) {
            // Smart Follow waits until the next projected motion step. A still scene polls slowly so GPS and banner changes stay current.
            const p = this.profile,
              now = nowMs(),
              due = Math.max(0, this.next - (now - this.last)),
              idle = p.idleSleep && rideMaySleep(p, this.quietSince, now) ? p.idleSleep.pollMs : 0;
            if (!this.raf) {
              clearTimeout(this.timer); // one pending wakeup at a time
              this.timer = window.setTimeout(
                () => {
                  this.timer = 0;
                  this.schedule();
                },
                Math.max(due, idle),
              );
            }
          } else this.schedule();
        }
      });
  }

  /** With ?perf: one summary line every 5 s of what the bus layer costs per frame, for a trace on a real device. */
  private measure(ms: number) {
    const p = this.probe;
    p.n++;
    p.sum += ms;
    p.max = Math.max(p.max, ms);
    const now = performance.now();
    if (!p.at) p.at = now;
    if (now - p.at >= 5000) {
      tlog('bus layer frames', undefined, {
        buses: p.buses,
        zoom: +this.map.getZoom().toFixed(1),
        frames: p.n,
        avgMs: +(p.sum / p.n).toFixed(2),
        maxMs: +p.max.toFixed(1),
        fps: +(p.n / ((now - p.at) / 1000)).toFixed(1),
      });
      this.probe = { n: 0, sum: 0, max: 0, buses: 0, at: now };
    }
  }
  private set(id: string, features: GeoJSON.Feature[]) {
    if (!features.length && !this.filled.has(id)) return; // already empty
    (this.map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    if (features.length) this.filled.add(id);
    else this.filled.delete(id);
  }
  /** Show or hide the bus map layers (the `?nooverlay` path). A visibility change reloads their sources once, so only on a change. */
  private showMapLayers(on: boolean) {
    if (on === this.mapLayersOn) return;
    this.mapLayersOn = on;
    for (const id of MAP_IDS) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
  private point(b: Bus): GeoJSON.Feature {
    return {
      type: 'Feature',
      properties: { col: this.colour(b), op: fadeAlpha(b.fade) },
      geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
    };
  }
  /**
   * The canvas is created once and reused. Stacking: it is inserted right after `.maplibregl-canvas-container` (and the lane chevron
   * canvas), so it paints above the map. MapLibre puts markers inside that container, before this canvas, so a marker paints above the
   * dots only with a z-index of its own (the pills, the route stop dots, the peek stop label); one at z-index auto paints under them.
   * The controls come after it in DOM order and stay on top.
   */
  private ensureOverlay(): HTMLCanvasElement {
    if (this.overlay) return this.overlay;
    const c = document.createElement('canvas');
    c.className = 'bus-overlay';
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;display:none;';
    const host = this.map.getContainer();
    let after: Element | null = this.map.getCanvas().parentElement; // right after `.maplibregl-canvas-container`
    if (after?.nextElementSibling?.classList.contains('chev-overlay')) after = after.nextElementSibling; // and above the lane chevrons
    host.insertBefore(c, after ? after.nextSibling : null);
    this.overlay = c;
    this.octx = c.getContext('2d');
    return c;
  }
  private clearOverlay() {
    this.rideSig = this.badgeSig = null; // the pixels the signatures described are gone: the next draw must not be skipped as unchanged
    const c = this.overlay,
      g = this.octx;
    if (!c || !g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
  }
  /**
   * Toggle the canvas path. Entering empties the bus map sources (only those holding anything) and hides their layers, so the map stops
   * receiving per-frame data, can go idle between camera moves, and loads no tiles for them.
   */
  private syncOverlay(on: boolean): boolean {
    if (on === this.overlayOn) return false;
    this.overlayOn = on;
    this.rideSig = null;
    if (on) {
      for (const id of MAP_IDS) this.set(id, []);
      this.showMapLayers(false);
      this.fixShown = this.labelsShown = false;
      this.shown = true;
      this.ensureOverlay().style.display = 'block';
    } else if (this.overlay) {
      this.overlay.style.display = 'none';
      this.clearOverlay();
    }
    return true;
  }
  /**
   * Draw the fleet: a faint dot per GPS report, one bright dot per bus, and (close in) a collision-checked route label above it. `drawn` is
   * this step's buses; how each looks is its track's (presentation/fleet-channel.ts `busLook`): in the stop view a bus that does not head
   * for the open stop is drawn faint and without its label (`muted`); in the route view a bus past the selected stop is drawn small and
   * faint (`passed`).
   */
  private drawOverlay(drawn: readonly Bus[], z: number, labels: boolean, sampleMotion = false) {
    const map = this.map,
      cv = map.getCanvas(),
      W = cv.clientWidth,
      H = cv.clientHeight;
    if (!W || !H) return;
    const c = this.ensureOverlay(),
      g = this.octx;
    if (!g) return;
    // 1.5x is sharp enough for dots and labels and much cheaper to composite every frame than the map's 3x (a low-power ride: 1x)
    const dpr = Math.min(this.riding ? this.profile.overlayDpr : 1.5, cv.width / cv.clientWidth),
      pw = Math.round(W * dpr),
      ph = Math.round(H * dpr);
    let resized = false;
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
      resized = true;
    }
    const r = dotRadius(z),
      all: Pt[] = [];
    for (const b of drawn) {
      const p = map.project([b.lon, b.lat]);
      all.push({ b, look: b.look, x: p.x, y: p.y });
    }
    const flatRide = this.rectangles && this.riding && this.profile.buses === 'flat';
    const smartRide = this.riding;
    if (smartRide) {
      // A fixed scene draws only when something on the canvas would visibly change: a bus moved half a pixel, turned on screen, faded,
      // went grey or passed the stop. The canvas keeps the last drawing otherwise.
      const cam = { zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
        sig = rideOverlaySig(
          cam,
          all
            .filter(({ b, x, y }) => b.fade > 0 && x >= -40 && x <= W + 40 && y >= -40 && y <= H + 40)
            .map(({ b, look, x, y }) => ({
              key: b.id,
              x,
              y,
              heading: b.heading,
              alpha: fadeAlpha(b.fade),
              passed: look.passed,
            })),
          [],
        ),
        badges = this.badges,
        badgeSig = (badges?.list() ?? [])
          .flatMap(d => {
            const q = map.project([d.lon, d.lat]);
            return q.x < -64 || q.x > W + 64 || q.y < -16 || q.y > H + 64
              ? []
              : [`${d.key}:${Math.round(q.x * 2)}:${Math.round(q.y * 2)}:${+d.tall}`];
          })
          .join('|');
      const now = nowMs();
      if (sampleMotion && !map.isMoving()) {
        if (this.smartSample) {
          this.next = smartOverlayInterval(this.smartSample.sig, sig, now - this.smartSample.at, this.profile.maxOverlayHz);
        } else this.next = 1000 / this.profile.maxOverlayHz;
        this.smartSample = { sig, at: now };
      }
      const moved = !this.rideSig || resized || screenMoved(this.rideSig, sig);
      // A bus its track still moves is not quiet, even while it crawls under half a pixel a step (a far-out low-power ride).
      if (moved || this.motion.animating(this.now())) this.quietSince = now;
      if (!moved && this.badgeSig === badgeSig) return;
      this.rideSig = sig;
      this.badgeSig = badgeSig;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (this.rectangles) {
      const focus = all.find(p => p.b.id === this.focusedVehicle);
      this.pathSegs = [];
      if (focus && !this.riding) this.drawApproach(g, focus); // riding: the route ahead is a map layer under the buildings
      const others = all.filter(p => p !== focus);
      if (flatRide) {
        const project = altProjector(map);
        this.drawBadges(g, W, H);
        if (project) this.drawFlat(g, focus ? [...others, focus] : others, W, H, project, z);
        this.focusLayout?.(null, null);
        this.focusBox = undefined;
        return;
      }
      // Passed buses first, so one that can still be boarded is never drawn underneath them.
      for (const passed of [true, false])
        for (const point of others) {
          if (point.look.passed === passed)
            this.drawRectangle(g, point, W, H, rectScale(z) * (passed ? PASSED_SCALE : 1), passed ? PASSED_ALPHA : AHEAD_ALPHA);
        }
      if (this.riding) {
        // Pitched: flat rectangles would lie on the screen, not the road. This direction's buses as 3D buses; the canvas chip is replaced by the ride banner.
        const solid = others.filter(p => !p.look.passed);
        if (focus) solid.push(focus);
        const project = altProjector(map);
        if (smartRide) this.drawBadges(g, W, H);
        if (project) this.drawSolid(g, solid, W, H, project, []);
        this.focusLayout?.(null, null);
        this.focusBox = undefined;
        return;
      }
      if (focus) this.drawRectangle(g, focus, W, H, 1, 1, true);
      this.drawFocus(g, focus, W, H);
      return;
    }
    const headAt = new Map<string, Pt>();
    for (const it of all) headAt.set(it.b.id, it);
    if (this.trails.length) {
      // Project every report once, then use it for both the line and the dots.
      const now = this.now();
      const laid = this.trails.map(t => ({ t, h: headAt.get(t.veh), pts: t.pts.map(f => map.project([f.lon, f.lat])) }));
      // The trail first, under everything: a faint dotted line from the oldest report to the bus itself, so the last few minutes of a bus
      // read as a path. A gradient fades the old end out instead of stopping the line at a dot that has already faded away.
      g.setLineDash(TRAIL_DASH);
      g.lineWidth = TRAIL_W;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      for (const { t, h, pts } of laid) {
        const p0 = pts[0];
        if (!h || !p0) continue;
        const a = fadeAlpha(h.b.fade);
        if (a <= 0) continue;
        if (Math.hypot(h.x - p0.x, h.y - p0.y) < 6)
          g.strokeStyle = rgbaOf(t.col, 0.4 * a); // a zero-length gradient paints nothing
        else {
          const grd = g.createLinearGradient(p0.x, p0.y, h.x, h.y);
          grd.addColorStop(0, rgbaOf(t.col, 0.03 * a));
          grd.addColorStop(0.5, rgbaOf(t.col, 0.18 * a));
          grd.addColorStop(1, rgbaOf(t.col, 0.5 * a));
          g.strokeStyle = grd;
        }
        g.beginPath();
        g.moveTo(p0.x, p0.y);
        for (let i = 1; i < pts.length; i++) {
          const p = pts[i];
          if (p) g.lineTo(p.x, p.y);
        }
        g.lineTo(h.x, h.y);
        g.stroke();
      }
      g.setLineDash([]);
      // The raw reports next, over the line and under the bus dots (same radius and fade as the map layer in the ?nooverlay path).
      for (const { t, h, pts } of laid) {
        const fade = h ? fadeAlpha(h.b.fade) : 1;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i],
            f = t.pts[i];
          if (!p || !f) continue;
          if (p.x < -8 || p.y < -8 || p.x > W + 8 || p.y > H + 8) continue;
          g.globalAlpha = ageAlpha((now - f.atEpochMs) / 1000) * fade;
          g.beginPath();
          g.arc(p.x, p.y, f.newest ? 3.2 : 2, 0, TAU);
          g.fillStyle = t.col;
          g.fill();
          g.strokeStyle = 'rgba(255,255,255,0.85)';
          g.lineWidth = 0.7;
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }
    const items: Pt[] = [];
    const project = this.solid && busSolid(z) ? altProjector(map) : null;
    if (project) this.drawSolid(g, all, W, H, project, items);
    else {
      g.strokeStyle = 'rgba(255,255,255,.92)';
      g.lineWidth = 1.25;
      // The stop view's buses that do not head for the open stop first, so the ones that do are drawn over them.
      for (const p of [...all.filter(p => p.look.muted), ...all.filter(p => !p.look.muted)]) {
        const { b, look, x, y } = p;
        if (x < -12 || y < -12 || x > W + 12 || y > H + 12) continue; // off screen: its label would be clipped, so skip the arc
        items.push(p);
        // a bus eases in when it enters the view (and after a re-place), instead of popping in at full size
        g.globalAlpha = fadeAlpha(b.fade) * (look.muted ? MUTED_BUS_ALPHA : 1);
        g.beginPath();
        g.arc(x, y, r, 0, TAU);
        g.fillStyle = this.colour(b);
        g.fill();
        g.stroke();
      }
    }
    g.globalAlpha = 1;
    if (!labels) return;
    g.font = '700 12px "PingFang TC","Noto Sans CJK TC",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.lineJoin = 'round';
    const boxes: Box[] = [];
    for (const { b, look, x, y, top } of items.sort((a, b) => this.ageOf(a.b) - this.ageOf(b.b))) {
      // oldest first: the newest bus yields its label when two overlap; a muted bus has none
      if (x < 0 || y < 0 || x > W || y > H || b.fade <= 0 || look.muted) continue;
      const text = this.labelOf(b);
      if (!text) continue; // a bus on no pattern yet has no label (busRouteId), as on the native map
      let w = this.labelW.get(text);
      if (w === undefined) {
        if (this.labelW.size > 400) this.labelW.clear();
        w = g.measureText(text).width;
        this.labelW.set(text, w);
      }
      const ty = (top ?? y - r) - 5;
      const box = { x0: x - w / 2 - 2, y0: ty - 14, x1: x + w / 2 + 2, y1: ty + 2 };
      if (boxes.some(q => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0)) continue;
      boxes.push(box);
      g.globalAlpha = fadeAlpha(b.fade); // the label fades with its dot: a re-placed bus does not flash a label somewhere it is not
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(255,255,255,.95)';
      g.strokeText(text, x, ty);
      g.fillStyle = '#1b2430';
      g.fillText(text, x, ty);
    }
  }
  /**
   * Close in: each bus as shaded 3D boxes (the old map-layer bus, now on the canvas so a moving bus never makes the map draw), farthest
   * first so nearer buses paint over them.
   */
  private drawSolid(g: CanvasRenderingContext2D, all: Pt[], W: number, H: number, project: ProjectAlt, items: Pt[]) {
    const t0 = performance.now(),
      bearing = this.map.getBearing(),
      pt: [number, number, number] = [0, 0, 0],
      order: { p: Pt; d: number }[] = [];
    for (const p of all) {
      if (p.x < -60 || p.y < -60 || p.x > W + 60 || p.y > H + 60 || p.b.fade <= 0) continue;
      if (!project(p.b.lon, p.b.lat, 0, pt)) continue;
      order.push({ p, d: pt[2] });
    }
    order.sort((a, b) => b.d - a.d);
    for (const { p } of order) {
      const b = p.b,
        // Rounded, so a fading-in bus reuses a few cached part sets instead of a new one every frame.
        s = Math.round(BUS_SCALE * (0.4 + 0.6 * clamp01(b.fade)) * 20) / 20,
        col = this.colour(b),
        stripe = b.track.stripeHex ?? null,
        paintOf: Record<BusPaint, string> = { body: col, skirt: SKIRT, stripe: stripe ?? col, glass: GLASS, roof: ROOF };
      // Project every part before painting any: a bus with a corner behind the camera is skipped whole, not drawn in pieces.
      const faces: BusFace[] = [];
      let ok = true;
      for (const part of busParts(s, !!stripe)) {
        const f = partFaces(partCorners(b.lon, b.lat, b.heading, part), part, b.heading, project, bearing);
        if (!f) {
          ok = false;
          break;
        }
        for (const x of f) faces.push(x);
      }
      if (!ok) continue;
      let top = Infinity;
      // A muted bus is blended toward the map rather than drawn at a lower opacity, which would show its far faces through the near ones.
      const muted = p.look.muted;
      g.globalAlpha = fadeAlpha(b.fade);
      for (const f of faces) {
        const xy = f.xy;
        g.beginPath();
        g.moveTo(xy[0]!, xy[1]!);
        for (let i = 2; i < xy.length; i += 2) g.lineTo(xy[i]!, xy[i + 1]!);
        for (let i = 1; i < xy.length; i += 2) top = Math.min(top, xy[i]!);
        g.closePath();
        g.fillStyle = shadeHex(muted ? mutedHex(paintOf[f.paint]) : paintOf[f.paint], f.shade);
        g.fill();
      }
      if (p.x >= -12 && p.y >= -12 && p.x <= W + 12 && p.y <= H + 12) items.push({ ...p, top });
    }
    g.globalAlpha = 1;
    const ms = performance.now() - t0,
      st = this.solidStats;
    st.frames++;
    st.buses = order.length;
    st.ms = ms;
    st.maxMs = Math.max(st.maxMs, ms);
    st.sumMs += ms;
  }
  /**
   * The route view's next bus: its road from the bus to the first stop ahead of it (`approachToMetres`, along its track's path), bold in
   * the approach colour, moving with the bus. The rest of the way to the selected stop is the scene's `nextBus` line, a map layer under
   * the route's stop dots (gl-scene.ts), as the native maps draw it; this part stops short of that first stop, so its dot stays clear.
   */
  private drawApproach(g: CanvasRenderingContext2D, { b, x, y }: Pt) {
    const to = b.track.approachToMetres,
      path = this.paths.get(b.id);
    if (to === undefined || b.s === null || !path || b.s >= to) return;
    const m = path.cumulativeMetres;
    let segment = 0;
    while (segment < m.length - 1 && m[segment + 1]! <= b.s) segment++;
    const camera = this.cameraKey();
    let cached = this.approachPath;
    if (!cached || cached.path !== path || cached.to !== to || cached.segment !== segment || cached.camera !== camera) {
      // The bus moves within this segment: only its link to the next vertex changes from frame to frame.
      const points: { x: number; y: number }[] = [];
      for (let i = segment + 1; i < m.length && m[i]! < to; i++) points.push(this.map.project([path.points[i]![0], path.points[i]![1]]));
      const end = pathPoint(path, to).at;
      points.push(this.map.project([end[0], end[1]]));
      cached = this.approachPath = { path, to, segment, camera, points };
    }
    // Stop short of the first stop ahead by its dot's radius, so the map's stop dot there is not covered.
    const pts = [{ x, y }, ...cached.points],
      out = shortenEnd(pts, STOP_DOT_R);
    if (out.length < 2) return;
    g.save();
    g.globalAlpha = fadeAlpha(b.fade);
    g.lineJoin = 'round';
    g.lineCap = 'butt';
    const line = new Path2D();
    line.moveTo(out[0]!.x, out[0]!.y);
    for (const p of out.slice(1)) line.lineTo(p.x, p.y);
    g.strokeStyle = '#fff';
    g.lineWidth = 9;
    g.stroke(line);
    g.strokeStyle = APPROACH_COLOUR;
    g.lineWidth = 6;
    g.stroke(line);
    g.restore();
    let from = pts[0]!;
    for (const to of [...pts.slice(1), ...this.nextBusPoints(camera)]) {
      this.pathSegs.push({ x0: from.x, y0: from.y, x1: to.x, y1: to.y, r: PATH_LABEL_R });
      from = to;
    }
  }
  /** The scene's `nextBus` line on screen under `camera` (projected once per camera), for the stop labels to keep clear of. */
  private nextBusPoints(camera: string): readonly { x: number; y: number }[] {
    const line = this.nextBusLine;
    if (!line) return [];
    if (this.nextBusProjected?.line !== line || this.nextBusProjected.camera !== camera)
      this.nextBusProjected = { line, camera, points: line.map(p => this.map.project([p[0], p[1]])) };
    return this.nextBusProjected.points;
  }
  /** The camera as one string: a projection cached under it is reused until any part of it changes. */
  private cameraKey(): string {
    const center = this.map.getCenter(),
      canvas = this.map.getCanvas(),
      padding = this.map.getPadding();
    return [
      center.lng,
      center.lat,
      this.map.getZoom(),
      this.map.getBearing(),
      this.map.getPitch(),
      canvas.clientWidth,
      canvas.clientHeight,
      padding.top,
      padding.right,
      padding.bottom,
      padding.left,
    ].join('/');
  }
  /** Place the pills and the chip around the next bus, draw the chip, and note when the stop labels' idea of them is out of date. */
  private drawFocus(g: CanvasRenderingContext2D, focus: Pt | undefined, width: number, height: number) {
    const seen = focus && focus.x >= 0 && focus.y >= 0 && focus.x <= width && focus.y <= height && focus.b.fade > 0 ? focus : undefined;
    let size: Size | null = null;
    if (seen && this.focusedLabel) {
      g.font = '700 13px "PingFang TC","Noto Sans CJK TC",sans-serif';
      if (this.chipW?.text !== this.focusedLabel) this.chipW = { text: this.focusedLabel, w: g.measureText(this.focusedLabel).width + 14 };
      size = { w: this.chipW.w, h: CHIP_H };
    }
    const placed = this.focusLayout?.(seen ? { x: seen.x, y: seen.y, lngLat: [seen.b.lon, seen.b.lat] } : null, size) ?? null;
    if (!seen) {
      this.focusBox = undefined;
      return;
    }
    let chip = placed;
    if (size && !chip) {
      const cx = Math.min(width - size.w / 2 - 4, Math.max(size.w / 2 + 4, seen.x));
      chip = { x0: cx - size.w / 2, y0: seen.y + CHIP_BELOW - CHIP_H / 2, x1: cx + size.w / 2, y1: seen.y + CHIP_BELOW + CHIP_H / 2 };
    }
    if (size && chip) this.drawFocusLabel(g, chip, seen.b.fade);
    const bus = squareAt(seen.x, seen.y, BUS_HALF),
      box =
        chip && size
          ? { x0: Math.min(bus.x0, chip.x0), y0: Math.min(bus.y0, chip.y0), x1: Math.max(bus.x1, chip.x1), y1: Math.max(bus.y1, chip.y1) }
          : bus;
    this.focusBox = box;
    if (!this.staleSent && !(this.reserve && contains(this.reserve, box))) {
      this.staleSent = true;
      this.onObstaclesStale?.();
    }
  }
  /** How far off the next bus is, in a chip beside it. */
  private drawFocusLabel(g: CanvasRenderingContext2D, r: Rect, fade: number) {
    g.save();
    g.font = '700 13px "PingFang TC","Noto Sans CJK TC",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.globalAlpha = fadeAlpha(fade);
    g.fillStyle = APPROACH_COLOUR;
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 11);
    g.stroke();
    g.fill();
    g.fillStyle = '#fff';
    g.fillText(this.focusedLabel, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2 + 0.5);
    g.restore();
  }
  private drawRectangle(
    g: CanvasRenderingContext2D,
    { b, look, x, y }: Pt,
    width: number,
    height: number,
    scale: number,
    alpha: number,
    focused = false,
  ) {
    if (x < -20 || y < -20 || x > width + 20 || y > height + 20 || b.fade <= 0) return;
    g.save();
    g.translate(x, y);
    g.rotate(((b.heading - this.map.getBearing()) * Math.PI) / 180);
    g.scale(scale, scale);
    g.globalAlpha = fadeAlpha(b.fade) * alpha;
    const halfW = focused ? 7 : 5,
      halfH = focused ? 13 : 10;
    if (focused) {
      g.strokeStyle = APPROACH_COLOUR;
      g.lineWidth = 3;
      g.strokeRect(-halfW - 2, -halfH - 2, (halfW + 2) * 2, (halfH + 2) * 2);
    }
    g.fillStyle = focused ? look.colorHex : this.colour(b);
    g.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    g.strokeStyle = '#fff';
    g.lineWidth = 1.5;
    g.strokeRect(-halfW, -halfH, halfW * 2, halfH * 2);
    // A short windshield line marks the front of the bus.
    g.fillStyle = '#fff';
    g.fillRect(-halfW + 2, -halfH + 3, (halfW - 2) * 2, 2);
    g.restore();
  }
  /** The countdown badges over their signal heads, placed as the `sig-cd` map layer places them (anchored at the bottom, offset up). */
  private drawBadges(g: CanvasRenderingContext2D, W: number, H: number) {
    const src = this.badges;
    if (!src) return;
    for (const b of src.list()) {
      const img = src.image(b.key);
      if (!img) continue;
      const q = this.map.project([b.lon, b.lat]),
        w = img.width / HEAD_IMAGE_SCALE,
        h = img.height / HEAD_IMAGE_SCALE,
        [ox, oy] = b.tall ? CD_OFFSET_TALL : CD_OFFSET,
        x = q.x + ox! - w / 2,
        y = q.y + oy! - h;
      if (x > W || y > H || x + w < 0 || y + h < 0) continue;
      g.drawImage(img, x, y, w, h);
    }
    g.globalAlpha = 1;
  }
  /**
   * The low-power ride's buses (docs/low-power-ride-design.md): each a flat footprint on the road, in perspective, with its windscreen
   * marked; passed buses smaller and fainter, as in the route view. Level of detail: a bus far from the followed one, or too small on
   * screen to read as a shape, is a dot. Drawn passed first, then ahead, the followed bus last, so it is never covered.
   */
  private drawFlat(g: CanvasRenderingContext2D, pts: Pt[], W: number, H: number, project: ProjectAlt, z: number) {
    const p = this.profile,
      ride = pts.find(q => q.b.id === this.rideVehicle)?.b,
      rank = (q: Pt) => (q.b.id === this.rideVehicle ? 2 : q.look.passed ? 0 : 1),
      order = [...pts].sort((a, b) => rank(a) - rank(b)),
      out: [number, number, number] = [0, 0, 0],
      r = dotRadius(z),
      xy: number[] = [];
    const ring = (corners: [number, number][]) => {
      xy.length = 0;
      for (const [lon, lat] of corners) {
        if (!project(lon, lat, 0, out)) return false;
        xy.push(out[0], out[1]);
      }
      return true;
    };
    const path = () => {
      g.beginPath();
      g.moveTo(xy[0]!, xy[1]!);
      for (let i = 2; i < xy.length; i += 2) g.lineTo(xy[i]!, xy[i + 1]!);
      g.closePath();
    };
    g.lineJoin = 'round';
    for (const q of order) {
      const b = q.b;
      if (q.x < -40 || q.y < -40 || q.x > W + 40 || q.y > H + 40 || b.fade <= 0) continue;
      const followed = b.id === this.rideVehicle,
        passed = !followed && q.look.passed,
        col = this.colour(b);
      g.globalAlpha = fadeAlpha(b.fade) * (followed ? 1 : passed ? PASSED_ALPHA : AHEAD_ALPHA);
      const farM = ride && !followed ? Math.hypot((b.lon - ride.lon) * 101_000, (b.lat - ride.lat) * 111_000) : 0;
      const s = BUS_SCALE * (passed ? PASSED_SCALE : 1) * (Math.round((0.4 + 0.6 * clamp01(b.fade)) * 20) / 20),
        fp = farM > p.farBusM ? null : busFootprint(b.lon, b.lat, b.heading, s);
      const shape = fp && ring(fp.body) && Math.hypot(xy[2]! - xy[0]!, xy[3]! - xy[1]!) >= p.minBusPx;
      g.fillStyle = col;
      g.strokeStyle = '#fff';
      if (!shape || !fp) {
        // far away or a few pixels long: a dot carries as much
        g.lineWidth = 1.25;
        g.beginPath();
        g.arc(q.x, q.y, r, 0, TAU);
        g.fill();
        g.stroke();
        continue;
      }
      path();
      g.fill();
      g.lineWidth = followed ? 2 : 1.5;
      g.stroke();
      if (ring(fp.front)) {
        path();
        g.fillStyle = 'rgba(255,255,255,0.9)';
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }
  /** How long a ride waits between steps: a still Smart Follow scene until its next visible motion (`next`), else the profile's step. */
  private rideWait(): number {
    return !this.map.isMoving()
      ? this.next
      : rideStepMs(this.profile, COARSE_POINTER) - 4; /* a display frame a little early is not skipped */
  }
  /** One animation frame. Returns whether to keep animating (false once nothing is on the map: the next push wakes it). */
  private frame(ts: number): boolean {
    const z = this.map.getZoom(),
      m = busMode(z, this.fleet, this.overlayOff && !this.rectangles);
    this.lodNow = m.far;
    if (!m.show) {
      if (this.shown) this.clear();
      this.counts = { drawn: 0, inView: 0 };
      return false;
    } // citywide: a bus is under a pixel, not worth the work; zoomend wakes the loop again
    // Hand the fleet over before the cadence check: a screen-space dot must not outlive the band that owns it, or `?nooverlay`.
    if (this.syncOverlay(m.overlay)) this.last = 0; // a mode change draws now, not on the next tick
    // One style at every zoom; only the cadence changes with distance, because a bus farther out moves fewer pixels per second. The far
    // interval comes from the zoom (how far a fast bus travels on screen), so the boundary at `busMidZoom` is a small step, not 12 fps -> 1.
    const near = !m.far,
      wait = this.riding ? this.rideWait() : near ? (m.overlay ? OVERLAY_MS : FRAME_MS) : dotInterval(z, this.map.getCenter().lat);
    this.next = wait;
    if (ts - this.last < wait) {
      // Between steps: a camera move is drawn from the map's paint (`onMapPaint`); here only a change to what is drawn redraws.
      if (this.camMoved) return true; // the map has yet to paint the new camera: the dots wait for it, and are redrawn then
      if (this.overlayOn && this.lastBuses && this.camDirty) this.drawOverlay(this.lastBuses, z, near);
      this.camDirty = false;
      return true;
    }
    this.camDirty = false;
    this.last = ts;
    const now = this.now(),
      drawn = this.fakeN && !this.rectangles ? this.fakeFleet(now) : this.motion.step(now).map(busOf);
    this.probe.buses = drawn.length;
    this.counts = { drawn: drawn.length, inView: this.fakeN ? drawn.length : this.trackCount };
    if (!drawn.length && m.overlay && this.riding) {
      // Keep the countdowns current and look for the bus reappearing, even when the canvas is empty.
      this.shown = true;
      this.lastBuses = drawn;
      this.counts = { drawn: 0, inView: 0 };
      if (!this.camMoved) this.drawOverlay(drawn, this.map.getZoom(), near, true);
      return true;
    }
    if (!drawn.length) {
      this.clear();
      return false; // the next push wakes the loop
    }
    this.shown = true;
    this.lastBuses = drawn;
    // A camera the map has yet to paint: these buses are drawn from that paint (`onMapPaint`), so the canvas does not run a frame ahead.
    if (m.overlay) {
      if (!this.camMoved) this.drawOverlay(drawn, this.map.getZoom(), near, true);
    } else {
      this.showMapLayers(true);
      this.set(
        'bus-pt',
        drawn.map(b => this.point(b)),
      );
    }
    if (!this.rectangles) this.slow(drawn, near);
    return true;
  }
  /** The data-driven part: GPS reports (and the trail through them), and route labels when the map draws them (`?nooverlay`). Both change when data arrives, not per frame. */
  private slow(drawn: readonly Bus[], near: boolean) {
    if (!near) {
      this.clearSlow();
      return;
    } // a report dot and a label are both under a pixel out there
    // On the canvas the reports are drawn with the buses, so the map is never touched between camera moves.
    if (this.overlayOn) {
      if (this.fixShown) {
        this.set('bus-fix', []);
        this.set('bus-trail', []);
        this.fixShown = false;
      }
      if (this.labelsShown) {
        this.set('bus-label', []);
        this.labelsShown = false;
      }
      return;
    }
    if (!this.slowDirty && this.fixShown) return;
    this.slowDirty = false;
    const now = this.now();
    this.set(
      'bus-fix',
      this.trails.flatMap(t =>
        t.pts.map(
          p =>
            ({
              type: 'Feature',
              properties: { col: t.col, age: (now - p.atEpochMs) / 1000, last: p.newest },
              geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
            }) as GeoJSON.Feature,
        ),
      ),
    );
    this.fixShown = true;
    // The trail runs through the reports and ends on the bus itself, so the last ping and the predicted dot are one path.
    const head = new Map<string, Bus>(drawn.map(b => [b.id, b]));
    this.set(
      'bus-trail',
      this.trails
        .map(t => {
          const coords: [number, number][] = t.pts.map(p => [p.lon, p.lat]),
            b = head.get(t.veh);
          if (b) coords.push([b.lon, b.lat]);
          return { type: 'Feature', properties: { col: t.col }, geometry: { type: 'LineString', coordinates: coords } } as GeoJSON.Feature;
        })
        .filter(f => (f.geometry as GeoJSON.LineString).coordinates.length > 1),
    );
    this.set(
      'bus-label',
      drawn.map(
        b =>
          ({
            type: 'Feature',
            properties: { name: this.labelOf(b), prio: this.ageOf(b), op: fadeAlpha(b.fade) },
            geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
          }) as GeoJSON.Feature,
      ),
    );
    this.labelsShown = true;
  }
  /** How long ago a bus last reported (s): newer buses keep their labels when two collide. Unknown (no report time sent): 0. */
  private ageOf(b: Bus): number {
    const at = b.track.lastReportEpochMs;
    return at === undefined ? 0 : (this.now() - at) / 1000;
  }
  private clearSlow() {
    if (this.fixShown) {
      this.set('bus-fix', []);
      this.set('bus-trail', []);
      this.fixShown = false;
    }
    if (this.labelsShown) {
      this.set('bus-label', []);
      this.labelsShown = false;
    }
  }
}
