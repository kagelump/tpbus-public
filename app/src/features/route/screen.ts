// features/route/screen: the route screen's mount, entry, direction switch, refresh and exit (Phase 2 step 2.5, the last cluster).
// `apply` is the router's route destination (applyRouteFrame); `open` pushes a fresh route frame and dispatches it through bootstrap.ts's
// applyNavigationFrame (so router.show bumps the epoch as before); `switchDirection` replaces the frame through router.show;
// `refresh` redraws the open route for a new index or language; `closeToMap` and `recenter` are the sheet's exit and recenter button.
// The card entry's staged motion (`cardMotionEpoch`), the route asked for before the stop data was in (`pendingEntry`) and whether it
// can open yet (`entryReady`) are its state.
//
// Moved from main.ts with the bodies unchanged (recorded in the plan row): bootstrap.ts's free functions and objects come in through
// `RouteScreenDeps` under their old names, so each body reads as before with `d.` in front. The map overlay calls (drawRoute,
// setRouteFocusVisible), the follow-suspend memo, the stop-side cleanup, the sheet renders and the waits stay in bootstrap.ts.

import type { Router } from '../../shell/router';
import type { SceneController } from '../../ui/controller';
import type { CameraSnapshot, Detent, NavigationFrame, RouteFrame, SearchFrame } from '../../core/navigation';
import { routeEntryOrigin } from '../../core/navigation';
import { buildRouteDetail, type RouteDetail } from '../../core/route-detail';
import type { PatternKey } from '../../core/prediction/types';
import type * as RouteMapCore from '../../core/route-map';
import type { RouteFocusBand, RouteViewport } from '../../core/route-map';
import { routeSync, type RouteSyncResult } from '../../core/route-sync';
import {
  exactRouteContext,
  nearestDirection,
  nearestOccurrence,
  selectionAcrossDirections,
  type routeDirectionContext,
} from '../../core/route-direction';
import { stopArrivalEvidence } from '../../core/route-arrivals';
import type { Direction, StaticIndex, StopLocation } from '../../core/types';
import { routeNameText, tr, type Lang } from '../../core/i18n';
import { formatDestination, renderRouteLoadingHtml, routeDirectionNotice } from '../../ui/route-detail';
import { byFocusKey, focusControl } from '../../ui/focus';
import { NO_SUSPEND, suspendOnRouteMount, type FollowSuspend } from '../follow';
import { progressOf, type RouteCameraPlan } from './model';
import type { RouteArrivalsController } from './arrivals';
import type { RouteCameraController } from './camera';
import type { RouteListController } from './list';
import type { MapIntentStore } from '../../presentation/map-intent';
import { sceneFit, sceneOpen, type CameraDirector } from '../../presentation/camera-director';
import { $ } from '../../ui/dom';

/** How a route was asked for: the arrival card or row that opened it, its boarding stop, and the badge the loading sheet shows. */
export type RouteEntry = {
  focusArrivalBus?: boolean;
  contextLocationId?: string | null;
  contextStopId?: string | null;
  source?: 'card' | 'search' | 'map';
  /** From search: where the rider is, when known; the route opens at the stop nearest to them. */
  near?: { lat: number; lon: number } | null;
  /** From a trip, on this bus: the next stop (its place in the sequence), where the route opens. */
  aboard?: number;
  focusKey?: string;
  badge?: { name: string; nameEn?: string };
};
export type RouteMountReason = 'navigate' | 'back' | 'close' | 'refresh' | 'direction';

