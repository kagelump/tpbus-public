// The typed diagnostics surface for browser flows and the Developer options page (docs/architecture/app-shell.md#diagnostics-surface-replaces-windowtpbus).
// Refactor Phase 0 step 0.5. Dev builds and VITE_DEBUG=1 only, never observability. It is built from getters that exist today; the
// spec's epoch() and scene() come with the renderer host; journey() reads services/journey (step 5.4). `window.__tpbus` keeps every old key for the flows not yet ported, and gains
// `diagnostics` (this surface) and `legacy` (the old keys again, the name they keep once the typed surface takes over __tpbus). New flows
// use `__tpbus.diagnostics`.
import type { CandidateKey, JourneyEnd, JourneyStage, JourneyState } from '../core/journey-controller';
import type { Direction } from '../core/types';
import type { Lang } from '../core/i18n';
import type { NavigationState } from '../core/navigation';
import type { RefreshState } from '../core/refresh';
import type { ViewHook } from '../ui/view-hook';

export type MountedScreen = 'map' | 'search' | 'stop' | 'route' | 'plan';

/** The open stop: the place, the side selected (null: all sides), and the arrivals refresh as the sheet shows it. */
export interface StopDiag {
  placeId: string;
  locId: string | null;
  refresh: RefreshState | null;
  /** The last refresh changed nothing on screen. */
  unchanged: boolean;
  /** Arrivals are on screen. */
  hasResult: boolean;
}

/** The open route and its camera's frame flags (features/route/camera): `truncated`, the whole-route frame left distant stops out and
 *  offers frame-all; `partial`, the chosen frame cannot show every stop even at the minimum zoom. */
export interface RouteDiag {
  routeId: string;
  direction: Direction;
  truncated: boolean;
  partial: boolean;
}

/** The follow-a-bus ride in progress (ride mode), as far as a flow needs it: the route and direction, whether it is paused, and the
 *  rider's sticky zoom. Not the journey (D1: the follow view is not the journey); `journey()` comes with JourneyController and its get-off
 *  state. */
export interface FollowDiag {
  routeId: string;
  direction: Direction;
  paused: boolean;
  /** The rider's zoom while following, relative to the ride's own (the camera director's `sticky.followZoomOffset`, step 3.5e). */
  zoomOffset: number;
}

/** The Active Journey (services/journey): its stage, the trip, and the candidate routes with what retired them. */
export interface JourneyDiag {
  stage: JourneyStage;
  ended: JourneyEnd | null;
  trip: { routeId: string; direction: Direction; boarding: number | null; destination: number | null } | null;
  candidates: readonly (CandidateKey & { retired: string | null })[];
}

/** The journey's state as `journey()` reports it. */
export function journeyDiag(s: JourneyState): JourneyDiag {
  const t = s.trip;
  return {
    stage: s.stage,
    ended: s.ended ?? null,
    trip: t && { routeId: t.routeId, direction: t.direction, boarding: t.boarding, destination: t.destination },
    candidates: s.candidates.map(c => ({ ...c.key, retired: c.retired ?? null })),
  };
}

/** A follow view suspended by leaving its route (features/follow, step 2.4a): `held` while away, `armed` once Back returns to its route
 *  and before its first next bus decides. No vehicle id. */
export interface FollowSuspendDiag {
  state: 'held' | 'armed';
  routeId: string;
  direction: Direction;
}

/**
 * The GL JS backend's own objects (app/platform.ts `GlBackend`), for the GL mechanics checks of the browser flows and the perf scripts
 * (camera-settle, empty-overlay-sources, marker-subpixel, ride-off-route, style-rebuild, perf-buses, perf-ride, measure-session-load):
 * the MapLibre map and GlScene's stop, side label, bus and signal layers, read as they are (their fields are private in TypeScript and
 * read at runtime; a flow that reads one is marked GL-specific). Untyped here on purpose: the diagnostics surface does not import the
 * backend.
 */
export interface GlBackendDiag {
  readonly map: unknown;
  readonly stops: unknown;
  readonly labels: unknown;
  readonly buses: unknown;
  readonly signals: unknown;
  /** GlScene itself (its lane draw, last selected side, style rebuild state). */
  readonly scene: unknown;
  /** Launch timings of the base map's tiles in perf builds, else null. */
  tileSummary(): unknown;
}

/** One directional (TSDM) signal feature: its kind (`h` a head, `j` a junction pin) and its controller id (`d:` + the controller). */
export interface SignalFeatureDiag {
  k: 'h' | 'j';
  id: string;
}

