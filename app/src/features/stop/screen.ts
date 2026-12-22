// features/stop/screen: the stop screen (step 6.1): its mount (`applyStopFrame`, the router's stop destination), opening a stop
// (`selectPlace`, which pushes a stop frame and dispatches it through bootstrap.ts's applyNavigationFrame, so router.show bumps the epoch as
// before), another side (`selectLocation`), ↻ (`refreshStop`), the two closes (`closePlace`, the sheet sinking into the zero-state
// sheet; `closePlaceNow`, at once) and the unmount (`release`). The session is features/stop/controller's, the sheet's DOM
// features/stop/view's.
//
// Moved from main.ts with the bodies unchanged (recorded in the plan row): bootstrap.ts's objects and free functions come in through
// `StopScreenDeps` under their old names, so each body reads as before with `d.` in front. The map adapter's bus hold, the follow
// view's suspend, the map card, the ◎ mode, the card → route entry, the live buses, the camera helpers and navigation stay in bootstrap.ts.

import type { Router } from '../../shell/router';
import type { SceneController } from '../../ui/controller';
import type { CameraSnapshot, Detent, MapFrame, NavigationFrame, StopFrame } from '../../core/navigation';
import { MAP_VIEW, openStopMapCamera, type Camera } from '../../core/scene';
import { drawerHeight } from '../../core/drawer';
import { nameFor, tr, type Lang } from '../../core/i18n';
import type { Place, StaticIndex } from '../../core/types';
import type { MapIntentStore, StopLayersIntent } from '../../presentation/map-intent';
import { sceneAnchor, sceneOpen, type CameraDirector } from '../../presentation/camera-director';
import type { GeoBundles } from '../../services/geo-bundles';
import { byFocusKey, firstVisible, focusControl, focusQuietly } from '../../ui/focus';
import type { StopController } from './controller';
import type { StopSheetView } from './view';
import { busiestLocation, flatOverStop, stopDetent } from './model';
import { $ } from '../../ui/dom';

/** No stop open: the sides, islands and crossings cleared (the lanes stay: the free map's card in view draws them too). */
export const NO_STOP_LAYERS: Partial<StopLayersIntent> = { sides: { locations: [], selectedId: null }, islands: [], crossings: [] };

export type StopMountReason = 'navigate' | 'back' | 'close' | 'refresh';

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface StopScreenDeps {
  router: Router;
  stopSession: StopController;
  stopView: StopSheetView;
  ctl: SceneController;
  /** The zero-state sheet (features/home's HomePanel, by shape: features/stop imports no other feature). */
  home: { visibleHeight(): number; showStop(locId: string, at: { lat: number; lon: number }): void; enter(): void };
  sheetInput: { cancel(): void };
  searchCtl: { closeTransient(): void };
  /** What the map shows (presentation/map-intent): the stop screen writes the stop slot and clears the route's overlay. */
  mapIntent: Pick<MapIntentStore, 'writeStop' | 'writeRoute'>;
  geo: Pick<GeoBundles, 'platformsFor' | 'lanesFor' | 'crossingsNear'>;
  layoutModel: { configureSheet(kind: 'stop', top: number): void; sizes(): { peek: number; main: number; full: number } };
  /** The camera director (step 3.5c): the stop's open camera and a side's anchor go through it. */
  cameraDirector: Pick<CameraDirector, 'request'>;
  /** The live buses (services/fleet) follow `place`, or none; the bus button stops waiting. */
  startBuses(place: Place | null): void;
  stopBuses(): void;
  /** bootstrap.ts `ALL_BUSES`: buses are shown everywhere, not only for the open stop (the stop's close keeps them). */
  allBuses(): boolean;
  /** Opening from the map, bus pushes to a native map wait for the sheet to rise (the adapter's bus layer, when it can hold). */
  holdBuses(): void;
  /** A ride owns the camera: a stop opening suspends it first. */
  riding(): boolean;
  suspendRide(): void;
  /** The map card (⋯ menu range), when one was made. */
  closeMapCard(): void;
  /** The ◎ cycle's mode (core/location/locate-cycle); a close drops it to free. */
  mapMode(): string;
  setMapMode(mode: 'free'): void;
  /** The place, or (its id changed with newer data) the one its boarding side belongs to now. */
  placeOf(placeId: string, locationId?: string | null): Place | undefined;
  catIndex(): StaticIndex;
  uiLang(): Lang;
  reportWindow(label: string, ms: number): void;
  clearNearby(): void;
  syncScreenState(): void;
  syncCurrentFrame(): void;
  syncHome(): void;
  syncSaveButton(): void;
  noteRecent(): void;
  paintYou(): void;
  updateCompass(): void;
  placeCompass(): void;
  updateNavControls(): void;
  sheetHandleLabel(): string;
  flushPendingClose(): void;
  cancelCardRouteEntry(): void;
  applyNavigationFrame(frame: NavigationFrame, reason: 'navigate' | 'close'): void;
  currentScreenFocus(): HTMLElement | null;
  topBarPx(): number;
  stopSheetPx(): number;
  onMapScreen(lon: number, lat: number): boolean;
  jumpToStop(at: [number, number]): void;
  stopTarget(p: Place, sel: string | null, top?: number, bottom?: number): Camera;
  cameraSnapshot(c: Camera): CameraSnapshot;
  snapshotCamera(): CameraSnapshot;
  detentOf(p: number): Detent;
  progressOf(detent: Detent): -1 | 0 | 1;
}