/** The map adapter, by the shape the route screen uses. */
export interface RouteScreenMap {
  camera(): unknown;
  hasDrawableRoute(): boolean;
  whenIdle(ms: number): Promise<unknown>;
  readonly buses?: { detach(): void } | null;
}

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface RouteScreenDeps {
  router: Router;
  /** bootstrap.ts's `route`: the router's mirror of the current route frame. */
  frame(): RouteFrame | null;
  ctl: SceneController;
  adapter: RouteScreenMap;
  /** What the map shows (presentation/map-intent): the route screen writes the route slot's overlay and focus visibility. */
  mapIntent: Pick<MapIntentStore, 'writeRoute'>;
  fleet: { dropView(): void };
  sheetInput: { cancel(): void };
  searchCtl: { closeTransient(): void };
  layoutModel: { configureSheet(kind: 'route'): void };
  routeMap: Pick<typeof RouteMapCore, 'ROUTE_FIT_DURATION_MS' | 'focusRouteCamera' | 'routeFocusPointVisible'>;
  routeCamera: RouteCameraController;
  routeList: RouteListController;
  routeArrivals: RouteArrivalsController;
  followSuspend(): FollowSuspend;
  setFollowSuspend(state: FollowSuspend): void;
  stopResult(): Parameters<typeof stopArrivalEvidence>[0];
  selLoc(): string | null;
  shownNextBusText(): string;
  roadShapesPending(): boolean;
  catIndex(): StaticIndex;
  catPlaces(): Parameters<typeof selectionAcrossDirections>[1];
  uiLang(): Lang;
  tlog(label: string, since?: number, extra?: Record<string, unknown>): void;
  toast(message: string): void;
  announce(text: string): void;
  partialFrameText(): string;
  announcePartialFrame(): void;
  cameraSnapshot(camera: unknown): CameraSnapshot;
  snapshotCamera(): CameraSnapshot;
  detentOf(p: number): Detent;
  routeInputActive(): boolean;
  interruptRouteEase(): void;
  /** The camera director (step 3.5c): the screen's route fits, the place it opens, and the motion it ends go through it. */
  camera: Pick<CameraDirector, 'request' | 'stop'>;
  clearRoutePlacePrompt(): void;
  clearRouteMapChrome(): void;
  flushPendingClose(): void;
  clearNearby(): void;
  clearStopLayers(): void;
  paintYou(): void;
  updateCompass(): void;
  placeCompass(): void;
  sheetHandleLabel(): string;
  applyRouteMapPadding(): void;
  updateRouteRecenter(): void;
  updateNavControls(): void;
  refreshRouteBusHighlight(): void;
  repaintRouteArrivals(): void;
  startBuses(place: null): void;
  applyPending(): void;
  endRide(restore: boolean): void;
  syncCurrentFrame(): void;
  noteRecent(): void;
  primeRouteFeed(routeId: string): void;
  searchOverlayState(): SearchFrame;
  applyNavigationFrame(frame: NavigationFrame, reason: 'navigate', detail: RouteDetail, stageCardMotion: boolean): void;
  installRouteSync(result: RouteSyncResult): void;
  defaultDirection(detail: RouteDetail, requested?: Direction): Direction;
  /** A ride owns the camera and the sheet. */
  riding(): boolean;
  routeContextOccurrence(frame: RouteFrame | null, detail: RouteDetail, direction: Direction): number | null;
  routeContextMatch(frame: RouteFrame, detail: RouteDetail, direction: Direction): ReturnType<typeof routeDirectionContext>;
  routeCameraPlan(
    detail: RouteDetail,
    direction: Direction,
    contextOccurrence: number | null,
    detent: Detent,
    forceWhole?: boolean,
    selectedOccurrence?: number | null,
    baseCamera?: CameraSnapshot | null,
  ): RouteCameraPlan;
  routeViewportKey(): string;
  routeFitViewport(detent: Detent): RouteViewport;
  routeFocusBand(detent: Detent): RouteFocusBand;
  routeFocusPointFor(detail: RouteDetail, direction: Direction, selected: number | null, context: number | null): StopLocation | null;
  routeFocusVisibleFor(camera: CameraSnapshot, point: StopLocation | null, detent: Detent): boolean;
  drawRoute(detail: RouteDetail, direction: Direction, frame?: RouteFrame | null): void;
  renderRouteSheet(frame: RouteFrame, detail: RouteDetail, preserveLiveScroll?: boolean): void;
  renderMissingRouteSheet(frame: RouteFrame): void;
  syncSignalRoute(routeId: string, direction: Direction): void;
  /** Two animation frames and an idle callback (80 ms at most). */
  afterPaintAndIdle(): Promise<void>;
  nextFrame(): Promise<void>;
}

export class RouteScreenController {
  /** The router epoch of a card entry whose staged motion is still running; null otherwise. */
  cardMotionEpoch: number | null = null;
  /** A route asked for before the stop data was in: shown as loading, opened once `entryReady`. */
  pendingEntry: { routeId: string; requested?: Direction; entry: RouteEntry } | null = null;
  /** The stop data is in and routes can open. */
  entryReady = false;

  constructor(private readonly d: RouteScreenDeps) {}

  private get route(): RouteFrame | null {
    return this.d.frame();
  }

