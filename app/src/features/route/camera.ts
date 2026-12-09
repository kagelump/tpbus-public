// features/route/camera: the route screen's camera state (Phase 2 step 2.5, the camera cluster). It owns the frame flags the chrome reads
// (`truncated`: the whole-route frame left stops out and offers frame-all; `partial`: the chosen frame cannot show every stop at the
// minimum zoom), the arrival camera's bus-keyed refit (which bus it last framed, when, and the deferred retry), the detent the camera was
// last fitted for, and the guards that keep a late programmatic Stop or layout moveend from reading as a user pan.
//
// Moved from main.ts without changing what runs when (recorded in the plan row). The plan builders (arrivalCameraPlan, routeCameraPlan),
// the caption, the recenter button, the route chrome and recenterRoute stay in bootstrap.ts and come in through `RouteCameraDeps`, as does
// routeMap: bootstrap.ts's mutable copy of core/route-map, so the browser flows' fault injection still reaches it.

import type { Cancel, Scheduler } from '../../ports';
import type { CameraSnapshot, Detent, RouteFrame } from '../../core/navigation';
import type { RouteDetail } from '../../core/route-detail';
import type { RouteFocusBand, RouteViewport } from '../../core/route-map';
import type * as RouteMapCore from '../../core/route-map';
import { routeSync, type RouteSyncResult } from '../../core/route-sync';
import type { NextBusResult } from '../../core/prediction/contract';
import { tr, type Lang } from '../../core/i18n';
import type { RouteCameraPlan, RouteFitState } from './model';
import { ROUTE_LIST_IDLE_MS } from './arrivals';
import { sceneFit, type CameraDirector, type CameraIntentSource } from '../../presentation/camera-director';

/** Later changes of the framed bus wait at least this long after the last fit, so two bunched buses trading places cannot pump the camera. */
export const ARRIVAL_REFIT_MS = 5000;

/** The arrival camera for the selected stop: its camera, the bus it frames ('' = the whole route, no bus) and the next-bus result. */
export interface ArrivalCameraPlan {
  camera: CameraSnapshot;
  key: string;
  result: NextBusResult | null | undefined;
  fitState: RouteFitState;
}

/** Compare a moveend camera with the app-owned target so our own route fits never become a user gesture. */
export function sameCameraValue(a: CameraSnapshot, b: CameraSnapshot): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) < 2e-4 &&
    Math.abs(a.center[1] - b.center[1]) < 2e-4 &&
    Math.abs(a.zoom - b.zoom) < 1e-5 &&
    Math.abs(a.pitch - b.pitch) < 1e-5 &&
    Math.abs(a.bearing - b.bearing) < 1e-5
  );
}
/** Looser comparison for a late Stop-camera moveend; it still recognizes only the captured stop scene. */
export function nearRestoreCamera(a: CameraSnapshot, b: CameraSnapshot): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) < 2e-3 &&
    Math.abs(a.center[1] - b.center[1]) < 2e-3 &&
    Math.abs(a.zoom - b.zoom) < 2e-3 &&
    Math.abs(a.pitch - b.pitch) < 0.25 &&
    Math.abs(a.bearing - b.bearing) < 0.25
  );
}