export class StopScreenController {
  constructor(private readonly d: StopScreenDeps) {}

  private nBusLoc(p: Place) {
    return busiestLocation(this.d.catIndex(), p);
  }

  frameFor(p: Place, locId: string | null, restore?: Partial<StopFrame>): StopFrame {
    const d = this.d;
    const target = d.stopTarget(p, locId ?? this.nBusLoc(p), d.topBarPx(), d.stopSheetPx()); // framed for the stop sheet's height
    return {
      kind: 'stop',
      placeId: p.id,
      locationId: locId ?? this.nBusLoc(p),
      tab: locId ?? this.nBusLoc(p),
      camera: restore?.camera ?? d.cameraSnapshot(target),
      freeCamera: restore?.freeCamera ?? (d.ctl.free ? d.cameraSnapshot(d.ctl.free) : d.snapshotCamera()),
      detent: restore?.detent ?? (d.router.mounted === 'stop' ? d.detentOf(d.ctl.p) : 'half'),
      cardsScrollTop: restore?.cardsScrollTop ?? 0,
      cardsScrollLeft: restore?.cardsScrollLeft ?? 0,
      focusKey: restore?.focusKey,
    };
  }

  /** The stop's unmount: the session, Back's pending focus and scroll, and the map's stop layers. */
  release(): void {
    const d = this.d;
    d.stopSession.release();
    d.stopView.pendingStopFocus = null;
    d.stopView.pendingStopScroll = null;
    d.mapIntent.writeStop(NO_STOP_LAYERS);
  }

