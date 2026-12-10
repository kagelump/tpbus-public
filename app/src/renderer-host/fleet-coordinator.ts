// The fleet coordinator (step 3.2b), moved out of the native map host (renderer-host/renderer-map-host.ts) as it was: the push cadence (at most one push a second,
// a 10 s resend, a wake when the camera settles), the sheet-motion hold, the ride's poll and the pass timer, feeding the shared
// FleetView's tracks to the renderer through its host. What each push sends is presentation/fleet-channel.ts. The host is the
// native map host (a narrow interface here); the device clock and the dev-build flag come in as deps, since renderer-host/ reads neither.
// It reads `document.hidden` and uses the window's timers: the page's own visibility, as the host does.
import type { PathGeometrySource, PathRef, VehicleTrack } from '../renderer-api';
import type { DrawnBus, FleetView } from '../core/prediction/contract';
import type { VehicleKey } from '../core/prediction/types';
import type { Livery } from '../core/buscolor';
import type { RideProfile } from '../core/ride-power';
import type { RiderJourneyMode } from '../core/journey-position';
import { simplifyLine } from '../core/line-simplify';
import {
  busLook,
  fleetShows,
  motionKnots,
  nextBusStart,
  passDelayMs,
  pathGeometry,
  pathTrack,
  pointTrack,
  REPORTS_MAX_BUSES,
  sampleBus,
  trackDetail,
  trackTimes,
  type FleetScreen,
} from '../presentation/fleet-channel';

const FLEET_PUSH_MIN_GAP_MS = 1000;
const FLEET_RESEND_MS = 10_000;
/** Longest a sheet motion holds the fleet's pushes (NativeFleetCoordinator.hold): an open settles in 520 ms. */
const FLEET_HOLD_MAX_MS = 900;
const NATIVE_SMART_POLL_MS = 350;
/** `displayPosition` samples the view again when its last sample is older than this. */
const DRAWN_FRESH_MS = 2000;

/** What the coordinators are handed besides their host. */
export interface CoordinatorDeps {
  /** The device clock the renderer's epochs are on (perf-clock's realNow: the real one even when perf scenarios pin `Date.now`). */
  deviceNow: () => number;
  /** A dev build: each track carries its bus's last report time (a debug native shows its age). */
  dev: boolean;
  /** The renderer draws the web map's bus detail (`RendererCapabilities.vehicleDetail`): each track carries its livery and reports. */
  detail?: () => boolean;
}

/** The part of the map host the fleet coordinator drives. */
export interface FleetHost {
  pushFleetTracks(tracks: readonly VehicleTrack[]): void;
  /** `kick`: draw the buses again now (a gesture's end, a resumed ride), not at the backend's next scheduled step. */
  fleetKicked?(): void;
  pathRefFor(shapeKey: string, geom: PathGeometrySource | (() => PathGeometrySource)): PathRef | null;
  setNextBusLine(points: readonly (readonly [number, number])[] | null): void;
  setJourneyPresentation(mode: RiderJourneyMode, trackedBusAvailable: boolean): void;
  setPowerAndVisibility(lowPower: boolean, obscured: boolean): void;
  syncProfile(): void;
}

/** Low-frequency fleet coordinator feeding shared FleetView tracks into TPBusRenderer. */
export class NativeFleetCoordinator {
  private view: FleetView | null = null;
  private labelOf: (routeId: string) => string = r => r;
  private liveryOf: (routeId: string) => Livery | null = () => null;
  private pushTimer = 0;
  private resendTimer = 0;
  private rideTimer = 0;
  private rideKick = 0;
  /** Pushes again once the next bus is expected to pass the start of its `nextBus` line, so the line never trails behind it. */
  private passTimer = 0;
  private lastPush = 0;
  private lastDrawn = new Map<VehicleKey, DrawnBus>();
  /** When `lastDrawn` was sampled (performance.now). */
  private lastDrawnAt = -Infinity;
  private focusedVehicle: VehicleKey | undefined;
  private focusedLabel = '';
  private rideVehicle: VehicleKey | null = null;
  private obscured = false;
  private rideCovered = false;
  private lowPower = false;
  private solid = true;
  private selectedLoc: string | null = null;
  private direction: string | undefined;
  private passedS: number | undefined;
  /** The route view's next bus's road to the selected stop (bus-layer.ts `Approach`): its shape and the stop's metres along it. */
  private approach: { shape: NonNullable<ReturnType<FleetView['shapeFor']>>; stopS: number } | undefined;
  /** Where the `nextBus` line last sent starts (the first stop ahead of the bus), or undefined when none is drawn. */
  private nextBusFrom: number | undefined;
  /** Stable shape key per predictor shape object (the predictor caches shapes per pattern; road-shape loads make new objects). */
  private shapeKeys = new WeakMap<object, string>();
  private shapeSeq = 0;
  onRideFrame: ((bus: DrawnBus | null) => DrawnBus | null | void) | null = null;