export interface RouteCameraDeps {
  /** The route frame (bootstrap.ts's `route`, the router's mirror), or null. Read again after every write, as bootstrap.ts read `route`. */
  frame(): RouteFrame | null;
  /** The route screen is the mounted one (router.mounted === 'route'). */
  mounted(): boolean;
  /** The router's epoch: bumped by every show, so a fit belongs to one mount. */
  epoch(): number;
  /** A ride owns the camera. */
  riding(): boolean;
  /** The card → route entry motion is still running (cardRouteMotionEpoch !== null). */
  cardMotion(): boolean;
  /** A route-map gesture or a sheet drag is in progress. */
  inputActive(): boolean;
  /** The list was scrolled or touched within the idle window. */
  listBusy(): boolean;
  /** The sheet is settling to a detent. */
  settling(): boolean;
  /** The static index is loaded. */
  hasIndex(): boolean;
  /** The route's detail in the current language, or null when the index has no such route. */
  detail(frame: RouteFrame): RouteDetail | null;
  /** The map has a drawable route. */
  drawable(): boolean;
  /** The sheet's live detent. */
  detent(): Detent;
  arrivalPlan(frame: RouteFrame, detail: RouteDetail, detent: Detent): ArrivalCameraPlan | null;
  /** Show the stop's pill if it fits in the camera about to be applied. */
  showArrivalFocus(frame: RouteFrame, detail: RouteDetail, camera: CameraSnapshot, detent: Detent): void;
  /** The frame's context stop in its direction, if any (routeContextMatch(...).occurrence). */
  contextOccurrence(frame: RouteFrame, detail: RouteDetail): number | null;
  /** routeCameraPlan for the frame's direction and camera. */
  routePlan(
    detail: RouteDetail,
    frame: RouteFrame,
    contextOccurrence: number | null,
    detent: Detent,
    forceWhole: boolean,
    selectedOccurrence: number | null,
  ): RouteCameraPlan;
  /** Whether the frame's focus stop (selected, else context) fits in `camera` at `detent`. */
  focusVisible(camera: CameraSnapshot, detail: RouteDetail, frame: RouteFrame, contextOccurrence: number | null, detent: Detent): boolean;
  setFocusVisible(visible: boolean): void;
  viewport(detent: Detent): RouteViewport;
  band(detent: Detent): RouteFocusBand;
  viewportKey(): string;
  routeMap: Pick<typeof RouteMapCore, 'ROUTE_FIT_DURATION_MS' | 'ROUTE_MIN_USABLE_BAND_PX' | 'focusRouteCamera' | 'routeUsableBandHeight'>;
  replace(frame: RouteFrame): void;
  patch(update: (frame: RouteFrame) => RouteFrame): void;
  /** bootstrap.ts's installRouteSync (it ends the arrival camera when the new state drops it). */
  install(result: RouteSyncResult): void;
  liveCamera(): CameraSnapshot;
  /** The camera director: each fit is a scene `fit` from the live camera (step 3.5c); `stop('scene')` cancels one. */
  camera: Pick<CameraDirector, 'request' | 'stop'>;
  updateCaption(): void;
  updateRecenter(): void;
  partialText(): string;
  /** The live region's current text. */
  announcement(): string;
  announce(text: string): void;
  lang(): Lang;
  log(event: string, data: Record<string, unknown>): void;
  scheduler: Scheduler;
  /** A monotonic clock (performance.now()), for the refit wait and the guards. */
  now(): number;
}

export class RouteCameraController {
  /** The current whole-route frame omitted stops over 25 km and can offer the explicit frame-all chip. */
  truncated = false;
  /** The current selected frame cannot show every stop at min zoom; distinct from the >25 km prefix chip. */
  partial = false;
  /** The detent the camera was last fitted for; a settled sheet at another detent reframes. */
  detent: Detent | null = null;
  /** Bookkeeping for the automatic arrival camera of the current route frame: which bus it last framed ('' = whole route) and when. */
  arrivalFit: { epoch: number; key: string; at: number } | null = null;
  /** A layout refit asked for while the camera could not move yet; the deferred retry still refits for it. */
  layoutPending = false;
  /** Ignore map moveend callbacks caused by a programmatic route layout/resize camera change (read only by the debug hook). */
  layoutGuardUntil = 0;
  /** Pre-restore Stop cameras whose late programmatic moveend must not overwrite a restored Route frame. */
  restoreStopCameras: CameraSnapshot[] = [];
  restoreGuardUntil = 0;
  private fitTimer: Cancel | undefined;

  constructor(private readonly deps: RouteCameraDeps) {}

  /** Cancel the deferred arrival refit and any layout refit it carried. */
  cancelPendingFit(): void {
    this.clearTimer();
    this.layoutPending = false;
  }
  /** Leave route mode: no fit is remembered and no frame flag stays up. */
  forgetFit(): void {
    this.clearTimer();
    this.arrivalFit = null;
    this.layoutPending = false;
  }
  /** The frame is gone or undrawable: neither flag can stay up. */
  clearFlags(): void {
    this.partial = false;
    this.truncated = false;
  }