  /** The router's stop destination (was applyStopFrame). */
  apply(frame: StopFrame, reason: StopMountReason): void {
    const d = this.d;
    const epoch = d.router.epoch; // bumped by router.show
    const homeTop = d.home.visibleHeight(); // the zero-state sheet's top edge, where an opening stop sheet starts to rise
    d.sheetInput.cancel(); // a drag of the sheet never outlives a destination change (the route's unmount drops the rest of its chrome)
    d.ctl.cancelMotion();
    const p = d.placeOf(frame.placeId, frame.locationId);
    if (!p) {
      const m: MapFrame = { kind: 'map', camera: frame.freeCamera };
      d.router.closeToMap(m.camera);
      d.router.show(d.router.nav.current, reason);
      return;
    }
    if (p.id !== frame.placeId) frame = { ...frame, placeId: p.id };
    if (reason !== 'refresh') d.clearNearby();
    d.syncScreenState();
    const prevLoc = d.stopSession.selLoc;
    // Never paint Stop B with Stop A's arrivals/source clock while B's first poll is still in flight (the session drops them).
    const { same, locationId: nextLoc } = d.stopSession.enter(p, frame.locationId);
    if (!same || nextLoc !== prevLoc) {
      $('cards').scrollTop = 0;
      $('cards').scrollLeft = 0;
    }
    d.router.mount('stop');
    // Opening from the map, bus pushes to a native map wait for the sheet to rise (its settle holds them too): the one startBuses asks for
    // samples every bus and sets up the simulator for the stop's (20–60 ms each on a phone), in the tap before the motion could start.
    if (!d.ctl.hasPlace) d.holdBuses();
    if (!same) d.startBuses(p);
    d.stopView.pendingStopFocus = reason === 'back' && frame.focusKey ? { placeId: p.id, key: frame.focusKey, epoch } : null;
    d.stopView.pendingStopScroll =
      frame.cardsScrollTop > 0 || frame.cardsScrollLeft > 0
        ? { placeId: p.id, locationId: nextLoc, epoch, top: frame.cardsScrollTop, left: frame.cardsScrollLeft }
        : null;
    d.router.replace({ ...frame, locationId: nextLoc, tab: nextLoc, camera: frame.camera });
    const top = d.topBarPx();
    // Sized from the viewport and the top bar as measured before the sheet was shown: before this open's DOM writes, so reading the
    // viewport and the safe areas lays out nothing new.
    d.layoutModel.configureSheet('stop', top);
    $('sheet').hidden = false;
    $('sheet').classList.remove('is-route');
    $('route-sheet').hidden = true;
    $('sheet').setAttribute('aria-label', tr(d.uiLang(), '站位到站資訊', 'Boarding side arrivals'));
    $('handle').setAttribute('aria-label', d.sheetHandleLabel());
    d.searchCtl.closeTransient(); // a transient search overlay must not outlive its stop destination
    $('pname').textContent = nameFor(d.uiLang(), p.name, p.nameEn);
    d.stopView.renderTabs();
    d.stopView.renderCards(false);
    d.syncSaveButton();
    d.paintYou();
    d.updateCompass();
    d.mapIntent.writeStop({ sides: { locations: p.locations, selectedId: d.stopSession.selLoc, labels: d.stopView.locLabels() } });
    d.mapIntent.writeRoute({ overlay: null }); // Stop mode owns the map; the saved RouteFrame redraws on Back.
    const target: Camera = { ...frame.camera, center: [frame.camera.center[0], frame.camera.center[1]] };
    if (!d.ctl.hasPlace) {
      if (!d.onMapScreen(p.lon, p.lat)) d.jumpToStop([p.lon, p.lat]);
      if (stopDetent(frame.detent) === 'half') d.stopView.prepareSheetSlide(homeTop || drawerHeight(1, d.layoutModel.sizes()));
      else d.stopView.endSheetSlide();
      void d.cameraDirector.request(sceneOpen('selection', target));
      d.ctl.free = { ...frame.freeCamera };
      if (stopDetent(frame.detent) !== 'half') d.ctl.settle(d.progressOf(stopDetent(frame.detent)));
      d.stopView.startSheetSlide();
    } else {
      d.ctl.free = { ...frame.freeCamera };
      d.ctl.stop = target;
      d.ctl.setP(d.progressOf(stopDetent(frame.detent)));
      d.ctl.render();
    }
    history.replaceState(null, '', `#/stop/${encodeURIComponent(p.id)}`);
    // The first poll (its loading paint, or a kept answer's cards laid out) and the geometry lookups wait for the next frame: the tap's
    // task ends once the sheet is mounted and its rise and the camera have started.
    const here = () => epoch === d.router.epoch && d.router.mounted === 'stop' && d.stopSession.place?.id === p.id;
    requestAnimationFrame(() => {
      if (!here()) return;
      d.stopSession.arrivals.start(p);
      const ids = p.locations.map(l => l.id);
      void d.geo.platformsFor(ids).then(fs => {
        if (d.router.mounted === 'stop' && d.stopSession.place?.id === p.id) d.mapIntent.writeStop({ islands: fs });
      });
      void d.geo.lanesFor(ids).then(m => {
        if (d.router.mounted === 'stop' && d.stopSession.place?.id === p.id) d.mapIntent.writeStop({ lanes: m });
      });
      void d.geo.crossingsNear(p.locations).then(fs => {
        if (d.router.mounted === 'stop' && d.stopSession.place?.id === p.id) d.mapIntent.writeStop({ crossings: fs });
      });
    });
    d.stopView.restorePendingStopScroll(); // existing results (if any) can take the saved scroll now
    d.updateNavControls();
    requestAnimationFrame(() => d.placeCompass());
    if (reason === 'back')
      setTimeout(() => {
        if (epoch !== d.router.epoch || d.router.mounted !== 'stop' || d.stopSession.place?.id !== p.id) return;
        d.stopView.focusPendingStop();
        if (d.stopView.pendingStopFocus) return; // keep the saved card key until arrivals render
        const active = document.activeElement;
        const transient =
          !active ||
          active === document.body ||
          active === document.documentElement ||
          (active instanceof HTMLElement && (active.id === 'routeback' || active.id === 'stopback'));
        if (transient) {
          // Map-opened stops have no saved focusKey; keep keyboard/AT focus inside the restored stop.
          const target =
            (frame.focusKey ? byFocusKey($('tabs'), frame.focusKey) : null) ?? firstVisible(d.stopView.stopSheetFallback(), $('cards'));
          focusControl(target, false);
          $('sheet').scrollTop = 0;
        }
      }, 0);
  }