  constructor(
    private host: FleetHost,
    private deps: CoordinatorDeps,
  ) {}

  attach(
    view: FleetView,
    labelOf: (routeId: string) => string,
    _fleet = false,
    liveryOf: (routeId: string) => Livery | null = () => null,
    _routeScope = false,
  ): void {
    this.view = view;
    if (this.rideVehicle) view.pin(this.rideVehicle); // a new view during a ride keeps the ridden bus too
    this.labelOf = labelOf;
    this.liveryOf = liveryOf;
    // A new view starts unfiltered, as GL's BusLayer did when it read the FleetView: a route's direction filter or focused bus must not
    // outlive the screen that set it (re-shoot: 35 buses fell to 1 on returning home after a ride).
    this.direction = undefined;
    this.passedS = undefined;
    this.focusedVehicle = undefined;
    this.focusedLabel = '';
    this.approach = undefined;
    this.setNextBusFrom(undefined);
    this.wake();
    if (!this.resendTimer) {
      this.resendTimer = window.setInterval(() => {
        if (!document.hidden && !this.isHidden) this.wake();
      }, FLEET_RESEND_MS);
    }
  }

  detach(): void {
    this.clearTimers();
    this.view?.dispose();
    this.view = null;
    this.lastDrawn.clear();
    this.focusedVehicle = undefined;
    this.focusedLabel = '';
    this.rideVehicle = null;
    this.approach = undefined;
    this.setNextBusFrom(undefined);
    this.host.pushFleetTracks([]);
  }

  /**
   * The camera came to rest: the buses in view may have changed (a zoom out brings in buses the last push left out as off screen), so
   * scope them again and push now, rather than at the next data or the 10 s resend.
   */
  cameraSettled(): void {
    if (this.rideVehicle) return; // the ride's scope is its route, not the view
    this.view?.invalidateScope();
    this.wake();
  }