  setPartial(next: boolean, announceNow = false, announceChange = true): void {
    const d = this.deps,
      frame = d.frame();
    const allowed = next && d.mounted() && d.drawable() && (!frame || frame.follow !== 'user');
    const changed = this.partial !== allowed;
    this.partial = allowed;
    d.updateCaption();
    if (allowed && (announceNow || (changed && announceChange))) d.announce(d.partialText());
    else if (!allowed) {
      // Clear a stale partial-frame announcement whenever the frame is not partial, not only when the flag flips: updateRouteCaption can
      // reset the flag first (a pan to manual follow, or since 1.5b the new frame's follow mode while a route is entered).
      const live = d.announcement();
      if (live.includes(d.partialText()) || /最小縮放|Minimum zoom/.test(live)) d.announce('');
    }
  }

  /** Back from a stop: remember the Stop cameras a late moveend may still report, for one fit duration and a margin. */
  armRestoreGuard(cameras: CameraSnapshot[]): void {
    this.restoreStopCameras = cameras;
    this.restoreGuardUntil = this.deps.now() + this.deps.routeMap.ROUTE_FIT_DURATION_MS + 600;
  }
  /** A programmatic moveend that is the captured Stop scene arriving late, not the route's own camera. */
  staleStopCamera(current: CameraSnapshot): boolean {
    return this.deps.now() < this.restoreGuardUntil && this.restoreStopCameras.some(cam => nearRestoreCamera(current, cam));
  }