  /** A high-level stop opening (map tap, home, search result, route row). It records the previous destination. */
  selectPlace(id: string, locId?: string): void {
    const d = this.d;
    d.reportWindow(`open ${d.placeOf(id)?.name ?? id}`, 700); // perf builds: what the opening's frames went on (its 520 ms settle, not a close after it)
    if (d.riding()) d.suspendRide(); // before ctl.free is read below: the stop's Close-to-map camera must not be the pitched ride camera
    d.closeMapCard();
    const p = d.placeOf(id);
    if (!p) return;
    d.flushPendingClose();
    const samePlace = d.stopSession.place?.id === p.id;
    const nextLoc = locId ?? (samePlace ? d.stopSession.selLoc : null);
    // Same mounted stop keeps its map; a different mounted stop gets a fresh top-down B anchor.
    // From map/search the live camera is the truth: ctl.free can be stale after Close. A stop off screen (search, #/stop link)
    // gets a map view at the stop instead, the same view applyStopFrame jumps to, so dragging the sheet down reveals it.
    const bTarget = !samePlace && d.stopSession.place ? d.stopTarget(p, nextLoc ?? this.nBusLoc(p)) : null;
    const free: CameraSnapshot =
      samePlace && d.ctl.free
        ? d.cameraSnapshot(d.ctl.free)
        : bTarget
          ? { center: [bTarget.center[0], bTarget.center[1]], zoom: MAP_VIEW.zoom, pitch: MAP_VIEW.pitch, bearing: MAP_VIEW.bearing }
          : openStopMapCamera(d.snapshotCamera(), [p.lon, p.lat], d.onMapScreen(p.lon, p.lat));
    d.syncCurrentFrame();
    const frame = this.frameFor(p, nextLoc, { freeCamera: free });
    d.router.push(frame);
    d.applyNavigationFrame(d.router.nav.current, 'navigate');
  }