  /**
   * While the sheet moves (a stop opening or closing, a drag), pushes wait: one is a 20–35 ms task on a phone, plus a fleet apply on the
   * native main thread, both in the motion's frames (device log, 2026-12-02). Buses keep moving on the tracks already sent (30 s of knots).
   * A push asked for meanwhile goes when the motion ends, or after FLEET_HOLD_MAX_MS.
   */
  private held = false;
  private wakeHeld = false;
  private holdTimer = 0;
  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    clearTimeout(this.holdTimer);
    this.holdTimer = on ? window.setTimeout(() => this.hold(false), FLEET_HOLD_MAX_MS) : 0;
    if (!on && this.wakeHeld) {
      this.wakeHeld = false;
      this.wake();
    }
  }

  wake(): void {
    if (!this.view || document.hidden || this.isHidden) return;
    if (this.held) {
      this.wakeHeld = true;
      return;
    }
    const elapsed = this.deps.deviceNow() - this.lastPush;
    if (elapsed >= FLEET_PUSH_MIN_GAP_MS) {
      this.pushNow();
    } else if (!this.pushTimer) {
      this.pushTimer = window.setTimeout(() => {
        this.pushTimer = 0;
        if (this.held)
          this.wakeHeld = true; // a push timed before a sheet started moving waits for it too
        else this.pushNow();
      }, FLEET_PUSH_MIN_GAP_MS - elapsed);
    }
  }

  kick(): void {
    this.host.fleetKicked?.(); // a backend drawing on the page (GL) steps its buses now, out of a ride's idle sleep
    this.wake();
    if (this.rideVehicle) this.tickRide();
  }

  setSolid(on: boolean): void {
    this.solid = on;
    this.host.syncProfile();
  }

  get solidEnabled(): boolean {
    return this.solid;
  }

  setSelected(locationId: string | null, _ci: number): void {
    if (locationId === this.selectedLoc) return;
    this.selectedLoc = locationId;
    this.wake();
  }

  showDirection(pattern: string | undefined, stopS?: number): void {
    if (this.direction === pattern && this.passedS === stopS) return;
    this.direction = pattern;
    this.passedS = stopS;
    this.wake();
  }

  focusVehicle(
    vehicle: VehicleKey | undefined,
    approach?: { shape: NonNullable<ReturnType<FleetView['shapeFor']>>; stopS: number },
    label = '',
  ): void {
    if (vehicle !== this.focusedVehicle || approach?.shape !== this.approach?.shape || approach?.stopS !== this.approach?.stopS)
      this.setNextBusFrom(undefined);
    this.focusedVehicle = vehicle;
    this.focusedLabel = label;
    this.approach = vehicle ? approach : undefined;
    this.wake();
  }

  /**
   * The route view's next bus, drawn bold from the bus to the selected stop as the web map drew it (bus-layer.ts drawApproach). The map
   * draws the road from the first stop ahead of the bus (a line sent again only when the bus passes a stop); the backend draws the rest,
   * from the bus to there, as the bus moves (`approachToMetres`). Undefined when there is no such bus, or it is riding, or past the stop.
   */
  private nextBusStart(b: DrawnBus): number | undefined {
    return nextBusStart(b, this.approach, {
      rideVehicle: this.rideVehicle,
      focusedVehicle: this.focusedVehicle,
      direction: this.direction,
    });
  }

  private setNextBusFrom(from: number | undefined): void {
    if (from === this.nextBusFrom) return;
    this.nextBusFrom = from;
    const a = this.approach;
    const line = from !== undefined && a && from < a.stopS ? a.shape.lineBetween(from, a.stopS) : [];
    this.host.setNextBusLine(line.length >= 2 ? simplifyLine(line) : null);
  }

  setRide(vehicle: VehicleKey | null): void {
    this.rideVehicle = vehicle;
    this.view?.pin(vehicle); // the ridden bus is never hidden for its silence
    if (this.rideTimer) {
      clearInterval(this.rideTimer);
      this.rideTimer = 0;
    }
    if (this.rideKick) {
      clearTimeout(this.rideKick);
      this.rideKick = 0;
    }
    this.host.setJourneyPresentation(vehicle ? 'remoteFollow' : 'browsing', !!vehicle);
    if (vehicle) {
      // The first step on the next turn, not inside this call: the follow view sets the rest of the ride up after it (the sheet's drop to
      // peek, the banner's band), and a step now would fit the camera before that, for the sheet's own camera to replace.
      this.rideTimer = window.setInterval(() => this.tickRide(), NATIVE_SMART_POLL_MS);
      this.rideKick = window.setTimeout(() => ((this.rideKick = 0), this.tickRide()), 0);
    }
    this.wake();
  }

  setRideProfile(p: RideProfile): void {
    this.lowPower = p.lowPower;
    this.host.setPowerAndVisibility(this.lowPower, this.isHidden);
  }

  setObscured(v: boolean): void {
    this.obscured = v;
    this.host.setPowerAndVisibility(this.lowPower, this.isHidden);
    if (!this.isHidden) this.wake();
  }

  setRideCovered(v: boolean): void {
    this.rideCovered = v;
    this.host.setPowerAndVisibility(this.lowPower, this.isHidden);
    if (!this.isHidden) this.wake();
  }

  refreshLabels(): void {
    this.wake();
  }

  /**
   * Where a bus is shown now: null while the map is covered, for a bus faded out, and (outside a route's direction, where the next-bus
   * pick reads a bus on the earlier leg) for one the map does not show. Sampled again when the last sample is older than 2 s, as the GL
   * bus layer's own answer was before the GL map drew the tracks.
   */
  displayPosition(vehicle: VehicleKey): { lat: number; lon: number; s: number | null } | null {
    if (!this.view || this.isHidden) return null;
    if (performance.now() - this.lastDrawnAt > DRAWN_FRESH_MS) this.noteDrawn(this.view.frame(Date.now()));
    const b = this.lastDrawn.get(vehicle);
    if (!b || b.fade <= 0 || (!this.direction && !fleetShows(b, this.screen()))) return null;
    return { lat: b.displayLat, lon: b.displayLon, s: b.displayS };
  }

  private screen(): FleetScreen {
    return {
      selectedLoc: this.selectedLoc,
      direction: this.direction,
      focusedVehicle: this.focusedVehicle,
      focusedLabel: this.focusedLabel,
      rideVehicle: this.rideVehicle,
      sides: this.view?.approachingSides ?? null,
      passedS: this.passedS,
      labelOf: this.labelOf,
      liveryOf: this.liveryOf,
    };
  }

  private noteDrawn(drawn: readonly DrawnBus[]): void {
    this.lastDrawn.clear();
    for (const b of drawn) this.lastDrawn.set(b.vehicle, b);
    this.lastDrawnAt = performance.now();
  }

  labelObstacles(): { rects: never[]; segs: never[] } {
    return { rects: [], segs: [] };
  }

  private get isHidden(): boolean {
    return this.obscured || this.rideCovered;
  }

  private clearTimers(): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    if (this.resendTimer) clearInterval(this.resendTimer);
    if (this.rideTimer) clearInterval(this.rideTimer);
    if (this.rideKick) clearTimeout(this.rideKick);
    if (this.passTimer) clearTimeout(this.passTimer);
    clearTimeout(this.holdTimer);
    this.passTimer = 0;
    this.holdTimer = 0;
    this.held = this.wakeHeld = false;
    this.pushTimer = 0;
    this.resendTimer = 0;
    this.rideTimer = 0;
    this.rideKick = 0;
  }

  private tickRide(): void {
    if (!this.rideVehicle || !this.view || !this.onRideFrame || document.hidden || this.isHidden) return;
    const all = this.view.frame(Date.now());
    this.noteDrawn(all);
    const bus = all.find(b => b.vehicle === this.rideVehicle) ?? null;
    this.onRideFrame(bus);
  }

  private pushNow(): void {
    if (!this.view || this.isHidden) return;
    const now = Date.now();
    const real = this.deps.deviceNow();
    this.lastPush = real;
    const drawn = this.view.frame(now);
    this.noteDrawn(drawn);

    const tracks: VehicleTrack[] = [];
    let nextBusFrom: number | undefined;
    const screen = this.screen();
    const shown = drawn.filter(b => fleetShows(b, screen));
    const detail = !!this.deps.detail?.(),
      reports = detail && shown.length <= REPORTS_MAX_BUSES;
    for (const b of shown) {
      // Dev builds only: a debug native shows the age beside each bus (the field costs bytes on every push otherwise).
      const times = trackTimes(b, real, this.deps.dev, b.vehicle === this.rideVehicle);
      if (!times) continue; // past its hide limit
      const look = busLook(b, screen);
      const extra = detail ? trackDetail(b, look, screen, reports ? this.view.dots(b.vehicle) : null, real) : null;
      const approachTo = look.isFocused ? this.nextBusStart(b) : undefined;
      if (approachTo !== undefined) nextBusFrom = approachTo;

      const shape = b.pattern ? this.view.shapeFor(b.pattern) : null;
      if (shape && b.pattern && b.s !== null) {
        const track = sampleBus(b, t => this.view!.along(b.vehicle, t), now);
        const sampled = track?.sampled;
        if (approachTo !== undefined && track) {
          const delay = passDelayMs(track.raw, approachTo);
          if (this.passTimer) clearTimeout(this.passTimer);
          this.passTimer = delay !== null ? window.setTimeout(() => ((this.passTimer = 0), this.wake()), delay) : 0;
        }
        if (sampled && sampled.t.length > 0) {
          let shapeKey = this.shapeKeys.get(shape);
          if (!shapeKey) {
            shapeKey = `${b.pattern}@${++this.shapeSeq}`;
            this.shapeKeys.set(shape, shapeKey);
          }
          // One immutable path per shape: geometry is built once, when the shape is first seen (review P1: path identity churn).
          const pathRef = this.host.pathRefFor(shapeKey, () => pathGeometry(shape));
          if (pathRef) {
            const track = pathTrack(b, look, screen, times, { pathRef, knots: motionKnots(sampled, real), approachTo });
            tracks.push(extra ? { ...track, ...extra } : track);
            continue;
          }
        }
      }

      // Off-route / unmatched vehicle: rendered via pointPosition, never silently dropped
      const track = pointTrack(b, look, screen, times);
      tracks.push(extra ? { ...track, ...extra } : track);
    }

    this.setNextBusFrom(nextBusFrom);
    this.host.pushFleetTracks(tracks);
  }
}