/** Everything the surface reads and does, from bootstrap.ts (later the features that own each piece). */
export interface DiagnosticsDeps {
  nav(): NavigationState;
  mounted(): MountedScreen;
  stop(): StopDiag | null;
  route(): RouteDiag | null;
  home(): Readonly<Record<string, unknown>>;
  follow(): FollowDiag | null;
  followSuspended(): FollowSuspendDiag | null;
  view(): ViewHook | null;
  bridge(): unknown[];
  lang(): Lang;
  cameraAnimating(): boolean;
  signalFeatures(): readonly SignalFeatureDiag[] | null;
  gl(): GlBackendDiag | null;
  otaChecked(): boolean;
  journey(): JourneyDiag | null;
  openStop(placeId: string, locId?: string): void;
  openRoute(routeId: string, direction?: Direction): void;
  back(): void;
  closeToMap(): void;
  setLanguage(lang: Lang): void;
  dropSignalDirections(): void;
  planJourney(from: string, to: string): void;
  commitJourney(candidate: CandidateKey): void;
}

export interface Diagnostics {
  readonly version: 2;
  nav(): NavigationState;
  mounted(): MountedScreen;
  stop(): StopDiag | null;
  route(): RouteDiag | null;
  /** The home sheet's state (shown, detent, tab, origin, location). */
  home(): Readonly<Record<string, unknown>>;
  follow(): FollowDiag | null;
  /** A suspended follow view that Back to its route may resume; null when there is none. */
  followSuspended(): FollowSuspendDiag | null;
  /** The renderer-neutral view of the map (ui/view-hook.ts); null until the map is up. */
  view(): ViewHook | null;
  /** Native-map builds: the last messages across the renderer bridge; [] elsewhere. */
  bridge(): unknown[];
  lang(): Lang;
  /** The app's own camera animation is running: one it steps itself, a frame at a time (the web map's AppCamera), which `view().moving()`
   *  does not see. False where there is none. */
  cameraAnimating(): boolean;
  /** The directional (TSDM) signal features the map's signal layer draws now, after the signal channel's gate (presentation/signal-channel
   *  `signalGate`), read when asked: at the camera as it is. Null where the backend does not expose them (native) or the map is not up. */
  signalFeatures(): readonly SignalFeatureDiag[] | null;
  /** The GL JS backend's own objects (above), for GL-specific checks; null on a native renderer and until the map is up. */
  gl(): GlBackendDiag | null;
  /** This launch's OTA check has finished and the app-update note it leaves (if any) is painted (src/ota.ts otaAppReady). False
   *  where there is no check (the web, without the dev stand-in) and until then; a flow waits on it before asserting there is no note. */
  otaChecked(): boolean;
  /** The Active Journey; null where the page has no reminder runtime. */
  journey(): JourneyDiag | null;
  readonly actions: {
    /** Open a place's stop sheet; `locId` selects one side. (The spec's openStop(locId) needs a location-to-place lookup first.) */
    openStop(placeId: string, locId?: string): void;
    openRoute(routeId: string, direction?: Direction): void;
    back(): void;
    /** End a ride, close a route and close a stop: back to the bare map. */
    closeToMap(): void;
    setLanguage(lang: Lang): void;
    /** Take the directional (TSDM) signal bundle off the map, as if it had gone away. */
    dropSignalDirections(): void;
    /** Plan a journey between two stop locations (core/journey-candidates): its candidate routes. No screen offers this yet. */
    planJourney(from: string, to: string): void;
    /** Commit the journey to one of its candidates, as the rider. */
    commitJourney(candidate: CandidateKey): void;
  };
}

export function createDiagnostics(d: DiagnosticsDeps): Diagnostics {
  return Object.freeze({
    version: 2 as const,
    nav: () => d.nav(),
    mounted: () => d.mounted(),
    stop: () => d.stop(),
    route: () => d.route(),
    home: () => d.home(),
    follow: () => d.follow(),
    followSuspended: () => d.followSuspended(),
    view: () => d.view(),
    bridge: () => d.bridge(),
    lang: () => d.lang(),
    cameraAnimating: () => d.cameraAnimating(),
    signalFeatures: () => d.signalFeatures(),
    gl: () => d.gl(),
    otaChecked: () => d.otaChecked(),
    journey: () => d.journey(),
    actions: Object.freeze({
      openStop: (placeId: string, locId?: string) => d.openStop(placeId, locId),
      openRoute: (routeId: string, direction?: Direction) => d.openRoute(routeId, direction),
      back: () => d.back(),
      closeToMap: () => d.closeToMap(),
      setLanguage: (lang: Lang) => d.setLanguage(lang),
      dropSignalDirections: () => d.dropSignalDirections(),
      planJourney: (from: string, to: string) => d.planJourney(from, to),
      commitJourney: (candidate: CandidateKey) => d.commitJourney(candidate),
    }),
  });
}

/** Put the surface on `target.__tpbus`: the old keys stay, `diagnostics` and `legacy` are added. */
export function installDiagnostics<L extends object>(
  target: { __tpbus?: unknown },
  legacy: L,
  diagnostics: Diagnostics,
): L & { diagnostics: Diagnostics; legacy: L } {
  const hook = Object.defineProperties(legacy, {
    diagnostics: { value: diagnostics, enumerable: true },
    legacy: { value: legacy, enumerable: false },
  }) as L & { diagnostics: Diagnostics; legacy: L };
  target.__tpbus = hook;
  return hook;
}