  /** Close-to-map always clears the exploration history; Back is the control that preserves it. */
  closePlaceNow(): void {
    const d = this.d;
    d.closeMapCard();
    if (!d.allBuses()) d.stopBuses();
    const camera = d.router.mounted === 'route' ? d.snapshotCamera() : d.ctl.free ? d.cameraSnapshot(d.ctl.free) : d.snapshotCamera();
    d.stopSession.release();
    d.router.settle();
    d.ctl.exitStop();
    $('sheet').hidden = true;
    d.router.mount('map');
    d.mapIntent.writeStop(NO_STOP_LAYERS);
    d.mapIntent.writeRoute({ overlay: null });
    d.router.closeToMap(camera);
    d.applyNavigationFrame(d.router.nav.current, 'close');
  }

  closePlace(): void {
    const d = this.d;
    d.cancelCardRouteEntry();
    const hadFocusInSheet = $('sheet').contains(document.activeElement);
    // The map flattens in place over the side being left, which becomes the zero-state sheet's card 0 (docs/stop-sheet-peek-design.md).
    const left = d.stopSession.selLoc ? d.catIndex().locations[d.stopSession.selLoc] : null;
    if (left) {
      // Off you now: ◎ locates again (rather than toggling 3D), and no fix pulls the camera back to you mid-close.
      if (d.mapMode() !== 'free') d.setMapMode('free');
      d.ctl.free = flatOverStop(left, d.ctl.free?.zoom);
    }
    const camera = d.ctl.free ? d.cameraSnapshot(d.ctl.free) : d.snapshotCamera();
    if (!d.allBuses()) d.stopBuses();
    d.stopSession.leave();
    const closeMs = d.ctl.closeTo(); // the sheet and the map in one movement; the stop is left when it ends
    history.replaceState(null, '', location.pathname + location.search);
    const sheet = $('sheet');
    const finish = () => {
      sheet.classList.remove('is-leaving');
      if (d.stopSession.place) return d.syncHome(); // a stop opened inside the window: the zero-state sheet leaves again
      d.router.settle();
      d.ctl.exitStop();
      $('sheet').hidden = true;
      d.paintYou();
      d.updateCompass();
      d.mapIntent.writeStop(NO_STOP_LAYERS);
      d.mapIntent.writeRoute({ overlay: null });
      d.router.closeToMap(camera);
      d.applyNavigationFrame(d.router.nav.current, 'close');
      // Focus must not fall to <body> with the sheet (keyboard, screen readers), but after a drag or a tap the ⋯ button gets no ring.
      if (hadFocusInSheet) requestAnimationFrame(() => focusQuietly(d.currentScreenFocus(), false));
    };
    d.router.deferClose(finish, run => {
      const timer = setTimeout(run, closeMs + 40);
      return () => clearTimeout(timer);
    });
    // One movement: the stop sheet sinks and fades in front while the zero-state sheet rises into its peek behind it, and the map flattens.
    sheet.classList.add('is-leaving');
    if (left) d.home.showStop(left.id, left);
    d.home.enter();
  }

  selectLocation(id: string): void {
    const d = this.d;
    d.cancelCardRouteEntry();
    if (!d.stopSession.selectSide(id)) return;
    $('cards').scrollTop = 0;
    $('cards').scrollLeft = 0;
    d.stopView.renderTabs();
    d.stopView.renderCards(false);
    d.syncSaveButton();
    d.noteRecent();
    d.mapIntent.writeStop({ sides: { locations: d.stopSession.place!.locations, selectedId: id, labels: d.stopView.locLabels() } });
    void d.cameraDirector.request(sceneAnchor('selection', d.stopTarget(d.stopSession.place!, id)));
  }

  /** ↻: a manual refresh of the open stop's arrivals (never overlapping a request or bypassing a backoff). */
  refreshStop(): void {
    const d = this.d;
    if (!d.stopSession.place || !d.stopSession.arrivals.manualRefresh()) return;
    d.stopView.renderCards();
  }
}