  /** Return the camera to the selected (or your) stop and its next bus, and keep following it. With no stop at all, show the whole route. */
  recenter() {
    const d = this.d;
    if (d.riding()) return;
    if (!this.route || d.router.mounted !== 'route' || d.routeInputActive()) return;
    const detail = buildRouteDetail(d.catIndex(), this.route.routeId, d.uiLang());
    if (!detail) return;
    d.clearRoutePlacePrompt();
    d.routeList.cancelPending(true);
    d.camera.stop('gesture');
    d.interruptRouteEase();
    const occurrence =
      this.route.selectedOccurrence ??
      d.routeContextOccurrence(this.route, detail, this.route.direction) ??
      nearestOccurrence(detail, this.route.direction, this.route.near);
    const stop = occurrence === null ? undefined : detail.directions[this.route.direction].stops[occurrence];
    focusControl($('route-sheet').querySelector<HTMLElement>('#rd-title'), false);
    if (occurrence === null || !stop?.location) {
      d.routeCamera.frameWholeRoute();
      return;
    }
    d.installRouteSync(
      routeSync({ ...this.route, selectedOccurrence: occurrence, selectedStopId: stop.stopId || null }, { kind: 'next-bus' }),
    );
    d.routeCamera.arrivalFit = null;
    d.drawRoute(detail, this.route.direction, this.route);
    d.renderRouteSheet(this.route, detail, true);
    d.routeCamera.updateArrival(true);
    d.announce(
      d.shownNextBusText()
        ? tr(d.uiLang(), `下一班公車：${d.shownNextBusText()}`, `Next bus: ${d.shownNextBusText()}`)
        : tr(d.uiLang(), '目前沒有可顯示的下一班公車', 'No next bus to show right now'),
    );
  }
  async finishCardMotion(epoch: number) {
    const d = this.d;
    const active = () => this.cardMotionEpoch === epoch && d.router.epoch === epoch && d.router.mounted === 'route';
    // Give MapLibre a chance to finish publishing the line and let the new sheet paint before moving.
    await d.adapter.whenIdle(140);
    await d.afterPaintAndIdle();
    if (!active() || !this.route) return;
    if (this.route.follow === 'auto' && !d.routeInputActive() && !d.ctl.isCameraMoving()) {
      void d.camera.request(sceneFit('route', this.route.camera, d.routeMap.ROUTE_FIT_DURATION_MS));
    }
    // Polled, not the fit's outcome: it also waits out a fit or native transition already running when none was asked for above.
    while (active() && d.ctl.isCameraMoving()) await d.nextFrame();
    await d.afterPaintAndIdle();
    if (!active() || !this.route) return;
    this.cardMotionEpoch = null;
    d.applyPending();
    const detail = buildRouteDetail(d.catIndex(), this.route.routeId, d.uiLang());
    if (detail) {
      if (d.roadShapesPending()) d.drawRoute(detail, this.route.direction);
      else if (detail.directions[this.route.direction].available) d.syncSignalRoute(this.route.routeId, this.route.direction);
      d.routeArrivals.start(this.route, detail);
      d.repaintRouteArrivals();
    }
    d.startBuses(null);
    d.routeCamera.updateArrival();
    d.ctl.schedule();
  }
  apply(
    frame: RouteFrame,
    reason: 'navigate' | 'back' | 'close' | 'refresh' | 'direction',
    freshDetail?: RouteDetail,
    stageCardMotion = false,
  ) {
    const d = this.d;
    const epoch = d.router.epoch; // bumped by router.show
    // Back to a suspended ride's route arms its resume, but only once this mount is done (below): nothing here may start the ride mid-mount
    const resumeArm = suspendOnRouteMount(
      d.followSuspend(),
      { reason, routeId: frame.routeId, direction: frame.direction },
      performance.now(),
    );
    d.setFollowSuspend(NO_SUSPEND);
    this.cardMotionEpoch = stageCardMotion ? epoch : null;
    d.routeCamera.cancelPendingFit();
    // Returning to a route restores the camera it was left with; nothing moves it afterwards.
    if (reason === 'back' && frame.cameraIntent === 'arrival') {
      d.tlog('route arrival camera ended', undefined, { reason: 'back' });
      frame = { ...frame, cameraIntent: undefined };
    }
    d.clearRoutePlacePrompt();
    d.routeList.cancelPending();
    d.sheetInput.cancel();
    d.routeList.clearParked();
    if (reason === 'back' && d.router.mounted === 'stop') {
      // Capture the pitched Stop target and live camera before replacing the scene. A late programmatic
      // Stop moveend must not be mistaken for a user pan on the restored Route.
      d.routeCamera.armRestoreGuard([d.cameraSnapshot(d.ctl.stop), d.cameraSnapshot(d.adapter.camera())]);
    }
    d.ctl.cancelMotion();
    const fromCamera = d.cameraSnapshot(d.adapter.camera());
    const detail = freshDetail ?? buildRouteDetail(d.catIndex(), frame.routeId, d.uiLang());
    if (!detail) {
      d.toast(tr(d.uiLang(), '找不到這條路線的資料', 'No data for this route'));
      // The half-mounted route's own cleanup while its frame is still current (stopRide eases to it); the redirect's unmount repeats it.
      d.clearRouteMapChrome();
      d.setFollowSuspend(NO_SUSPEND); // no route to come back to
      const camera = frame.camera;
      d.router.closeToMap(camera);
      d.router.show(d.router.nav.current, reason === 'direction' ? 'refresh' : reason);
      return;
    }
    d.flushPendingClose();
    if (stageCardMotion) {
      d.adapter.buses?.detach();
      d.fleet.dropView();
    }
    d.clearNearby(); // a nearby hint must not cover the fixed route Back control
    d.clearStopLayers();
    d.paintYou();
    d.updateCompass();
    const match = d.routeContextMatch(frame, detail, frame.direction);
    const cameraContext = match.occurrence ?? nearestOccurrence(detail, frame.direction, frame.near);
    // Draw/measure before framing: Stop→Route cleared the previous overlay, and the real selected/context pill
    // width (not the 120 px fallback) must participate in the focus-band decision.
    d.drawRoute(detail, frame.direction, frame);
    const plan = d.routeCameraPlan(
      detail,
      frame.direction,
      cameraContext,
      frame.detent,
      frame.wholeRouteFrame === true || frame.cameraIntent === 'arrival',
      frame.selectedOccurrence,
      frame.camera,
    );
    // A direction switch always takes a new fit. Back restores the saved camera unless auto-follow needs
    // to account for a changed viewport or an explicit selected-stop frame.
    const viewportKey = d.routeViewportKey();
    const explicitSelected = frame.selectedOccurrence !== null && frame.selectedFocus === true;
    if (explicitSelected) {
      // A selected frame restored across a viewport change must be reclamped for the new live band. If no
      // truthful band exists, persist selectedCamera:false and hide the overlay; selectedOccurrence stays.
      const selectedStop = detail.directions[frame.direction].stops.find(s => s.occurrence === frame.selectedOccurrence && !!s.location);
      if (!selectedStop?.location) {
        frame = { ...frame, viewportKey, selectedCamera: false };
      } else if (frame.follow === 'auto') {
        const placed = d.routeMap.focusRouteCamera({
          point: { lon: selectedStop.location.lon, lat: selectedStop.location.lat },
          current: frame.camera,
          viewport: d.routeFitViewport(frame.detent),
          band: d.routeFocusBand(frame.detent),
        });
        frame = { ...frame, camera: placed.visible ? placed.camera : frame.camera, viewportKey, selectedCamera: placed.visible };
      } else {
        // Manual-follow Back owns the exact saved user camera: never recenter or auto-fit it. Only the
        // truthful overlay claim is recomputed for the new viewport.
        const visible = d.routeMap.routeFocusPointVisible(
          { lon: selectedStop.location.lon, lat: selectedStop.location.lat },
          frame.camera,
          d.routeFitViewport(frame.detent),
          d.routeFocusBand(frame.detent),
        );
        frame = { ...frame, viewportKey, selectedCamera: visible };
      }
    } else if (!frame.selectedCamera && frame.follow === 'auto' && (reason === 'direction' || frame.viewportKey !== viewportKey)) {
      frame = { ...frame, camera: plan.camera, viewportKey, cameraIntent: undefined };
    }
    d.router.mount('route');
    $('handle').setAttribute('aria-label', d.sheetHandleLabel());
    d.searchCtl.closeTransient(); // a transient search overlay must not outlive its route destination
    d.router.replace(frame);
    // The route's whole sheet geometry at once (its sizes were written twice before 1.7a, and its peek after updateRouteRecenter below,
    // which onFrame runs again before the next paint).
    d.layoutModel.configureSheet('route');
    $('sheet').hidden = false;
    $('sheet').classList.add('is-route');
    $('route-sheet').hidden = false;
    $('sheet').classList.toggle('is-route', true);
    d.applyRouteMapPadding();
    if (!stageCardMotion) d.routeArrivals.start(frame, detail);
    d.renderRouteSheet(frame, detail);
    const drawable = d.adapter.hasDrawableRoute();
    const focusPoint = d.routeFocusPointFor(detail, frame.direction, frame.selectedOccurrence, cameraContext);
    const focusVisible = d.routeFocusVisibleFor(frame.camera, focusPoint, frame.detent);
    d.mapIntent.writeRoute({ focusVisible });
    if (explicitSelected && frame.selectedCamera !== focusVisible) {
      // The real pill can be wider than any pre-render estimate. Persist the post-draw truth so state never
      // claims a selected frame while its marker/pill is suppressed.
      frame = { ...frame, selectedCamera: focusVisible };
      d.router.replace(frame);
    }
    d.routeCamera.truncated = drawable ? plan.truncated : false;
    d.routeCamera.setPartial(
      drawable && frame.follow === 'auto' && !frame.selectedCamera && plan.fitState === 'partial',
      false,
      reason !== 'direction',
    );
    d.updateRouteRecenter();
    d.routeCamera.detent = frame.detent;
    d.routeList.suppressEnsureOnce = stageCardMotion || reason === 'back';
    if (reason === 'back' && frame.detent === 'peek' && frame.focusKey) {
      d.routeList.restoreAtExpand = { epoch, routeId: frame.routeId, key: frame.focusKey, scrollTop: frame.listScrollTop };
    }
    if (!d.ctl.hasPlace) {
      // Seed peek/map from the route camera; opening the place must not replace it with the pre-route map.
      void d.camera.request(sceneOpen('route', frame.camera, frame.camera));
      if (frame.detent !== 'half') d.ctl.settle(progressOf(frame.detent));
    } else {
      // Peek shows ctl.free. From a mounted stop that still held the pre-stop map, so use the route
      // camera here; the suspended StopFrame keeps its own freeCamera for Back.
      const initialCamera = stageCardMotion ? fromCamera : frame.camera;
      d.ctl.free = { ...initialCamera };
      d.ctl.stop = { ...initialCamera, center: [initialCamera.center[0], initialCamera.center[1]] };
      d.ctl.setP(progressOf(frame.detent));
      d.ctl.render();
    }
    history.replaceState(null, '', location.pathname + location.search);
    if (stageCardMotion) void this.finishCardMotion(epoch);
    else {
      void d.camera.request(sceneFit('route', frame.camera, d.routeMap.ROUTE_FIT_DURATION_MS));
      d.startBuses(null);
      d.applyPending();
    }
    d.updateNavControls();
    requestAnimationFrame(d.placeCompass);
    const reveal = reason === 'navigate' || reason === 'direction';
    const revealOccurrence = reason === 'direction' ? (frame.selectedOccurrence ?? cameraContext) : frame.selectedOccurrence;
    requestAnimationFrame(() => {
      if (epoch !== d.router.epoch || d.router.mounted !== 'route' || !this.route || this.route.routeId !== frame.routeId) return;
      const sheetScope = $('route-sheet');
      // A refresh/selection/language render already restored the same logical control. Only a fresh
      // destination needs an explicit entry focus (Back's saved key, then the visible heading).
      // A fallback the sheet's raise made after focus fell to the body during this entry does not count as restored.
      if (!sheetScope.contains(document.activeElement) || d.routeList.isLostFallback(epoch, document.activeElement)) {
        const target = reason === 'back' && frame.focusKey ? byFocusKey(sheetScope, frame.focusKey) : null;
        focusControl(target ?? sheetScope.querySelector<HTMLElement>('#rd-title'), false);
      }
      const applyEntryScroll = () => {
        if (epoch !== d.router.epoch || d.router.mounted !== 'route' || !this.route || this.route.routeId !== frame.routeId) return;
        if (reveal && this.route.selectedOccurrence !== frame.selectedOccurrence) return;
        d.routeList.entryRevealTicks++;
        const list = d.routeList.list();
        // A fresh entry starts at peek while the sheet opens. Defer once to the settled non-peek state
        // instead of measuring a hidden list or polling every animation frame while the user stays at peek.
        if (
          reveal &&
          (frame.detent !== 'peek' || reason === 'direction') &&
          (!list || list.clientHeight <= 0 || $('sheet').classList.contains('is-peek'))
        ) {
          d.routeList.entryReveal = { epoch, routeId: frame.routeId, occurrence: revealOccurrence, frameScrollTop: frame.listScrollTop };
          return;
        }
        d.routeList.entryReveal = null;
        if (!list) return;
        if (reveal) {
          // If the person scrolled during route entry, that offset wins over the delayed context reveal.
          const userMoved = Math.abs(list.scrollTop - frame.listScrollTop) > 2;
          if (!userMoved) {
            if (revealOccurrence !== null) d.routeList.scrollOccurrenceIntoView(revealOccurrence);
            else list.scrollTop = frame.listScrollTop;
          }
        } else list.scrollTop = frame.listScrollTop;
      };
      if (reveal) requestAnimationFrame(applyEntryScroll);
      else applyEntryScroll();
      // Back to peek has no visible row target. Keep focus on the visible pinned action/heading rather
      // than allowing the hidden selected row to leave focus on BODY.
      if (reason === 'back' && frame.detent === 'peek') {
        const active = document.activeElement;
        const usable =
          active instanceof HTMLElement && active !== document.body && sheetScope.contains(active) && active.getClientRects().length > 0;
        if (!usable) {
          const target = sheetScope.querySelector<HTMLElement>('#rd-title');
          focusControl(target, false);
        }
      }
    });
    if (resumeArm.kind === 'armed' && epoch === d.router.epoch) {
      d.setFollowSuspend(resumeArm);
      d.refreshRouteBusHighlight(); // the bus may already be drawn (live buses stay on over a stop)
    }
  }
  renderLoading() {
    const d = this.d;
    if (!this.pendingEntry) return;
    const sheet = $('sheet'),
      scope = $('route-sheet');
    const badge = this.pendingEntry.entry.badge;
    scope.innerHTML = renderRouteLoadingHtml(badge ? routeNameText(d.uiLang(), badge.name, badge.nameEn) : undefined, d.uiLang());
    sheet.classList.add('is-route', 'is-route-loading');
    sheet.setAttribute('aria-label', tr(d.uiLang(), '載入路線…', 'Loading route…'));
    sheet.hidden = false;
    scope.hidden = false;
    focusControl(scope.querySelector<HTMLElement>('#rd-title'), false);
  }
  dismissLoading() {
    const d = this.d;
    if (!this.pendingEntry) return;
    this.pendingEntry = null;
    const sheet = $('sheet'),
      scope = $('route-sheet');
    sheet.classList.remove('is-route', 'is-route-loading');
    sheet.setAttribute('aria-label', tr(d.uiLang(), '站位到站資訊', 'Boarding side arrivals'));
    sheet.hidden = true;
    scope.hidden = true;
    scope.replaceChildren();
    if (location.hash.startsWith('#/route/')) history.replaceState(null, '', location.pathname + location.search);
  }
  /** Draw + enter route mode. `requested` is honoured even when unavailable (arrival cards), never silently substituted. */
  open(routeId: string, requested?: Direction, entry: RouteEntry = {}, stageCardMotion = false): RouteDetail | null {
    const d = this.d;
    d.endRide(false);
    if (!this.entryReady) {
      this.pendingEntry = { routeId, requested, entry };
      this.renderLoading();
      return null;
    }
    const detail = buildRouteDetail(d.catIndex(), routeId, d.uiLang());
    if (!detail) {
      d.toast(tr(d.uiLang(), '找不到這條路線的資料', 'No data for this route'));
      return null;
    }
    d.flushPendingClose();
    if (d.router.nav.current.kind === 'route' && d.router.nav.current.routeId === routeId && requested === undefined) {
      if (entry.source === 'search') d.searchCtl.closeTransient();
      return detail;
    }
    d.syncCurrentFrame();
    const current = d.router.nav.current;
    // PR 59 review: a route chosen from the transient search overlay over a mounted Stop/Route
    // honours that overlay's snapshot as its SearchFrame-like origin (query/results scroll/focus), so
    // Back restores the search results over/alongside the still-mounted stop instead of the bare stop.
    const overlay = entry.source === 'search' && current.kind !== 'search' ? d.searchOverlayState() : null;
    let origin = routeEntryOrigin(current, entry.source, overlay);
    if (entry.focusKey && origin.kind === 'stop') origin = { ...origin, focusKey: entry.focusKey };
    // From search, a stop near the rider opens the route there; it is not the stop they came from, so it takes no "your stop".
    // Nor does the next stop of a trip's bus, which comes with its direction.
    const ahead =
      requested !== undefined && entry.aboard !== undefined
        ? detail.directions[requested].stops.find(s => s.occurrence >= entry.aboard! && !s.passBy && s.location)
        : undefined;
    const at = ahead?.location
      ? { lat: ahead.location.lat, lon: ahead.location.lon, next: { direction: requested!, occurrence: ahead.occurrence } }
      : entry.source === 'search' && requested === undefined
        ? entry.near
        : null;
    const nearDirection = at ? (requested ?? nearestDirection(detail, at)) : undefined;
    const near = nearDirection === undefined ? undefined : at!;
    const direction = nearDirection ?? d.defaultDirection(detail, requested);
    const contextLocationId = near ? null : (entry.contextLocationId ?? (current.kind === 'stop' ? d.selLoc() : null));
    const contextStopId = entry.contextStopId; // undefined = omitted; null = explicitly unavailable
    // Exact occurrence identity first; location matching is only for entries that have no source stopId.
    const stops = detail.directions[direction].stops;
    const context = near
      ? nearestOccurrence(detail, direction, near)
      : exactRouteContext(d.catIndex(), stops, contextLocationId, contextStopId);
    const cameraPlan = d.routeCameraPlan(detail, direction, context, 'half', false, context);
    const boardingStop = entry.focusArrivalBus && context !== null ? stops[context]?.location : null;
    const pattern: PatternKey = `${routeId}:${direction}`;
    const eta =
      boardingStop && contextLocationId && contextStopId
        ? stopArrivalEvidence(d.stopResult(), { routeId, direction }, contextLocationId, contextStopId)
        : null;
    const entryArrival =
      eta && contextLocationId && contextStopId ? { pattern, locationId: contextLocationId, stopId: contextStopId, eta } : undefined;
    const frame: RouteFrame = {
      kind: 'route',
      routeId,
      direction,
      origin,
      contextLocationId,
      contextStopId,
      contextDirection: direction,
      near,
      selectedOccurrence: context,
      selectedStopId: context === null ? null : (stops[context]?.stopId ?? null),
      selectedExpanded: false,
      selectedFocus: false,
      follow: 'auto',
      detent: 'half',
      wholeRouteFrame: false,
      viewportKey: d.routeViewportKey(),
      listScrollTop: 0,
      camera: cameraPlan.camera,
      focusKey: entry.focusKey,
      cameraIntent: boardingStop ? 'arrival' : undefined,
      entryArrival,
    };
    d.router.push(routeSync(frame, { kind: 'entry' }).state);
    d.applyNavigationFrame(d.router.nav.current, 'navigate', detail, stageCardMotion);
    // An arrival card shows approaching buses already known, or the whole route until some are. Fitted once the stop's pill exists to measure.
    if (boardingStop) d.routeCamera.frameNextArrival(detail, 'entry', 'half', stageCardMotion);
    if (boardingStop) d.primeRouteFeed(routeId);
    const dest = detail.directions[direction].destination;
    if (dest) {
      // The direction and the stop were chosen for the rider: say which stop.
      const stop = near && context !== null ? stops[context]?.name : undefined;
      const openedZh = `已開啟 ${detail.name} ${formatDestination(dest, 'zh-Hant')} 的路線${stop ? ` · ${ahead ? '下一站' : '離你最近'}：${stop}` : ''}`;
      const openedEn = `Opened route ${detail.name} ${formatDestination(dest, 'en')}${stop ? ` · ${ahead ? 'Next stop' : 'Nearest to you'}: ${stop}` : ''}`;
      d.announce(
        d.routeCamera.partial
          ? tr(d.uiLang(), `${openedZh} · ${d.partialFrameText()}`, `${openedEn} · ${d.partialFrameText()}`)
          : tr(d.uiLang(), openedZh, openedEn),
      );
    } else if (d.routeCamera.partial) d.announcePartialFrame();
    return detail;
  }
  /** `select`: the stop to select in the new direction (a loop row names its own), instead of the counterpart of the current selection. */
  switchDirection(direction: Direction, select?: number) {
    const d = this.d;
    if (!this.route || direction === this.route.direction) return;
    d.endRide(false); // another direction means another bus
    const detail = buildRouteDetail(d.catIndex(), this.route.routeId, d.uiLang());
    if (!detail) {
      d.toast(tr(d.uiLang(), '找不到這條路線的資料', 'No data for this route'));
      return;
    }
    const target = detail.directions[direction];
    if (!target.available) {
      d.toast(tr(d.uiLang(), '這個方向沒有站序資料', 'No stop sequence for this direction'));
      return;
    }
    // Finish any inertia from the old direction before the explicit switch resets follow to auto.
    d.camera.stop('gesture');
    d.routeCamera.endArrival('direction change');
    // The selection moves to the matching stop on the other side, so its next bus stays on the map.
    // On a route opened near the rider, their nearest stop leads to the other direction's nearest.
    const { near, selectedOccurrence: from } = this.route;
    const nearest =
      from === null || from === nearestOccurrence(detail, this.route.direction, near) ? nearestOccurrence(detail, direction, near) : null;
    const occurrence =
      select !== undefined && target.stops.some(s => s.occurrence === select)
        ? select
        : (nearest ??
          selectionAcrossDirections(
            d.catIndex(),
            d.catPlaces(),
            detail,
            { direction: this.route.direction, occurrence: this.route.selectedOccurrence },
            direction,
            {
              direction: this.route.contextDirection ?? this.route.direction,
              locationId: this.route.contextLocationId,
              stopId: this.route.contextStopId,
            },
          ));
    const next: RouteFrame = {
      ...routeSync(this.route, { kind: 'direction' }).state,
      direction,
      detent: d.detentOf(d.ctl.p),
      camera: d.snapshotCamera(),
      selectedOccurrence: occurrence,
      selectedStopId: occurrence === null ? null : (target.stops[occurrence]?.stopId ?? null),
    };
    // Changing direction changes this frame, not the navigation history.
    d.router.show(next, 'direction', { detail });
    if (occurrence !== null && this.route) {
      d.router.replace({ ...this.route, cameraIntent: 'arrival' });
      d.routeCamera.frameNextArrival(detail, 'direction change', d.detentOf(d.ctl.p));
      d.primeRouteFeed(detail.routeId);
    }
    const directionName = direction === 0 ? tr(d.uiLang(), '去程', 'Outbound') : tr(d.uiLang(), '返程', 'Inbound');
    const dest = target.destination;
    const label = dest
      ? tr(d.uiLang(), `已切換為${formatDestination(dest, 'zh-Hant')}`, `Now ${formatDestination(dest, 'en')}`)
      : tr(d.uiLang(), `已切換為${directionName}`, `Now ${directionName}`);
    const qualifier = dest && detail.directions[direction === 0 ? 1 : 0].destination === dest ? directionName : null;
    const notice = routeDirectionNotice(target, d.routeContextMatch(next, detail, direction), d.uiLang());
    d.announce(
      [label, qualifier, notice && `${notice.title} ${notice.description}`, d.routeCamera.partial ? d.partialFrameText() : null]
        .filter(Boolean)
        .join(' · '),
    );
    d.noteRecent(); // 最近 reopens the route the way it was last shown
  }
  /** A background index refresh must not close route mode or leave an old line/list on screen. */
  refresh() {
    const d = this.d;
    const current = this.route;
    if (!current) return;
    const detail = buildRouteDetail(d.catIndex(), current.routeId, d.uiLang());
    if (!detail) {
      d.routeArrivals.stop();
      d.installRouteSync(routeSync(current, { kind: 'refresh', stops: [], listScrollTop: 0 }));
      d.mapIntent.writeRoute({ overlay: null });
      d.routeCamera.clearFlags();
      d.updateRouteRecenter();
      $('routecaption').hidden = true;
      d.renderMissingRouteSheet(current);
      return;
    }
    const dir = detail.directions[current.direction];
    // The scroll event may not have reached the frame yet; preserve what is actually on screen.
    d.installRouteSync(
      routeSync(current, { kind: 'refresh', stops: dir.stops, listScrollTop: d.routeList.liveScroll() ?? current.listScrollTop }),
    );
    if (!this.route) return;
    d.routeArrivals.start(this.route, detail);
    d.renderRouteSheet(this.route, detail, true);
    d.drawRoute(detail, current.direction);
    const drawable = d.adapter.hasDrawableRoute();
    const contextOccurrence =
      d.routeContextMatch(this.route, detail, this.route.direction).occurrence ??
      nearestOccurrence(detail, this.route.direction, this.route.near);
    const plan =
      this.route.follow === 'auto'
        ? d.routeCameraPlan(
            detail,
            this.route.direction,
            contextOccurrence,
            d.detentOf(d.ctl.p),
            this.route.wholeRouteFrame === true,
            this.route.selectedOccurrence,
            this.route.camera,
          )
        : null;
    const focusPoint = d.routeFocusPointFor(detail, this.route.direction, this.route.selectedOccurrence, contextOccurrence);
    const focusVisible = d.routeFocusVisibleFor(this.route.camera, focusPoint, d.detentOf(d.ctl.p));
    d.mapIntent.writeRoute({ focusVisible });
    if (this.route.selectedFocus === true && this.route.selectedCamera !== focusVisible) {
      d.router.patch('route', f => ({ ...f, selectedCamera: focusVisible }));
    }
    d.routeCamera.truncated = drawable && plan?.truncated === true;
    d.routeCamera.setPartial(drawable && !this.route.selectedCamera && plan?.fitState === 'partial');
    d.updateRouteRecenter();
    d.updateNavControls();
  }
  closeToMap() {
    const d = this.d;
    d.ctl.cancelMotion();
    d.camera.stop();
    // Close leaves at the route frame's top-down camera, not a mid-ease pitched stop view from the 450 ms fit.
    const camera = this.route?.camera ?? d.snapshotCamera();
    d.flushPendingClose();
    d.router.closeToMap(camera);
    d.router.show(d.router.nav.current, 'close');
  }
}