  arrivalActive(frame: RouteFrame | null): frame is RouteFrame {
    if (this.deps.riding()) return false; // the ride owns the camera
    return (
      this.deps.mounted() && frame?.cameraIntent === 'arrival' && frame.follow === 'auto' && !frame.wholeRouteFrame && !frame.selectedFocus
    );
  }
  noteArrivalFit(plan: ArrivalCameraPlan, cause: string): void {
    const epoch = this.deps.epoch();
    this.deps.log('route arrival camera fit', {
      cause,
      initial: !this.arrivalFit || this.arrivalFit.epoch !== epoch,
      center: plan.camera.center.map(v => v.toFixed(5)).join(','),
      zoom: plan.camera.zoom.toFixed(2),
      next: plan.result?.next ? `${plan.result.next.vehicle}:${Math.round(plan.result.next.distanceM)}m` : (plan.result?.held ?? 'none'),
      buses: plan.result?.candidates.map(bus => `${bus.vehicle}:${bus.reason}`).join('|') || 'none',
    });
    this.arrivalFit = { epoch, key: plan.key, at: this.deps.now() };
  }
  /** Stop following the approaching buses: the user, or another destination, owns the camera now. */
  endArrival(reason: string): void {
    this.cancelPendingFit();
    if (this.deps.frame()?.cameraIntent !== 'arrival') return;
    this.deps.log('route arrival camera ended', { reason });
    this.deps.patch(f => ({ ...f, cameraIntent: undefined }));
    this.deps.updateRecenter();
  }
  /**
   * Refit when the set of buses to frame changes: at once when the first ones appear, otherwise no sooner than ARRIVAL_REFIT_MS after the
   * previous fit. `layout` refits for a new viewport. Returns false when the arrival frame cannot own the camera.
   */
  updateArrival(layoutChanged = false): boolean {
    const d = this.deps;
    this.clearTimer();
    const frame = d.frame();
    if (!this.arrivalActive(frame)) return false;
    const layout = (this.layoutPending ||= layoutChanged);
    // The entry motion finishes first. Never move under a finger or a scrolling list; try again once it is idle.
    if (d.cardMotion() && !layout) return true;
    if (d.inputActive() || d.listBusy() || d.settling()) {
      this.fitTimer = d.scheduler.after(ROUTE_LIST_IDLE_MS, () => this.updateArrival());
      return true;
    }
    this.layoutPending = false;
    const detail = d.detail(frame);
    if (!detail || !d.drawable()) return false;
    const detent = d.detent();
    const plan = d.arrivalPlan(frame, detail, detent);
    if (!plan) return false;
    const previous = this.arrivalFit?.epoch === d.epoch() ? this.arrivalFit : null;
    if (!layout && previous) {
      if (previous.key === plan.key) return true;
      const wait = previous.key ? previous.at + ARRIVAL_REFIT_MS - d.now() : 0;
      if (wait > 0) {
        this.fitTimer = d.scheduler.after(wait, () => this.updateArrival());
        return true;
      }
    }
    this.noteArrivalFit(plan, layout ? 'layout' : 'buses changed');
    d.replace({ ...frame, camera: plan.camera, viewportKey: d.viewportKey() });
    d.showArrivalFocus(frame, detail, plan.camera, detent);
    this.truncated = false;
    this.setPartial(plan.fitState === 'partial');
    d.updateRecenter();
    const from = d.liveCamera();
    if (!sameCameraValue(from, plan.camera)) this.ease('arrival', from, plan.camera);
    return true;
  }
  /** Move the camera to the selected stop's approaching buses. `staged`: the card motion eases there itself. */
  frameNextArrival(detail: RouteDetail, cause: string, detent: Detent, staged = false): void {
    const d = this.deps,
      frame = d.frame();
    const plan = frame ? d.arrivalPlan(frame, detail, detent) : null;
    if (!plan || !frame) return;
    d.replace({ ...frame, camera: plan.camera });
    if (!staged) this.ease('arrival', d.liveCamera(), plan.camera);
    d.showArrivalFocus(d.frame()!, detail, plan.camera, detent);
    this.noteArrivalFit(plan, cause);
    this.truncated = false;
    this.setPartial(plan.fitState === 'partial');
    d.updateRecenter();
  }
  /** Explicit long-route action: frame every located stop even though the default entry used the first 12. */
  frameWholeRoute(): void {
    const d = this.deps;
    this.endArrival('whole route requested');
    let frame = d.frame();
    if (!frame || !d.mounted()) return;
    if (!d.drawable()) {
      this.truncated = false;
      this.setPartial(false);
      d.updateRecenter();
      return;
    }
    const detail = d.detail(frame);
    if (!detail) return;
    // A full sheet can leave no honest band for a whole-route frame; do not offer or honour the action there.
    if (d.routeMap.routeUsableBandHeight(d.viewport(d.detent())) < d.routeMap.ROUTE_MIN_USABLE_BAND_PX) {
      this.truncated = false;
      d.updateRecenter();
      return;
    }
    const contextOccurrence = d.contextOccurrence(frame, detail);
    const plan = d.routePlan(detail, frame, contextOccurrence, d.detent(), true, frame.selectedOccurrence);
    if (plan.fitState === 'unavailable') {
      // No camera was produced. Keep the retry action and the previous state; never claim the whole route
      // was framed or hide the only way to try again.
      this.truncated = true;
      this.setPartial(false);
      d.updateRecenter();
      d.announce(tr(d.lang(), '無法框住整條路線，請重試', 'Could not frame the whole route; try again'));
      return;
    }
    d.install(routeSync({ ...frame, camera: plan.camera, viewportKey: d.viewportKey() }, { kind: 'whole' }));
    d.updateRecenter();
    frame = d.frame()!;
    d.setFocusVisible(d.focusVisible(plan.camera, detail, frame, contextOccurrence, d.detent()));
    this.truncated = plan.truncated;
    d.updateRecenter();
    this.ease('route', d.liveCamera(), plan.camera);
    if (plan.fits) {
      this.setPartial(false);
      d.announce(tr(d.lang(), '已框住整條路線', 'Framed the whole route'));
    } else if (plan.fitState === 'partial') this.setPartial(true, true);
    else this.setPartial(false);
  }
  /** Reframe an auto-follow route after a detent or layout change, unless the user has taken the camera. */
  reframe(entry = false): void {
    const d = this.deps;
    if (d.riding()) return;
    const frame = d.frame();
    if (!frame || !d.mounted() || frame.follow !== 'auto' || !d.hasIndex()) return;
    if (!d.drawable()) {
      this.truncated = false;
      this.setPartial(false);
      d.updateRecenter();
      return;
    }
    const detail = d.detail(frame);
    if (!detail) return;
    const detent = d.detent();
    const explicitSelection = frame.selectedOccurrence !== null && frame.selectedFocus === true;
    if (explicitSelection) {
      // A selected-stop camera is not an auto-fit plan: reclamp/re-hide it at the new detent instead of keeping a
      // stale half-screen frame under the Back chip or the full sheet. Its zoom/selection stay where feasible.
      const stop = detail.directions[frame.direction].stops.find(s => s.occurrence === frame.selectedOccurrence && !!s.location);
      if (!stop?.location) {
        d.setFocusVisible(false);
        d.patch(f => ({ ...f, selectedCamera: false }));
        this.setPartial(false);
        d.updateRecenter();
        return;
      }
      const placed = d.routeMap.focusRouteCamera({
        point: { lon: stop.location.lon, lat: stop.location.lat },
        current: frame.camera,
        viewport: d.viewport(detent),
        band: d.band(detent),
      });
      this.truncated = false;
      this.setPartial(false);
      d.updateRecenter();
      d.setFocusVisible(placed.visible);
      d.patch(f => ({ ...f, camera: placed.camera, viewportKey: d.viewportKey(), selectedCamera: placed.visible }));
      if (placed.visible && !sameCameraValue(placed.camera, d.liveCamera())) {
        this.ease('selection', d.liveCamera(), placed.camera);
      } else if (!placed.visible) d.camera.stop('scene');
      return;
    }
    if (!entry && this.updateArrival(true)) return;
    const cameraContext = d.contextOccurrence(frame, detail);
    const occurrence = entry ? null : frame.selectedOccurrence;
    const plan = d.routePlan(detail, frame, cameraContext, detent, frame.wholeRouteFrame === true, occurrence);
    this.truncated = plan.truncated;
    this.setPartial(plan.fitState === 'partial');
    d.setFocusVisible(d.focusVisible(plan.camera, detail, frame, cameraContext, detent));
    d.patch(f => ({ ...f, camera: plan.camera, viewportKey: d.viewportKey() }));
    d.updateRecenter();
    const from = d.liveCamera();
    if (!sameCameraValue(from, plan.camera)) this.ease('route', from, plan.camera);
  }
  /** A resize or rotation: keep auto-follow through our own camera move, and reframe when the frame's camera is the current one. */
  layout(): void {
    const frame = this.deps.frame();
    if (!frame) return;
    this.layoutGuardUntil = this.deps.now() + this.deps.routeMap.ROUTE_FIT_DURATION_MS + 120;
    const sync = routeSync(frame, { kind: 'layout', inputActive: this.deps.inputActive() });
    if (sync.cameraCmd?.kind === 'current') this.reframe();
  }
  /** The sheet came to rest at `detent`: when it is not the one the camera was fitted for, sync the frame and reframe. */
  settledAt(detent: Detent): void {
    const frame = this.deps.frame();
    if (detent === this.detent || !frame) return;
    const sync = routeSync(
      { ...frame, detent: this.detent ?? frame.detent },
      { kind: 'detent', detent, inputActive: this.deps.inputActive() },
    );
    this.detent = detent;
    this.deps.install(sync);
    if (sync.cameraCmd?.kind === 'current') this.reframe();
  }

  /** A route fit from `from` to `to` over the fit duration, through the camera director (it copies the target). */
  private ease(source: CameraIntentSource, from: CameraSnapshot, to: CameraSnapshot): void {
    void this.deps.camera.request(sceneFit(source, from, to, this.deps.routeMap.ROUTE_FIT_DURATION_MS));
  }

  private clearTimer(): void {
    this.fitTimer?.();
    this.fitTimer = undefined;
  }
}
