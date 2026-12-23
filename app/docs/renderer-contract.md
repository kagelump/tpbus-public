# Renderer Contract (v1, ratified 2026-11-30)

- **Status:** Architecture and product behavior **PM/TL-approved** (2026-11-29). **API v1 (`RENDERER_PROTOCOL_VERSION = 1`) ratified by PM/TL on 2026-11-30** ([§15](#15-v1-ratification-2026-11-30)), including the amendments in [§14](#14-v1-amendments-before-ratification-2026-11-30). The wire is protocol 2 since 2026-12-12 ([§19](#19-dynamic-context-channels-and-the-shared-dataset-refresh): a transaction carries only the context parts it replaces; route stop occurrences are their own part). The API freeze is decoupled from the quantitative budgets (§10), which are release gates. `NativeIOSRenderer` implements it on `main` with known visual parity gaps; GL JS and Android build against it.
- **North Star (2026-11-30):** the renderer owns more and more of the static transit data (stops and road shapes so far), and the bridge carries ids, references and changes ([§18](#18-north-star-the-renderer-owns-static-transit-data-2026-11-30)).
- **Companion product spec:** [docs/product-north-star.md](../../docs/product-north-star.md) is the canonical product direction (hero CUJs, product requirements, UX workshops, superseded scope). This document specifies the normative engineering contract (`TPBusRenderer`) that implements it.
- **Supersedes:** Earlier `AppMap` / `NativeAppMap` architecture notes in [native-map-spike.md](native-map-spike.md), and the iterative drafts v0.1–v0.4 in the design issue (consolidated here with superseded proposals removed).
- **Current shipped code vs. this RFC:** iOS runs `NativeIOSRenderer` directly via `RendererMapHost` → `ScenePresenter` → `TPBusRenderer` (legacy `NativeAppMap`, `NativeMapController`, `StyleProps`, `NativeMarker`, JS shadow camera, and dynamic ops bridge are deleted). Web, Android and `app/e2e` continue on GL JS `MapAdapter` while a conformance-tested `GlJsRenderer` is in place for the retirement of `MapAdapter`; `NativeAndroidRenderer` follows later.

---

## 1. Product north star, scope and non-goals

TPBus (**Dabala! / 搭巴啦！**) is a transportation utility for Taipei and New Taipei commuters, not a 3D city visualization or simulation experience. Show relevant, accurate transportation information with minimal user effort, latency and energy consumption. Visual sophistication is justified only by its informational value.

### Hero CUJs

1. **Pre-boarding glance (ETA signboard replacement):** Get the user as quickly as possible to their correct, intended boarding stop with trustworthy ETAs.
2. **Active Journey / In-transit alert:** End-to-end `Start` → `Stop` journey from X to Y (_when should I get off? how many more stops? how much longer?_), unifying in-app tracking (Smart Follow) with background get-off alerts and Live Activity.

### Platform strategy and parity

- **Functional and experiential parity, not pixel-perfect parity.** Every mobile platform delivers the same transit information, bus prediction semantics, camera intent, interaction rules, information hierarchy, freshness handling and low-power behavior. Backends may differ in resolution, meshes, projection implementation, animation execution, caching and frame scheduling.
- **Native mobile is primary:** **Native iOS first** (iPhone 11 Pro hardware floor), then **Native Android next** against the same typed contract.
- **Web / GL JS is 2nd-class** ("happens to work" for `/app/`, development, and `app/e2e` Playwright flows). `GlJsRenderer` implements the same `TPBusRenderer` contract so Android releases and browser flows remain unbroken until `NativeAndroidRenderer` ships, without letting GL JS constrain native rendering.
- **Hard cutover:** Coordinate the iOS switchover with a store release and `minNativeVersion` rather than maintaining multi-version bridge shims. Protocol mismatches fail explicitly.
- **i18n and accessibility:** Full bilingual support (`zh-Hant` / `en`) is required. Full accessibility mode is deferred, but the contract keeps semantic IDs, localized text, visibility/obscured state and selection events available so future accessibility work is never blocked.

### Agreed removals (pruned before or during migration)

Do not carry these into the new contract:

- **3D chase camera mode** (standardized on Smart Follow: 3D default, 2D in Low Power Mode)
- **`BuildingOccluders` and native building-outline bridge queries**
- **Continuous `p ∈ [0, 1]` frame-by-frame sheet-to-map scrubbing** and the **180° stop-entry spin**
- **`userview` GPS auto-facing** at stop open
- **Traffic signal uncertainty tiers, pulsing edge animations and `~N` clutter** (ship subtle context-gated binary display: shown vs. not shown)
- **WebView map-anchored overlays on native** (`NativeMarker`, WebView `<canvas>` bus/badge/chevron layers, 60 Hz `camera-model.ts` streaming)
- **Runtime style CRUD** (`StyleProps.swift`, `StateTemplates`, `global-state` folding, `setPaintProperty`, `addLayer`)
- **Multi-version native bridge backward-compatibility shims**

### Non-goals and decoupled UX workshops

- No generic MapLibre facade, public style/source/layer CRUD, synchronous `queryRenderedFeatures` emulation, historical `FrameToken` cache, or imperative `hitTest()` API.
- No routing, ETA fetching, bus prediction, journey detection, boarding confidence, alert scheduling, Live Activity or navigation decisions inside the renderer.
- No requirement to rewrite surrounding web UI natively, nor to support cold-offline launches (empty cache + no network is an error state).
- **Decoupled UX workshops** (do not hardcode as rigid renderer special cases):
  1. Zero-state launch & boarding-side disambiguation (top stop candidates bottom sheet replacing auto-open nearest favorite + `userview`).
  2. Stop-detail map presentation (fixed map vs. zoom/rotate vs. pan/zoom/rotate vs. inheriting the normal map view).
  3. Unified end-to-end Active Journey (`Start` → `Stop`) UX.

---

## 2. Ownership and dependency boundaries

| Concern                                                                                                                                                                                                                      | Owner                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Selected stop/route/bus, journey state, favorites, display eligibility, semantic priority                                                                                                                                    | Shared application (`JourneyController` / screen state)                   |
| ETA truth, missing/stale ETA messaging, feed/vehicle freshness, prediction & correction policy                                                                                                                               | Shared domain layer (independent of renderer)                             |
| Physical GPS/heading acquisition, permissions, accuracy, acquisition lifecycle                                                                                                                                               | Platform `LocationService` (outside renderer and journey runtime)         |
| Rider/journey position selection and future sensor/predictor fusion                                                                                                                                                          | `JourneyPositionEstimator` (outside renderer)                             |
| Background tracking, get-off notifications, Live Activity                                                                                                                                                                    | `RideReminderRuntime` (independent of renderer and WebView)               |
| Camera intent (what to frame, Smart Follow trigger events, sticky zoom/bearing, axis ownership, reduced motion)                                                                                                              | Shared camera policy                                                      |
| Projection-dependent camera fitting, actual camera state, native gestures, inertia, animations, presented projection                                                                                                         | Renderer                                                                  |
| What is shown and why (selection, emphasis, relevance), localized labels built from live data, display hierarchy, desired appearance & rendering preferences, and the geometry of any static data the renderer does not hold | Shared presentation & OTA design config                                   |
| Native styling execution, MapLibre style/source/layer IDs, collision/layout, tile caching, adaptive LOD/cadence, actual drawing                                                                                              | Renderer                                                                  |
| Native touch routing (via explicit UI occlusion rects) and touch-time screen-space hit resolution                                                                                                                            | Renderer                                                                  |
| The city's stop catalog on a backend that reports `stopCatalog` (every boarding side, its place, names and label weight; drawing and hit-testing them)                                                                       | Renderer, from a catalog shipped in the app and built from the seed (§17) |
| The road shapes on a backend that reports `routeShapes` (resolving a route line's shape reference to points, and a bus path's to points and metres)                                                                          | Renderer, from the app's own `route-shapes*.json` (§17)                   |
| Sheet layout, controls, navigation, ETA truth UI, error text, tap ambiguity UX                                                                                                                                               | Shared UI                                                                 |

### Architectural invariants

1. **Disposable renderer:** Destroying, suspending or replacing the renderer must never invalidate ETA data, interrupt an Active Journey, stop `LocationService`, or cancel background get-off alerts. On recovery, shared code attaches a new renderer (new `generation`) and replays the latest desired `SceneSnapshot`.
2. **State vs. commands:** Replayable, coalescible desired scene state (`SceneTransaction`) is strictly separate from one-shot `CameraCommand`s with identity and terminal outcomes. Replaying a scene snapshot never resets a manually moved camera or replays old camera commands.
3. **No per-frame JS/native projection sync:** Every map-anchored pixel on native is rendered natively. Do not stream camera poses at 60 Hz across the bridge or maintain a JS mirror of MapLibre internals for correctness.
4. **Enforced module boundaries (`npm run presubmit`):** `npm run presubmit` (via ESLint import rules and typecheck; CI runs it again after merge) is the gate:
   - Domain and presentation modules **cannot** import concrete renderer implementations or MapLibre/platform SDK internals.
   - `renderer-api` **cannot** import platform SDKs or MapLibre types.
   - Concrete backends (`NativeIOSRenderer`, `NativeAndroidRenderer`, `GlJsRenderer`) may import their respective SDKs.
   - Only the composition root instantiates/selects the concrete renderer.
5. **The renderer owns static data; the bridge carries references and changes (North Star, §18):** static transit data (stops, road shapes, and more over time) ships with the renderer, built from the same pipeline as the page's copy. The bridge carries ids, references and what changes. Each dataset has a capability, so a backend without it receives the data inline.

---

## 3. Core TypeScript contract surface (illustrative; normative types in `src/renderer-api/index.ts`)

The sketches below are illustrative; the normative v1 types and field encodings are [`src/renderer-api/index.ts`](../src/renderer-api/index.ts) (ratified, §15). All domain types reuse existing repo identifiers where possible, carry zero MapLibre or DOM types, and use explicit units: WGS84 `[lon, lat]` degrees, distances in metres, bearings clockwise from north in degrees, screen positions and insets in logical points (CSS px / iOS pt / Android dp), and explicit namespaced IDs (`tpe:` / `ntpc:`).

```ts
export interface TPBusRenderer {
  initialize(config: RendererConfig): Promise<RendererCapabilities>;
  /** Enqueue desired scene state (no render wait). Revisions strictly increase per generation. */
  update(transaction: SceneTransaction): void;
  requestCamera(command: CameraCommand): void;
  cancelCamera(commandId: string): void;
  subscribe(listener: (event: RendererEvent) => void): () => void;
  suspend(): Promise<void>;
  resume(snapshot: SceneSnapshot): Promise<void>;
  dispose(): Promise<void>;
}

export interface SceneSnapshot {
  /** Monotonically increasing shared-app interaction context epoch (see §6). */
  contextEpoch: number;
  viewport: Viewport;
  basemap: BasemapState;
  context: TransitContext;
  fleet: FleetState;
  signals: SignalState;
  location: LocationPresentation;
  interaction: InteractionPolicy;
  profile: RenderProfile;
}

/**
 * Explicit replace-per-channel semantics (except fleetPaths upsert/pinning, see §7).
 * Missing channel = unchanged; empty collection / null inside a channel = clear.
 */
export interface SceneTransaction {
  revision: number;
  contextEpoch?: number;
  replace: Partial<Omit<SceneSnapshot, 'contextEpoch'>>;
}

export interface Viewport {
  widthPt: number;
  heightPt: number;
  /** Steady-state safe-area and chrome insets. (The ODbL attribution sits in the screen's bottom-left corner instead, under the sheet when it is up, as the GL JS map's compact control does.) */
  framingInsets: Insets;
  /** Solid UI rects that keep touches out of the map: every visible piece of page chrome, measured from the DOM rather than a named list; the whole screen while a menu or modal dialog is open (a tap outside closes it). */
  inputExclusionRects: readonly Rect[];
}

export interface BasemapState {
  theme: ThemeId;
  language: 'zh-Hant' | 'en';
  landmarkPriority: 'normal' | 'subdued';
}

export interface TransitContext {
  routes: readonly RouteGeometry[];
  /** Every boarding side, or, to a renderer that reports `stopCatalog`, only the sides whose look depends on what is open (§17). */
  stops: readonly StopPresentation[];
  highlights: readonly SemanticHighlight[];
}

export interface InteractionPolicy {
  pan: boolean;
  zoom: boolean;
  /** Always true on interactive map views. */
  rotate: boolean;
  /** The two-finger tilt gesture: on while browsing (as GL JS's touchPitch), off on route and follow views; a tilt settles on the nearer `TiltLevel`. */
  pitch: boolean;
  /** Double-tap and double-tap-drag zoom, transit targets included; while on, a semantic tap waits out the double-tap interval (§6). */
  doubleTapZoom: boolean;
  anchorGesturesToCenter?: boolean;
}

export interface RenderProfile {
  /** Effective low power = OS battery saver OR explicit app setting. */
  power: 'normal' | 'low';
  /** 'obscured' stops visual drawing and hides underlying map from accessibility tree. */
  visibility: 'visible' | 'obscured';
  detail: 'adaptive' | 'simplified';
  motion: 'standard' | 'reduced';
}
```

### Capabilities and optional diagnostics

`RendererCapabilities` reports only properties that affect product/presentation choices — never GL JS method presence, raw projection matrices, or `fovDeg` (the renderer owns projection-dependent fitting locally; see §4). Examples: native close-up 2.5D vehicle support, supported tilt levels, persistent offline storage support, whether the renderer draws the city's stops from its own catalog (`stopCatalog`, §17), whether it holds the app's road shapes (`routeShapes`, §17), whether it wants the web map's signal look on each head (`signalDetail`: GL JS; `SignalHead.look`, the balls and every movement's light including unknown and flashing, and whether a selected route uses the head; the host then also sends heads whose state is unknown, with no `phases`, stands a ride's heads on kerb posts, and sends the heads again whenever their look changes, so the renderer reads only a countdown from the windows; native renderers do not set it and get the binary heads), whether it carries on its camera's movement for a continuing camera command (`continuousCamera`: GL JS), and whether it wants the web map's bus detail on each track (`vehicleDetail`: GL JS; the bus's own livery, `bodyHex` and `stripeHex`, and its recent GPS reports, `reports`, the faint trail; native renderers do not set it and are sent none of them). Mandatory native capabilities cannot be silently disabled by a capability flag; any permanent feature downgrade requires explicit PM sign-off.

Performance and E2E instrumentation (redraw attribution, presented frame intervals, overlay anchor probes, presented revision, effective clamped rendering preferences, map source writes per source as `transitSourceWrites` and `transitSourceFeatures`) lives on a separate optional `RendererDiagnostics` interface outside the mandatory product `TPBusRenderer` surface so `npm run perf:ios` and `app/e2e` can inspect execution without leaking internal machinery into application code.

---

## 4. Camera precedence, framing and reduced motion

### Ownership split

- **Shared camera policy** owns _what_ to frame, _when_ to reframe (meaningful Smart Follow events), sticky user zoom/bearing preferences, allowed mutable axes, target priorities (`required` vs. `preferred`), and reduced-motion policy.
- **Renderer** owns projection-dependent geometric fitting, actual camera state, native animations, gesture recognition and inertia. The renderer **never** exposes FOV or projection matrices to TS merely to duplicate fitting math, and Smart Follow product policy is **never** duplicated in Swift or Kotlin.

```ts
export type TiltLevel = 'flat' | 'tilted';
export type CameraAxis = 'center' | 'zoom' | 'bearing' | 'tilt';

export interface CameraAxes {
  center: LonLat;
  zoom: number;
  bearingDeg: number;
  tilt: TiltLevel;
}

export interface FitTarget {
  points: readonly LonLat[];
  priority: 'required' | 'preferred';
}

export interface FitConstraints {
  mutableAxes: readonly CameraAxis[];
  preferredZoom?: number;
  zoomRange: { min: number; max: number };
  /** Maximum automatic zoom-out from sticky preferredZoom before shedding preferred targets. */
  maxAutoZoomOut?: number;
  bearingDeg?: number;
  tilt?: TiltLevel;
}

export interface CameraCommand {
  id: string;
  contextEpoch: number;
  source: 'selection' | 'recenter' | 'smartFollow' | 'restore';
  target: { kind: 'axes'; axes: Partial<CameraAxes> } | { kind: 'fit'; targets: readonly FitTarget[]; constraints: FitConstraints };
  /** Optional target insets animated atomically with the camera for coordinated sheet transitions. */
  framingInsets?: Insets;
  transition: { kind: 'instant' } | { kind: 'animate'; durationMs: number; continues?: boolean };
}
```

`continues` (only to a renderer that reports `continuousCamera`): the command carries on a continuing command still in flight, superseding it without stopping the camera, at a constant speed, so a stream of them (the compass heading, many a second) is one movement (GL JS: MapLibre's `easeId`). A renderer without the capability gets such a stream one ease at a time from the host (`CameraDriver.easeChained`).

### Precedence rules (approved: bounded automatic zoom with axis-specific ownership)

1. **Normal map:** Manual pan, zoom and bearing persist indefinitely until an explicit context-changing action or recenter. Never recenter merely due to inactivity, data refreshes or viewport updates.
2. **Smart Follow:**
   - Meaningful journey events (e.g. route leg/stop/bend progression, recovery) may issue a reframe command.
   - **Manual pan** suspends automatic centering until explicit recenter or resume-follow.
   - **Manual zoom** updates a sticky user preference without necessarily disengaging follow.
   - **Manual bearing** is preserved unless a command explicitly claims the `bearing` axis. Two-finger rotation is always allowed on an interactive map.
   - **Tilt** is discrete (`'flat' | 'tilted'`): the app sets it, and where `InteractionPolicy.pitch` allows a tilt gesture the renderer settles it on the nearer level when the gesture ends, so the camera the app reads back is the one on screen. Low Power Mode forces `'flat'` and takes no tilt gesture.
   - **Active gestures immediately interrupt** in-flight automatic animations on the affected axes (or cancel the animation if per-axis interruption is unsupported). Never fight the user, and never retry an interrupted automatic reframe merely because a gesture ended.
3. **Bounded automatic zoom precedence during framing:**
   - First attempt to fit targets at `preferredZoom`.
   - If infeasible, permit automatic zoom-out within `zoomRange` and `maxAutoZoomOut`.
   - If still infeasible, prioritize `required` targets (e.g. rider / followed vehicle) over `preferred` secondary targets (e.g. next stop).
   - Restore `preferredZoom` on a subsequent meaningful framing event when feasible.
   - Automatic zoom adjustments **never overwrite** the stored sticky user preference.
   - _Initial UX investigation value:_ `maxAutoZoomOut` of at most **0.5 zoom levels** below sticky preference (provisional, subject to UX testing; not a ratified constant).
4. **Coordinated sheet/map transitions:** Sheet and map transitions express one discrete intent (`CameraCommand` with optional `framingInsets` animated natively in C++ alongside the camera). No per-frame TS camera interpolation. Initial candidate transition durations: 500–800 ms, tuned on real hardware.
5. **Reduced motion (normative):** Shared motion policy reads the OS reduced-motion preference (`RenderProfile.motion = 'reduced'`). Under reduced motion, the renderer executes shorter/simpler or instant functional framing without unnecessary rotation or decorative motion.
6. **Terminal outcomes:** Every accepted `CameraCommand` emits exactly one `cameraCommandEnded` event (`'completed' | 'interrupted' | 'superseded' | 'rejected'`), including across suspend/dispose/generation changes.

---

## 5. Location service, background ownership and rider visualization

### Authoritative platform `LocationService`

Establish **one authoritative location acquisition service per native platform** outside `TPBusRenderer` and outside journey/reminder UI. Web uses an equivalent browser-backed service. Replace independent location acquisition rather than duplicating it.

**Migration order (verify `bd5121cd` before extraction):**

1. Extract reusable physical location acquisition from `RideReminderRuntime`.
2. Make `RideReminderRuntime` consume `LocationService`.
3. Migrate native foreground Capacitor Geolocation consumers (`src/data/location.ts`) to `LocationService`.
4. Connect native renderer location visualization to `LocationService` instead of independent MapLibre location acquisition.
5. Remove redundant acquisition paths.

### Component ownership

- **`LocationService`:** Acquires physical observations (raw device GPS coordinates, accuracy, speed/course, compass heading), coordinates permissions, accuracy modes and acquisition lifecycle. Native-to-native delivery may feed native visualization directly without WebView round trips. The iOS and Android renderers draw the device dot and heading cone from their own subscription, so for `source: 'device'` the page's coordinate and heading only seed the first frame: `RendererMapHost` sends a device `location` when its kind changes (visibility, source, heading cone), not on every fix or compass reading. Sent on every compass reading, it was 25–50 updates a second on an iPhone. A journey estimate (`estimatedJourney`) is the page's own position and is sent on every change.
- **`JourneyPositionEstimator`:** Selects (and in the future may fuse) rider position and route progress. Preserves strict separation between **raw observed device GPS/heading**, **predicted vehicle position**, and **estimated rider/journey position** — never overwrites raw GPS with predicted or fused coordinates. Advanced multi-sensor fusion (GPS + bus trajectory + motion sensors) is explicitly deferred, not a migration requirement.
- **`JourneyController`:** Owns product journey state, boarding confidence, fallback rules and tracking policy.
- **`RideReminderRuntime`:** Owns background monitoring and get-off notification delivery independently of the renderer and WebView, subject to OS background execution limits. Live Activity and Smart Follow consume the appropriate journey-position source under shared policy.

### Approved contextual rider visualization

Shared policy computes `LocationPresentation` and passes it in `SceneSnapshot.location`; the renderer draws what is requested. Following a bus is **not** proof of boarding.

```ts
export interface LocationPresentation {
  source: 'device' | 'estimatedJourney';
  visibility: 'visible' | 'hidden';
  /** Show device compass heading cone when source === 'device' and heading is available. */
  showHeading?: boolean;
  /** Optional: an old or saved device fix, drawn grey until a fresh one. Sent to GL JS only for now; native renderers do not receive it. */
  stale?: boolean;
}
```

| User state                                    | Approved presentation                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Browsing / walking / waiting                  | Standard device GPS dot (+ heading cone when available)                                                       |
| Remotely following a bus                      | Standard device GPS dot + selected bus                                                                        |
| Confidently riding tracked bus                | Highlight the rider's bus; **hide** redundant device GPS dot                                                  |
| Tracked bus unavailable during Active Journey | Show valid estimated rider position or device GPS (preserve freshness/fallback policy; never fabricate a fix) |
| Disembarked                                   | Restore standard device GPS dot                                                                               |

MapLibre's built-in location component (`MLNMapView` / Android `LocationComponent`) is an **optional drawing implementation** fed from `LocationService`, not a mandatory independent location acquirer.

---

## 6. Semantic interaction and hit testing

- **Touch-time local resolution:** The renderer resolves hits locally at input time across both MapLibre-owned layers and the native transit overlay, using explicit `Viewport.inputExclusionRects` to keep sheet/control touches out of the map.
- **No imperative `hitTest()` or `FrameToken` cache:** Native emits one semantic `tap` event per tap gesture. Sheet drags, map pans, pinches, rotations and canceled touches must never synthesize a tap; a single user gesture produces at most one semantic action.
- **Tap latency & double-tap zoom (owner, 2026-11-30):** Double-tap and double-tap-drag zoom win everywhere, transit targets included: a double tap that starts on a stop zooms the map instead of opening the stop. A semantic `tap` is emitted once the double-tap interval has passed without a second tap (iOS: the semantic tap recognizer `require(toFail:)` MapLibre's double-tap and quick-zoom recognizers, as `MLNMapView` documents), about 0.3 s after touch-up. Where `InteractionPolicy.doubleTapZoom` is false, those gestures are off and a tap acts at once. Earlier v1 text had transit targets act immediately; on a phone that made a double tap on a stop open it.
- **Immediate press feedback:** Because the tap waits, the renderer gives local feedback at touch-down: the stop or route stop under the first finger glows (a soft disc in the selection colour under the marker). A second tap, a second finger, a pan or pinch, or 0.9 s without a tap puts it out; a landed tap fades it as the stop view takes over. It is renderer-local and crosses no bridge.
- **Deterministic candidate ordering:** Order hit candidates deterministically by semantic priority (`stop` / `routeStop` / `callout` > `vehicle` > debug `signal` > `map`), screen distance in logical points, and stable ID. Stops win over buses: a bus passes over a stop briefly, and the stop is what a rider taps on purpose. Before the app registers a bus action (route view), check tap targets near stops: a stop's hit area can be larger than a bus's, so a bus right under the finger may need a distance cap or a shared ambiguity cluster to stay tappable. Measured on iOS: a stop answers anywhere in a 44 pt box around its marker (±22 pt) or on its label; a bus answers within the larger of 24 pt and half its drawn length (twice life size close in: about 19 pt at the stop view's zoom 16.75, 31 pt at the ride's 17.5, 44 pt at 18). A bus dwelling at a stop therefore sits almost wholly inside that stop's box at stop-view zoom, and every tap on it opens the stop. A tap on the drawn bus body (inside its footprint, rather than near it) is the natural tie-breaker when the action lands. Application owns action dispatch and ambiguity chooser UX.
- **Actionable candidates only:** Before ranking, the application drops candidates it does not act on (for example a vehicle when no vehicle action exists), so a decorative target never swallows a tap on an actionable one beneath it. A `callout` candidate acts on the callout's `target`.

```ts
export type HitTarget =
  | { kind: 'stop'; placeId: PlaceId; locationId: LocationId; screenDistancePt: number }
  | { kind: 'routeStop'; routeId: RouteId; direction: 0 | 1; occurrence: number; locationId: LocationId; screenDistancePt: number }
  | { kind: 'vehicle'; id: VehicleId; screenDistancePt: number }
  /** Debug builds / Developer options page only — no consumer signal selection required. */
  | { kind: 'signal'; id: SignalId; screenDistancePt: number }
  /** A MapCallout; the application resolves it to the callout's target. */
  | { kind: 'callout'; id: string; screenDistancePt: number }
  | { kind: 'map'; coordinate: LonLat };

export interface TapEvent {
  kind: 'tap';
  interactionId: string;
  generation: number;
  sceneRevision: number;
  /** Echoed from the scene actually used for hit resolution. */
  contextEpoch: number;
  coordinate: LonLat;
  candidates: readonly HitTarget[];
}

/**
 * Optional (2026-12-11, the journey planner's dropped pin): one finger held ~0.5 s within ~10 pt, or a right-click. A renderer that
 * does not recognise long presses never sends it; the GL JS renderer does, the native renderers do not yet (next store release:
 * UILongPressGestureRecognizer at 0.5 s / 10 pt, Android GestureDetector.onLongPress). The release of a long press is not a tap.
 */
export interface LongPressEvent {
  kind: 'longPress';
  generation: number;
  contextEpoch: number;
  coordinate: LonLat;
  /** Where it landed in the map view, in CSS px / pt from its top left. */
  point: { x: number; y: number };
  candidates: readonly HitTarget[];
}
```

### `contextEpoch` vs. `generation` vs. `sceneRevision`

- **`contextEpoch`** (shared application owned, monotonically increasing): Increment **only** on changes that invalidate interaction meaning — selected stop/route/vehicle change, journey start/end, incompatible UI mode change. Do **not** increment on ordinary fleet/signal updates, camera gestures or routine scene revisions. Propagate via `SceneTransaction` (and `CameraCommand`) so the renderer always echoes the epoch of the scene actually used for hit resolution.
- **`generation`** (renderer lifecycle): Increments whenever a renderer instance is created or recreated.
- **Stale tap filtering:** Reject tap events carrying an obsolete `generation`, obsolete `contextEpoch`, or invalid target. Do **not** reject a valid tap solely because a newer fleet `sceneRevision` arrived in flight.

---

## 7. Transit, fleet synchronization and signals

### Information hierarchy and presentation

- **Priority order:** Selected bus / stop / active journey > relevant transit (route, boarding stops, stop labels) > other live fleet & orienting landmarks > decorative map detail.
- **Live buses are on by default.** Other buses and major orienting landmarks remain visible subject to zoom, collision and power constraints.
- **Initial release vs. future realism:** Schematic road/building layout with **native close-up 2.5D buses** (a few projected 2.5D boxes per bus in the native overlay, twice life size as the web canvas draws them, no 3D engine and no building occlusion; flat schematic buses in Low Power Mode). Further out, the focused and relevant buses stay small flat buses so their heading reads; the rest of the fleet renders as inexpensive dots. Contract types accept optional lane/path alignment and heading fields for future functional realism without requiring them now.
- **Static transit & labels (MapLibre built-in collision first):** MapLibre Native built-in layers and C++ symbol collision own static/settled geometry, stop icons, stop labels, route pills and signal heads. Where the renderer holds the data (§17, §18), it builds those sources from its own copy, once. Evaluate MapLibre built-in collision empirically on dense Taipei stop clusters before retaining any custom screen-space placement code.
- **Single decoupled native overlay (`TransitOverlay`, private to backend):** Owns only high-frequency animated elements that must tick without repainting the basemap: live buses (dots, close-up 2.5D/flat vehicles, route badge, next-bus chip) and 1-Hz signal countdown badges.
- **Stop-view lanes (2026-11-30):** `SemanticHighlight` lanes run from the stop outwards, cut to 180 m by the app (`TOKENS.lane.fadeLenM`; the web map draws the same channel since step 3.4g), with `towardStart` on an approach (buses drive towards the stop) and `widthMetres` where the road carries its own width; the selected side also has a `bay`. Backends draw them as the web map does: the selected side's road a wide pale wash with crisp edges in its palette colour, strongest at the stop and fading out along the lane (a line gradient on distance from the stop), plus the bay; the other sides a thin muted line. Chevrons point the way buses travel; the selected side's march. iOS draws the marching ones in the transit overlay, under the buses (`LaneChevronView`), so a march step never redraws the map, and leaves out chevrons where MapLibre has placed a pill, stop name or marker (re-tested when the map goes idle after the camera, the lanes or the callouts change); the other sides' still chevrons are a map symbol layer under the selected wash. iOS chevrons are deliberately bolder than the web map's tuned values (`LaneStyle.size`, `opacity`, `casingAlpha`; owner, 2026-12-01), as its stop view opens further out. They stand still in low power, with Reduce Motion, while obscured or suspended and in the background. Android draws lanes and bays as plain lines in the side's colour for now. Added 2026-12-02: on the free map, with no place open, the zero-state carousel card in view sends its side's lanes and bay the same way (selected, in the card highlight's palette colour `MARK_ACTIVE_COLOR`), so its chevrons march as in the stop view; no new field, and iOS needs no change. Added 2026-12-13: from z16 (`CARD_STREET_MIN_ZOOM`, re-checked when the map comes to rest) it also sends that side's `island` highlights (selected, in the same colour) and the `crossing` highlights within ~130 m, as the stop view does, so the crossings bundle loads only once a map at street zoom needs it; no new field, so no native change.
- **Stop-view islands and stops (2026-12-01):** `island` highlights carry the `colorIndex` of the open side they serve (the selected side's when they serve several) and `selected`; the app re-sends them when the open sides or the selection change. Backends draw them as the web map did: pale in the side's colour with a kerb in its deep colour, full strength for the selected side and half for the others, on the road under the buildings. While a stop is open the map shows only that place's sides: the other stops are hidden (they draw nothing, answer no tap and hold no label space), as on the web map. OSM's own bus stops and stations (POI class `bus`) never show on the basemap (`themeStyle`, and iOS also filters the bundled fallback style).
- **Stop-view crossings (2026-12-09):** `crossing` highlights are zebras on every backend, as the web map's `zebra` layer: a dashed line 3.6 m wide (dashes and gaps a quarter of the width, butt caps, opacity 0.92) in the theme's `marks.zebra` colour, on the road over the lanes. The native maps take the map theme's colour, as their whole style is in the map theme (the web map's stop view fades to the stop theme's). iOS (`CrossingStyle`, layer `tpbus-crossing`) takes it in its `basemapPaints` message (`native-theme-paints.ts`); Android (`CrossingStyle` in `TransitStyle.kt`) reads it from the compiled base style's root `metadata` (`NATIVE_ZEBRA_METADATA`), so a new or recoloured theme needs no store release.
- **Route view next bus (2026-12-01):** the next bus's road to the selected stop is drawn bold in the selection colour over the route line and under its stop dots and names, as the web map's approach path was. The app sends a `nextBus` highlight from the first stop ahead of the bus to the selected stop (re-sent only when the bus passes a stop) and the focused track's `approachToMetres` (where that line starts); the backend draws the moving rest, from the bus to there, with the bus (iOS: in the transit overlay). Not while riding.
- **Ride view road ahead (2026-12-01):** while riding, the route's own lines are not sent (main.ts `RIDE_HIDDEN_LAYERS`, `RendererMapHost.hideLayers`); the ride's `approach` highlight (the smoothed road ahead of the bus, or the whole route with `selected: false` while the bus is off it) is drawn in the selection orange on a white casing over where the route line was, widening with zoom as on the web ride. The raw road shape under it zigzagged at junctions and hid the orange line.
- **Free map: highlighted stops (2026-12-01):** with no stop or route open, the zero-state sheet highlights the side of its carousel card in view and every starred side. They go in `TransitContext.stops` as `role: 'relevant'` with a palette `colorIndex` (1 for the card in view, 2 for starred) and never `selected` or `focused`, so a backend draws them in that colour over the base layer without treating them as an open stop or dimming the rest. iOS needs no change for this: StopSplit's active layer draws them from zoom 11, named first. The web map draws the same sides in the same colours (`backends/gl-js/stop-layer.ts` states 7 and 8, the card in view with a glow). Not a contract change. Added 2026-12-02: `StopPresentation.glow` marks the card in view's side, which iOS draws with a soft glow under its dot (`tpbus-stop-glow-active`) while no stop is open; an optional field, so older binaries ignore it.
- **Stop view: buses that do not matter recede (2026-12-01):** the stop view draws every bus on screen. The buses heading for the open stop (its selected side, or any side while none is selected; the bus view's `approachingSides`, the stop scope's thresholds) go as `relevant`; every other bus as `context` with `muted: true`, which the backend draws faint (40% opacity, under the rest) and without its route label. The web map's stop view draws them the same way (backends/gl-js/bus-layer.ts takes `muted` from the same fleet channel, presentation/fleet-channel.ts `busLook`).
- **Bus update rate at rest (2026-12-01):** at rest the map draws nothing, so the overlay's update rate is what keeps the screen busy. Half a second after the camera last changed, and while no bus on screen fades in or out, the overlay moves its buses only as often as the fastest bus on screen needs to step at most 2 pt (`FleetCadence`: 1, 2, 4, 8 or 12 Hz, never above `RenderingPreferences`' rate for the view). Far out, or with the buses stopped, that is once a second. While the camera moves (gestures, eases) or a bus is followed (the ride and remote follow, whose camera eases every 350 ms; the interaction policy's `anchorGesturesToCenter`), the preference rate applies. Simulator, `profile` scenario, bus steps per second before → after: map at rest 10.1 → 6.2 (its buses were moving), stop 8.5 → 2.5, route 18.2 → 1.4, ride 17.8 → 14.4 (one run each). The stop view's lane chevrons march in 2 pt steps too (about 7 a second, was 20).
- **Pills keep off the route line (2026-12-01):** a pill on its own (not one of a place's boarding sides, which open away from each other) tries the octant round its stop with the least of the route line first, within about a pill's width (90 pt) and as the user sees the map: beside a north-south line, above an east-west one, the open side of a corner (`CalloutRing.clearOctant`). While riding, the road ahead stands in for the route lines. It orders the candidates only; MapLibre's collision still places the pill, so a crowded spot can still end up on the line.
- **Route direction chevrons (2026-12-03):** still white chevrons sit inside the solid route line every 72 px from zoom 14 (below that most stop pairs are too short to hold one), pointing the way the bus travels (each route line feature runs from one stop to the next), so the direction reads without the live buses. They take the line's opacity (stretches before your stop recede) and are left off the dashed approximate stretches. Each backend draws them from the route lines it already has (web `rt-chev`, iOS `tpbus-route-chev`, Android candidate `tpbus-route-chev`); they go with the route lines while riding. Not a contract change.
- **Route labels (2026-12-01):** a bus's route number is drawn as a map label (bold text in the bus's colour, a little darker, on a white halo), not a filled pill; the pill drew the eye more than the bus.
- **Labels avoid bus paths (debug experiment, iOS, 2026-12-01):** with the render profile's `labelsAvoidBusPaths` (`near`: the buses that matter here, by role: the focused bus, the route's buses, and in the stop view those heading for the open stop; `all`: every bus), the road each bus is about to drive (250 m) is an invisible collision obstacle placed before every label, pills included, so labels and pills move off it; it is left out within 60 pt of each pill's own stop, or a boarding side's pill could find no spot at all. Switched at runtime in the Developer options page (⋯ → Settings); off by default and in release builds.
- **Traffic signals (TSDM):** Subtle and context-gated (e.g., route/follow views). Binary display only: **shown** (all eligible timed signals, including unverified/weak) vs. **not shown** (no data, unscheduled, or contradicted). No uncertainty tiers, no pulsing edges, no `~N` clutter. Signal hit target is debug-only: the native renderers report a tapped head (its `SignalHead.id`) in every build, and the app acts on it only where it shows signal cards (`app/platform.ts` `signalCardsShown`, the GL map's switch), opening the card from the head's controller (`NativeSignalCoordinator.open`). Native may step displayed phase/countdown locally from authoritative timing data.
- **Trust hierarchy & freshness:**
  - **ETAs are load-bearing truth** and remain UI/domain owned; renderer or tile failure must never hide or corrupt ETA truth.
  - Spatial visuals (live buses, signals, your location) carry **no unnecessary visual clutter** in normal product mode: no confidence bands, age labels, evidence rings, pulsing or faded buses; a minimal conventional cue such as the greyed stale location dot is fine ([product north star](../../docs/product-north-star.md)).
  - Shared predictor owns authoritative trajectories and correction rules (pause/slow small errors, snap large errors, never artificially drive backward; cross-platform Swift/Kotlin/TS parity verified against shared golden fixtures).
  - City feed stale (~90 s without good update): drop stale city's buses (`tpe` or `ntpc` independently) and show an unobtrusive error **only when the failing feed affects what the user is viewing**. Recover automatically on fresh data.
  - Single silent bus in a healthy feed: hidden once silent past its hide limit, which is 1.5 × the longest of its last 3 report gaps, kept between 90 s and 150 s (90 s with no history). The shared fleet view computes this limit (`hideLimitS`, `core/prediction/scope.ts`; `DrawnBus.hideAfterS`) and the fleet channel publishes it as the track's `validUntilEpochMs` (the bus's last report plus its limit), so web, iOS and Android hide the bus at the same moment. The renderer dead-reckons until then, never beyond, and hides and reappears with a 250 ms fade at most, never a greyed or faded resting state: the web map's View fades over 250 ms (`VIEW.hideFadeMs`); the native renderers hide the bus plainly at `validUntilEpochMs` (allowed where a fade is costly natively), but a bus that reports again still fades in over their usual 600 ms (`BusSmoothing.fadeMs`, Android `FleetStore`) until a native release shortens it. During Active Journey when riding, the ridden bus is never hidden (the view pins it in every kind of scope, `FleetView.pin`, and its track is valid 30 s from each push). Past its limit it stays drawn where it was last placed but counts as gone: it is never picked as the next bus (the ride and its banner never switch to another vehicle, so the banner's next-bus time is dropped), the banner says it stopped reporting, the road-ahead line is muted and the ride camera holds. The device GPS dot stays shown as throughout a ride (§5, `remoteFollow`); there is no device-GPS camera fallback yet. Enforce `validUntilEpochMs` locally even if the bridge stalls, and re-evaluate freshness on foreground resume before displaying the fleet.

### Fleet synchronization protocol

Reuse `TrackFeed`'s existing low-frequency motion-transfer architecture (path polylines + compact Hermite/sampled motion knots covering ~30 s ahead), **not** its current correctness guarantees. Generation scoping, dependency validation, explicit recovery, bounded retention and replay are **new implementation work**.

```ts
export interface PathRef {
  generation: number;
  id: PathId; // e.g. `${pattern}~${counter}` within a generation; never mutated in place
}

export interface FleetState {
  /** Generation-scoped immutable path geometry upserts (bundled, on-demand or local working copy). */
  paths?: readonly MotionPath[];
  /** Full replacement snapshot of active vehicle tracks. */
  tracks: readonly VehicleTrack[];
}

export interface VehicleTrack {
  id: VehicleId;
  /** Present for route-matched tracks; omitted for off-route / unresolved point tracks. */
  pathRef?: PathRef;
  /** Used when pathRef is absent (off-route / unresolved vehicles, e.g. followed bus off route). */
  pointPosition?: { coordinate: LonLat; headingDeg?: number };
  role: 'focused' | 'relevant' | 'context';
  label: string;
  segments?: readonly MotionSegment[];
  validUntilEpochMs: number;
  correction: 'continuous' | 'snap';
}
```

Normative rules:

1. **Immutable generation-scoped path references, keyed by shape:** Within a `generation`, a path ID never maps to different geometry; geometry changes (e.g. road shapes loading) receive a new ID. The sender identifies a path by a stable shape key (route pattern plus shape version), not by object identity: every vehicle on the same shape shares one ID, and re-sending a track never re-mints or re-transfers geometry already delivered. Content hashing is an optional optimization for bundled-asset lookup or cross-session reuse.
2. **Atomic dependency validation and typed rejection:** Validate all referenced `pathRef`s before committing a fleet snapshot. If any referenced path is missing, emit a typed rejection — e.g. `{ kind: 'sceneRejected', generation, revision, reason: 'missingPath', missingPaths: string[] }` — and **retain the last valid fleet state** subject to ordinary track expiry. **Never silently skip vehicles due to missing path dependencies.** On rejection, the sender resynchronizes by replaying the missing paths together with the latest valid full track snapshot.
3. **Off-route / unmatched vehicles:** Vehicles with no matched route shape (`offRoute` / `unresolved`) use `pointPosition` (no `pathRef`) rather than being silently dropped.
4. **Bounded retention with pinning:** Bound renderer in-memory path storage and pin all paths referenced by active tracks. Coordinate eviction with sender knowledge (or resolve evicted paths from local bundled geometry) so geometry can be re-sent cleanly.
5. **Generation invalidation & coalescing:** Keep sender delivery knowledge strictly generation-scoped, and authoritative shape geometry separate from it. On renderer recreation, invalidate delivery state, re-mint the desired tracks' refs for the new generation, and include every required path in the initializing snapshot before presenting fresh tracks. Coalesce obsolete pending track snapshots without dropping required path dependencies. `FleetPathSync` implements the sender side (bounded shape retention that pins the current fleet's shapes).
6. **No new permanent path/track cache:** Preserve flexible geometry delivery (bundled assets, on-demand transfer, local working copies). The direction is bundled: a path on a road shape goes by reference to the renderer's road shapes (`MotionPath.shape`, §17); permanent disk caching applies to basemap tiles (§9), not transient fleet tracks.
7. **Clock anchoring:** Exchange absolute Unix epoch timestamps; map to a monotonic clock on receipt and re-anchor on resume or wall-clock jumps.
8. **Mandatory regression tests:** Changed geometry, missing dependency recovery, path eviction with pinning, snapshot coalescing, renderer recreation while JS survives (suspected existing bug to verify/reproduce), and track expiry during recovery.

---

## 8. Styling, appearance tokens and rendering preferences

- **Shared OTA design config owns desired look and tuning; renderer owns execution and safety limits.**
- **Compiled cross-platform MapLibre Style JSON** remains a renderer implementation artifact (private source/layer IDs; standard cross-platform MapLibre expressions, no `global-state` folding). It is **not** a domain API.
- **Two separate versioned schemas:**
  - **`AppearanceTokens`:** Vehicle palette, dot radius ramps in logical pt, badge typography/style, 2.5D vehicle dimensions, preferred close-up zoom.
  - **`RenderingPreferences`:** Preferred focused/contextual/low-power fleet sampling rates, adaptive detail/LOD preferences.
- **Validation, clamping and atomic activation:**
  - Validate the complete compatible set (Style JSON + `AppearanceTokens` + `RenderingPreferences` + schema versions) before coherent activation; **never partially mutate** on failure.
  - Each backend enforces its own resource/safety limits and owns effective runtime cadence/LOD. OTA config **cannot override** backend safety limits.
  - Valid out-of-range preferences may be clamped, with effective runtime settings exposed in diagnostics. Invalid or incompatible configs are rejected.
  - Persist the last successfully activated **last-known-good (LKG)** config set in local app storage, with bundled defaults as fallback and effective runtime settings in renderer memory.
  - All adaptive/OTA configurations must preserve mandatory product behavior, essential transit information, ETA integrity and approved degradation rules (including low-power flat buses and 2D Smart Follow).

---

## 9. Lifecycle, typed bridge, offline and recovery

```ts
export interface RendererStatus {
  generation: number;
  phase: 'initializing' | 'ready' | 'suspended' | 'recovering' | 'failed' | 'disposed';
  basemap: 'loading' | 'usable' | 'unavailable';
}

export type RendererEvent =
  | CameraEvent
  | TapEvent
  | LongPressEvent
  | { kind: 'status'; status: RendererStatus }
  | { kind: 'sceneApplied'; generation: number; revision: number }
  | {
      kind: 'sceneRejected';
      generation: number;
      revision: number;
      reason: 'missingPath' | 'invalidPayload' | 'staleGeneration' | 'internalError';
      missingPaths?: readonly string[];
      recoverable: boolean;
    };
```

- **Typed bridge:** Validate discriminated typed records on both sides (Swift `Codable` / Kotlin serialization backed by shared schema fixtures). No dynamic `string + unknown[]` operation arrays. Include protocol version, `generation`, `revision`, and command IDs. Direct WebKit message paths remain a private transport optimization.
- **Truthful status:** `sceneApplied` means the logical scene model was validated and accepted, not that all tiles downloaded or every surface presented. Basemap usability is reported independently. Never equate style-object existence with usable tiles.
- **Recovery:** Reject stale-generation messages; ignore obsolete revisions; cancel in-flight commands on generation change. Handle WebContent resets, native map recreation, style reload, background/foreground transitions, network drops and repeated `dispose()` without listener or timer leaks. On failure, recover by replaying the latest desired `SceneSnapshot` (without replaying old `CameraCommand`s).
- **Warm-offline basemap:** Taipei/New Taipei commuting is a bounded repeat-use area. Use persistent LRU tile caching (backend-specific implementation) plus bundled/cached style, font and sprite assets where permitted. Audit platform cache controls, disk quota, eviction and licensing before adding custom caching.
  - **Warm offline:** Previously visited areas render immediately without infinite load or retry loops; reconnect retries with backoff.
  - **Cold offline** (empty cache + no network): Report `basemap: 'unavailable'` as an error state while keeping stop/ETA UI independently usable.
- **Hard cutover:** Pair the new native binary with a compatible web bundle and `minNativeVersion` so incompatible OTA updates are blocked before invoking the new bridge.

---

## 10. Performance, quality freeze and release gates

**Approved direction:** Meaningful performance improvement over current `main`, not merely "no regression". Separate **feasibility evidence** (proving the architecture can meet ratified gates) from **production release acceptance** (completed implementation passing those gates). **No hardware benchmark results are claimed by this RFC.**

### Hard invariants (non-negotiable)

1. **Zero stationary basemap redraws** caused solely by vehicle motion or countdown ticks (legitimate map invalidations from tiles/style/camera are permitted).
2. **No sustained render loop** or ongoing bridge traffic for unchanged scenes.
3. **No visual drawing while backgrounded or fully obscured.**
4. **No per-frame JS/native projection dependency.**
5. **ETA truth and Active Journey execution are completely independent of renderer lifecycle.**
6. **At most one context transaction per task, and none for an unchanged context.** To a renderer without its own stop catalog, `TransitContext` carries every boarding side in the city (about 11,600 sides, 2 MB as JSON); to one with it, only the open place's sides (§17). The presenter coalesces the parts set during one task into one transaction, flushed before any other transaction or camera command (so ordering and epochs hold), and drops it when the context equals the one last sent. A renderer rebuilds only the parts that changed, and a stop open must not rebuild the city's stops: iOS draws them as a base layer that changes only with the places plus a small active layer for the sides whose look depends on what is open (`StopSplit`), with dimming and the base layer's exclusions as layer properties. Measured on the Simulator before this rule: one stop open sent eight whole contexts (five unchanged), about 1.3 s of native main thread during which the web view got no animation frames; on an A13 phone, about 0.4 fps.

### Provisional investigation targets (TL: release gates, ratified separately from the API; see §15)

- **iOS reference hardware (iPhone 11 Pro):** 60 FPS interactive target; presented frame interval **p50 ≤ 16.7 ms**, **p95 ≤ 25 ms**, **p99 ≤ 50 ms**.
- **Controlled gesture overlay alignment:** Anchor drift **p95 ≤ 2 logical pt**, temporal lag **≤ 1 presented frame**, zero persistent stationary misalignment or sustained detachment during pan/pinch/rotate.
- **Sustained ride:** 30-minute Smart Follow validation tracking thermal state and cadence.
- **Android hardware floor & budgets:** Established separately during Android feasibility spike.
- **Initial improvement objectives vs. matched current-`main` baseline:** **≥ 30% CPU reduction** and **25–40% energy reduction** (illustrative starting goals, **not** yet ratified release commitments; PM/TL finalize exact CPU, energy, thermal and memory thresholds after baseline measurement).

### Matched benchmark scenarios

Run matched recorded transit/camera workloads under identical hardware, brightness, environmental conditions and visual behavior:

1. Interactive browsing (5 min)
2. Stationary camera with live buses (10 min)
3. Normal-power Smart Follow (30 min)
4. Low-power Smart Follow (30 min)
5. Background Active Journey (30 min)

Collect CPU/GPU time, energy, memory, thermal state, presented frame intervals, input-to-present latency, overlay anchor alignment, bridge traffic, and **subsystem redraw attribution** (not FPS alone).

### Product quality gates and fallback governance

- **PM-owned product quality gates:** Native close-up 2.5D bus appearance, dense Taipei stop-label readability and priority of essential transit information, warm-offline usability.
- **PM/TL joint review:** Gesture and transition responsiveness; final energy and sustained performance budgets.
- **TL-owned gates:** Quantitative and functional conformance suite.
- **Fallback rule:** Keep overlay machinery private to the backend. If an independent overlay fails alignment or performance in the spike, investigate internal optimization/composition alternatives first (e.g. `MLNCustomStyleLayer` with stationary throttling, Android `TextureView` vs. `SurfaceView`). **Any permanent normal-power flat-only bus fallback or other mandatory feature downgrade requires explicit PM sign-off.** Approved adaptive thermal degradation and Low Power Mode downgrades remain allowed.

---

## 11. Conformance test matrix

Run shared domain and contract fixtures against a fake renderer, `NativeIOSRenderer`, `GlJsRenderer` (documented best-effort subset), and `NativeAndroidRenderer`, without relying on pixel-perfect screenshots as primary acceptance:

- **Camera:** Manual pan survives scene/fleet refreshes; two-finger rotation works; a tilt gesture (browsing only) settles flat or tilted; sticky zoom survives Smart Follow events and restores when feasible; bounded zoom-out never overwrites sticky preference; gestures interrupt animations; superseded/canceled commands emit exactly one terminal event; reduced motion honored; no continuous chase.
- **Interaction:** Immediate tap on transit targets; bare-map double-tap zoom; drag/pinch/rotate/sheet-scroll never synthesize taps; deterministic candidate priority; stale `generation` / `contextEpoch` rejected while ordinary newer fleet `sceneRevision` does not invalidate a valid tap.
- **Fleet:** Stationary basemap stays at 0 redraws on bus/countdown ticks; camera moves reproject without advancing bus sampling unnecessarily; snap/slow correction parity across TS/Swift/Kotlin golden fixtures; changed geometry, missing path rejection + resync, bounded eviction + pinning, coalescing, off-route point tracks, renderer recreation while JS survives, per-vehicle expiry, stale city feed isolation (`tpe` vs `ntpc`).
- **Location & rider visualization:** Contextual dot visibility across browsing, remote follow, confident riding (dot hidden), tracked-bus-unavailable fallback, and disembark; renderer destruction leaves `LocationService` and `RideReminderRuntime` uninterrupted.
- **Profile & config:** Normal ↔ low power switch mid-animation (OS battery saver OR app switch); 2D Smart Follow + flat buses; atomic OTA style/token/preference validation, clamping, rejection and LKG fallback.
- **Recovery & Hero CUJs:** Warm/cold offline, reconnect backoff, WebContent reset, native map recreation; ETA UI continues if renderer fails; Active Journey and get-off alerts survive renderer destruction and reattach cleanly.

---

## 12. Sequencing and next steps

1. **Consolidate & check in normative RFC** _(this document)_ and mark superseded spike/subsystem docs.
2. **Prune agreed obsolete functionality on `main`** (3D chase, `BuildingOccluders`, sheet scrubbing, 180° spin, `userview`, signal uncertainty tiers/pulsing) and capture a fresh physical-device baseline on iPhone 11 Pro.
3. **Draft contract + fake renderer, presubmit dependency restrictions and conformance fixtures.**
4. **Run iOS and Android feasibility spikes:** frame alignment & 2.5D vehicles on iPhone 11 Pro, Android `TextureView`/`SurfaceView` + `Canvas` sync, dense Taipei MapLibre built-in symbol collision, `LocationService` extraction (verifying `bd5121cd`), and reproducing/fixing the suspected fleet renderer-recreation bug.
5. **Freeze API** (done, §15). Quantitative budgets and any explicit PM product exceptions are ratified separately, as release gates.
6. **Implement `NativeIOSRenderer` + slim `GlJsRenderer`** (preserving production Android, `web/`, and `app/e2e`), delete `AppMap` and legacy bridge, and ship coordinated iOS store / `minNativeVersion` cutover; **`NativeAndroidRenderer`** follows against the frozen contract.
7. **Move static data into the renderer (North Star, §18):** stops, road shapes and fleet paths on iOS are done (§17). Next come stop-side geometry and a decision on signals, then the shared daily refresh. Android and GL JS adopt each capability on their own schedule.

## Ratified camera, ordering and input rules

These rules were freeze candidates and are ratified with v1 (§15); every backend must follow them. The [conformance suite](../tests/fixtures/renderer/conformance.ts) enforces the camera-event and ordering rules; insets and pad once are verified per backend against its own SDK. The initial iOS evidence records what still needs physical validation.

- **Camera events.** Emit `cameraGestureStarted` once when a recognized gesture first takes an axis. Emit `cameraGestureAxesChanged` only if a combined gesture takes more axes. Emit `cameraGestureEnded` once after the last owned axis settles, including inertia. Include the gesture ID, affected axes and actual camera checkpoint. A gesture that takes an animation's axis interrupts it, with whole-command interruption allowed where the backend lacks independent axes. The gesture event precedes the interrupted command's terminal event. A new command supersedes any in-flight command it replaces. Explicit cancel, suspend or dispose produces `interrupted`. Actual camera motion and tile loading remain separate. Generation teardown delivers terminal events before invalidating subscriptions. Command IDs are unique in the generation and repeated deliveries of the same ID are idempotent.
- **Restoration.** Persist a checkpoint after gesture settle or a terminal command with a material camera change. Keep sticky user zoom and bearing policy in shared state. For an in-place style rebuild or same-instance resume, retain the live camera. A fresh instance seeds from the most recent compatible checkpoint from the same interaction context. An explicit selection or recenter in a newer context takes precedence, and otherwise initial framing supplies the fallback. Persist camera axes and context identity, separate from scene state. Replay the latest desired scene by revision and rebuild required paths for the new generation. An interrupted animation's original command stays terminal.
- **Ordering.** Create a fresh generation before attaching an event listener or accepting transactions for a replacement backend. Drop old-generation commands and callbacks at the boundary. Within a generation, each transaction takes a strictly increasing revision and can advance the context epoch. A command is valid only for the applied context. Drain a context-changing transaction before issuing its commands. If an accepted transaction changes context, end the previous context's pending commands before publishing its `sceneApplied`. A newer same-context fleet revision can arrive after a legitimate tap, so validate a tap against the current generation, current context and target presence. A resync after rejection uses a fresh revision.
- **Insets and input.** A `CameraCommand.framingInsets` transition requests an endpoint and duration for the camera's framing band. The band has one driver at a time: a running camera command owns it (an animated one animates it and commits it when it ends), a gesture owns the camera, and `Viewport.framingInsets` re-frames the map only at rest. A viewport band that arrives during a command or a gesture applies when it ends. The sender issues a transition's command before the viewport carrying its band (`RendererMapHost.animateCamera`). Applied at once, a viewport band ahead of the command re-framed the map in one frame and left the animation nothing to move (the iOS jump when a stop closed, 2026-11-30). Update `Viewport.inputExclusionRects` from actual UI geometry in the same map-local logical coordinate system. The touch gate sees the latest committed rectangles independently of camera easing. Camera animation cannot turn a sheet drag or a canceled gesture into a tap.
- **Pad once.** A backend applies the framing insets exactly once, for instant and animated moves and for fits. SDKs can hold a standing inset and also accept per-move padding, and may add the two: MapLibre iOS adds `contentInset` to `edgePadding`, which double-padded animated moves and fits until fixed (route framing sat high). Each backend verifies its own SDK, with a check that a target lands in the middle of the band during and after an animated move, not only after an instant one.

## Legacy consumer inventory

| Area                           | Current consumers and behavior to carry over                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Composition and lifecycle      | `backends/gl-js/map-adapter.ts`, `src/app/platform.ts`, `backends/gl-js/map-kit.ts`, `backends/gl-js/map-gl.ts`, `ui/native-map/` and `backends/gl-js/map-rebuild.ts`. Own renderer creation, tile readiness/grid, attribution, language/theme, restoration and native bridge wiring. Keep style and lifecycle implementation behind the backend boundary.                                                                                                                       |
| Camera and navigation          | `main.ts`, `ui/controller.ts`, `presentation/app-camera.ts`, `core/fit.ts`, `core/smart-follow.ts` and route-fit/route-sync modules. Retain browse camera, recenter, selected-stop/route framing and meaningful Smart Follow events. Fit and gesture execution move to the backend.                                                                                                                                                                                              |
| Static transit                 | `backends/gl-js/map-adapter.ts`, `backends/gl-js/stop-layer.ts`. Boarding-side symbols, route/branch lines and stop occurrences, selected approach geometry, islands and crossings. Current label query/collision fallback lives in `core/stoplabels.ts` and `backends/gl-js/stop-layer.ts`. Evaluate built-in placement first.                                                                                                                                                  |
| Map-anchored DOM and canvas    | `backends/gl-js/labels.ts`, `backends/gl-js/route-focus.ts`, `backends/gl-js/bus-layer.ts`, `backends/gl-js/chevron-overlay.ts`, `backends/gl-js/signal-layer.ts`. Includes peek pin and boarding-side pills, route stop/terminus pills, the rider dot/cone, bus dots/solids and next-bus chip, chevrons and countdowns. `NativeMarker` currently positions DOM over the native map. Keep semantic content and priority in presentation. Move native drawing out of the WebView. |
| Collision and hit handling     | `core/stoplabels.ts`, `core/focusplace.ts`, `core/maptap.ts`, `core/single-tap.ts`, `backends/gl-js/labels.ts`, `backends/gl-js/route-focus.ts` and `map-adapter.ts`. Includes label obstacles from map chrome, peeking sheet, nearby signals, the focus bus and route line. Preserve distinct boarding-side IDs, repeated stop occurrences and ambiguity choice. Replace label/symbol screen queries with native placement and touch-time semantic hits.                        |
| Fleet, signals and diagnostics | `backends/gl-js/bus-layer.ts`, `ui/native-map/native-buses.ts`, `core/bus-track-feed.ts`, `backends/gl-js/signal-layer.ts`, `ui/perf-runner.ts` and `perf.ts`. Retain shared prediction, city and vehicle freshness, route context, signal clock and performance probes. Separate display cadence and diagnostics from application policy.                                                                                                                                       |
| Location and background        | `data/location.ts`, `data/location-tracker.ts`, `data/heading.ts` and native `RideReminderRuntime`. Transfer foreground and background clients to `LocationService` without coupling permission, notification or Live Activity lifetime to the renderer. ETA polling and route/arrival UI remain outside the renderer boundary.                                                                                                                                                  |

---

## 13. Implementation status & cutover notes

- **Frozen contract (`app/src/renderer-api/`):** Zero SDK/DOM imports (enforced by ESLint). `RENDERER_PROTOCOL_VERSION = 1` with typed `SceneSnapshot`, `CameraCommand`, `FleetPathSync`, `CameraStateTracker`, `StyleConfigStore` (atomic validation, clamping, LKG fallback), and reusable `runRendererConformanceSuite` verified across `FakeRenderer`, `NativeIOSRenderer`, `GlJsRenderer`, and pure Swift `BusOverlay` (`RendererCoreTests`, including shared `motion-golden.json`).
- **Physical iPhone 11 Pro pre-freeze probe evidence (`Ry’s Fennekin`, iOS 18.7.8):**
  - Overlay-to-basemap frame synchronization: `p50 = 0.00 pt`, `p95 = 0.00 pt`, `max = 0.00 pt`, `over2PtFrames = 0` across 84 animated pan/rotate frames and 69 60 Hz gesture frames (meets provisional `p95 <= 2 pt` and `<= 1` frame lag targets).
  - Stationary 120-vehicle fleet with close-up 2.5D vehicle quad, badge, and 1-Hz countdown over 5 s: `overlayTicks = 157`, `mapRenders = 0`, `thermal = 0`.
  - Native camera fitting & gesture interruption: `inside = 3/3`, `contentInsetPersisted = false` (so `NativeRendererController` coordinates `setContentInset` explicitly with `edgePadding`), gesture interruption `stoppedBeforeTarget = true` (`remainingM = 774`).
  - Instruments `xctrace` capture reliability on iOS 18.7.8 fixed by activating `devicectl device info ddiServices` in `app/scripts/perf-ios.mjs`.
- **iOS implementation (`NativeIOSRenderer` + `LocationService`):**
  - Native Swift: `LocationService.swift` (single process-scoped `CLLocationManager` shared by foreground `TPBusLocation` and background `RideReminderRuntime`), `Renderer/TransitOverlayView.swift` (decoupled `CALayer` fleet/2.5D/badge/countdown overlay with adaptive `CADisplayLink` and 0 stationary basemap redraws), `Renderer/NativeRendererController.swift` (compiled private `tpbus-*` layers, built-in symbol collision, native fit/gestures/interruption, touch-time semantic hits, 150 MB warm-offline cache), `Renderer/TPBusRendererPlugin.swift` (typed `Codable` bridge + `WKScriptMessageHandler`), and `BusOverlay` (`WireProtocol.swift` + `RendererCore.swift`).
  - Deleted legacy iOS stack: `ios/App/App/NativeMap/*` (`NativeMapController`, `NativeMapPlugin`, `NativeBuses`, `StyleProps`, `ObjCTry`), `src/ui/native-map/*`, `src/core/{camera-model,native-ops,native-style,bus-track-feed}.ts`, and their legacy tests.
- **Cutover and GL JS retirement coordination:**
  - Because the iOS bridge moved from `NativeMap` to typed `TPBusRenderer` (`protocolVersion = 1`) and `TPBusLocation`, shipping iOS requires a **coordinated store binary release** with `app/native-version.json` / `minNativeVersion` bumped via `npm run release` (never OTA-only, never hand-edited).
  - Web, Android and `app/e2e` run on `GlJsRenderer` behind the renderer host since step 3.6d; step 3.7 deleted `MapAdapter`/`AppMap`.
  - GL JS draws its buses from the scene's tracks (#617): the host's fleet coordinator sends them as to native, `GlJsRenderer` validates and commits them, and the GL bus layer moves each bus along its track with the native renderers' motion (`core/fleet-motion.ts`, the port of Android's `FleetStore`: Hermite knots, 600 ms fades, a glided correction under 150 m, never backwards) and draws it on its canvas from MapLibre's `render` event. Its framing watches read the same tracks. The route view's next-bus line is the scene's `nextBus` highlight under the stop dots, as on native; the canvas draws only the bus's own road to the first stop ahead. GL JS draws its signal heads from the scene's too (#617): the host's signal coordinator (`NativeSignalCoordinator`) picks them on every backend (the TOKENS.signal gate; on GL over the whole map view rather than the framing band, as the web map always did), adds each head's web map look for `signalDetail`, re-evaluates them every second while any is drawn and sends them only when what they show changed. The GL signal layer draws them (chevrons or realistic heads by zoom and pitch, route dimming, kerb posts in a ride) and ticks their countdowns itself, on the map or, while a bus is followed, on the bus canvas. A tap on one is a signal hit with the scene head's id. The debug-only junction pins and two-axis static pins are gone with the signal layer's own bundles.
  - Remaining pre-store release gates: unlocked physical iPhone 11 Pro matched `perf:ios` Activity Monitor / energy / 30-min Smart Follow thermal soak and PM visual quality sign-off (close-up 2.5D vehicles, dense Taipei stop labels, warm-offline usability).

---

## 14. v1 amendments before ratification (2026-11-30)

v1 never shipped, so these additions keep `RENDERER_PROTOCOL_VERSION = 1`. Each came from evidence that the draft could not express something a backend must draw or the application must know. All are optional fields or additive union members; the normative TypeScript is [`src/renderer-api/index.ts`](../src/renderer-api/index.ts), shared validation is [`scene-validation.ts`](../src/renderer-api/scene-validation.ts), and the [conformance suite](../tests/fixtures/renderer/conformance.ts) covers each against the fake, GL JS and native (bridge) backends. Ratified with v1 (§15).

| Addition               | Why                                                                                                                                                                                                                                                                                                                         | Shape                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Map callouts**       | Boarding-side destination pills with leader lines, the selected-stop pill and route stop/terminus pills are map-anchored and collision-placed. The draft had no type for them, so the iOS host silently dropped them (Simulator re-shoot, `native-map-host.ts` `labels` stubs). Every backend would have inherited the gap. | `TransitContext.callouts?: MapCallout[]` (`kind`, `anchor`, `text`, `secondaryText`, `colorIndex`, `emphasis`, `priority`, `leader`, `target`); `HitTarget` kind `callout`. Validation: finite anchor, non-empty text, palette index 0–4, unique IDs.                                                                                                                             |
| **Signal arrow lamps** | Taipei heads show a row of arrow lamps (L/S/R) with their own timelines and mark the selected route's movement (`core/signals/heads.ts`, `HEAD_MOVES`). The draft carried only the balls.                                                                                                                                   | `SignalHead.arrowLamps?: { move, windows: { on, validUntilEpochMs }[] }[]`, `emphasisMove?`, `placement?: 'junction' \| 'kerbPost'`; `SignalPhaseWindow.flashing?`. Backends tick lamp windows locally, like `phases`.                                                                                                                                                            |
| **Framing watches**    | Smart Follow decides whether the bus is still in the framing band (after a gesture, to recover a scene) and bus prediction is scoped to the visible area. Without a backend answer the app projected in JS, approximately (owner review P1 on `native-map-host.ts`). Synchronous queries stay banned.                       | `SceneSnapshot.watches?: FramingWatch[]` (`id`, vehicle or point target, `marginPt`); `CameraCheckpoint.watches?` and `CameraCheckpoint.visibleBounds?`; event `framingWatchChanged` when a target crosses the band while the camera rests. Band = viewport minus framing insets; the margin clamps to a quarter of the band (Smart Follow's existing rule, `insideFramingBand`). |
| **Fit margin**         | Smart Follow fits a route leg with a clear margin inside the band.                                                                                                                                                                                                                                                          | `FitConstraints.marginPt?`.                                                                                                                                                                                                                                                                                                                                                       |

Semantics clarified in the same pass (no type change): path identity by shape key and re-minting on replacement (§7 rules 1 and 5); actionable-only tap ranking (§6); a transaction replaces each part it names wholesale (`ScenePresenter.updateContextPart` merges only its own desired state before sending a whole `TransitContext`).

Bugs found by the same evidence that are **not** contract changes (fixed in the iOS host): the fleet coordinator kept the route-direction filter after leaving a route (buses dropped from 35 to 1 on returning home), and lane highlights outlived their stop's locations and carried no palette colour (stale blue lines on the home map).

---

## 15. v1 ratification (2026-11-30)

PM/TL ratified API v1 (`RENDERER_PROTOCOL_VERSION = 1`) with the §14 amendments and these decisions:

- **Budgets are release gates, not freeze conditions.** §10's frame, alignment, CPU, energy, thermal and memory targets and the PM quality gates (close-up 2.5D bus, dense label readability, warm offline) gate a store release; they are ratified separately and do not hold the API.
- **Callouts: the renderer owns placement and dropping.** The app sets `priority` (and `leader`); the backend places with its own collision and may offset or drop a callout. There is no guarantee that a given callout appears: tune priorities so the essential ones do. Simpler architecture over explicit visibility requirements.
- **One label collision system (2026-11-30).** Callouts are placed by the map library's own label placement, together with stop, route-stop and basemap labels (MapLibre `text-variable-anchor-offset`: a ring of candidate spots around the anchor), not by a second placer. The library does not report where it put a pill, so `leader` is a hint and a backend may draw no leader line. iOS draws none: each pill sits touching its stop's marker and opens away from its sibling sides (outward on screen first), the most hemmed-in pill of a place is placed first among equal priorities, an invisible copy of each marker's core is a collision obstacle (so neither a pill nor a stop name hides a marker), and a boarding side's marker takes its pill's palette colour. Simulator comparisons settled the look: compact outline pills (5.5 pt padding, 11 pt text) touching the marker. A gap between pill and marker let a pill drift beside a sibling's marker and read as that side's; bare glowing text was about a third smaller but read as a place name rather than a tappable destination, and wide halos render ragged. The callout layer is declared in the style JSON (`CalloutStyle`) because MapLibre Native's Darwin API cannot set a data-driven `text-variable-anchor-offset`. GL JS and Android can use the same layer properties.
- **The distance badge ("3 stops · 1.3 km") is attached to the bus** as the focused vehicle's `chipText`; the renderer chooses where to draw it relative to the bus (on the bus, or along the route line near it). Its visual design is decided later; the API does not change for it.
- **Bus taps:** a bus tap will open route view. The `vehicle` hit target and `onVehicleTap` already carry it; until the app registers that action, vehicle candidates are not actionable and fall through (§6). The app maps a vehicle to its route itself, so the tap needs no route data.
- **Stops win over buses** in tap ranking (§6).
- **Framing watches:** a watched vehicle the backend is not drawing (off screen, or below the fleet zoom) is reported outside; the margin clamps to a quarter of the band.
- **Camera, ordering and input rules** above are ratified, including **pad once**.
- **Protocol version stays 1**: v1 had not shipped, so the amendments did not bump it.

Not part of the API, so not ratified here: Smart Follow's re-cut point on stopless legs (native re-cuts halfway through what was ahead at the last cut; GL JS at half the visible stretch, until the GL JS retirement), Android's alignment target and composition plan, and visual parity work.

## 16. Android Phase B candidate

The Android candidate uses the ratified v1 protocol directly through `RendererMapHost → ScenePresenter → NativeAndroidRenderer`. Kotlin owns scene validation, camera execution, semantic hits, fleet interpolation and expiry, and the native composition: map and overlay are presented together in one buffer drawn with the exact camera of the latched map frame (see the [Android guide](android-native-renderer.md#composition)). This is a backend detail; it can change without a contract change. Android remains on GL JS by default until the [device gates and coordinated store rollout](android-native-renderer.md) are complete.

---

## 17. The renderer owns the stop catalog and road shapes (2026-11-30)

**Decision (owner, 2026-11-30):** a native renderer ships with the city's stop catalog and draws every boarding side from it. No stop catalog crosses the bridge. The page sends only the sides whose look depends on what is open. This is the direction for the native renderer from now on, and the next step applies it to route geometry (below).

**Why:** §14 replaced the whole context on every change, and `TransitContext.stops` held the city catalog (about 11,600 sides, 2 MB) and the selection in one array. Even after one transaction per stop open (§10 rule 6), each open built, serialised and decoded the 2 MB catalog: about 170 ms of web-view main thread on the Simulator, plus the native decode, and an A13 phone felt much less responsive than GL JS. A prototype with the catalog in the app was, in the owner's words, "significantly better" on that phone, and was adopted as is.

**Shape (protocol version unchanged, as v1 has not shipped):**

- `RendererCapabilities.stopCatalog: boolean`. iOS and the Android native candidate report `true` when they can draw from `stop-catalog.json` in the app bundle. `GlJsRenderer` reports `true` at `initialize`: its catalog is the app's own place list and label weight, handed to its stop layer in the page whenever the places change (`RendererMapHostOptions.stopCatalog`), with no file and nothing on a wire. Because it is the live list, every open side is in it. Older Android binaries keep receiving every side.
- With `stopCatalog`, `TransitContext.stops` carries only the open place's sides (`focused`, `relevant`, coloured, `selected`) and route occurrences. With nothing open it is empty.
- The renderer draws a neutral base layer from its catalog: the place's name in the basemap language, one label per cluster of a place's sides, sorted by weight. It installs the source when loading a style; iOS also swaps the base features when the language changes, while Android changes the label property on the same source. The context's sides are drawn over it (`StopSplit`), and the rest are hidden while a stop is open.
- **Stop LOD (2026-12-01):** zoomed out, each place is one small dot (its first side's) without a name, and fewer of them further out (`StopLOD`). Each place gets the zoom its dot shows from once, when the stops load: busiest first, a place joins a tier if no place already shown is within the tier's spacing, so dense districts thin out evenly and nothing flickers while panning. Tiers: zoom 11 (22 pt apart), 12 (16 pt), 13 (11 pt), then every place from 13.5; each tier's dots fade in over the half zoom before it. From zoom 14 each side becomes a marker with its glyph and name, fading in over half a zoom as the dots fade out; no stop shows below 10.5. Dots of a tier not yet shown are culled (layer min zoom), so they neither draw nor answer taps; the open place's sides show at every zoom. Close in, a side that shares its place's name (within 60 m of the named side) shows the name too from the first of zooms 17–19 at which it is 45 pt from the named side on screen (at 16 a place's name would double up all over the city), after the places' own names in collision; a side within about 4 m of it never does.
- A stop hit may name any catalog side. The presenter accepts it without finding it in the context, and the app ignores a place it does not know.
- iOS reads and prepares the catalog off the main thread at launch, in the basemap's language, and again when the language changes. The base source is never filled with names in another language: after a switch the old names stay until the new ones are ready. Filling it is main-thread work, 120 ms for the city and 200-230 ms with three to five regions (Debug build, iPhone 16 Simulator, 2026-12-22); not yet measured on a phone.

**The catalog:** `[placeId, locationId, lon, lat, name, nameEn, weight]` rows under a content-hash `version` (`src/core/stop-catalog.ts`). Places and weights come from the app's own `groupPlaces` and route-visit weight, so ids match. `scripts/build-stop-catalog.mjs` writes `app/ios/App/App/stop-catalog.json` from the seed. The Android build packages this same artifact. `build-seed.mjs` runs it, so the seed and the catalog ship together. It is a generated file; do not hand-edit it.

**Outside Greater Taipei (iOS, 2026-12-22):** each scheduled region has a catalog of its own, and the boot bundle's coach stops have one (`kl`), in the same format.

- `scripts/build-region-stops.mjs` makes them from the scheduled bundles (`regionCatalogs`, the page's own grouping with the region laid). Capacitor runs it after each copy of the web bundle into the iOS project (`capacitor:copy:after`), so they always match the bundles beside them, `geo/sched/stops-<region>.json`. They are not committed, not in the native fingerprint, and not in the web, OTA or Android bundles. All 21 are 5.4 MB, 1.3 MB compressed. Capacitor only logs a hook that fails, so the Xcode build stops when a region has no file (`ios/App/check-region-stops.sh`).
- `StopCatalogLoader` reads the city's and `kl` at launch, and a region's when the map comes to rest over it, by the page's own rule (`regionsInView`; Swift `StopRegions.inView`, one fixture checks both). It joins them into one catalog, a region's row replacing the city's for the same side, off the main thread, and the base source is filled once with the result. The layers are the city's.
- Up to 20,000 region sides are kept; past that the region viewed longest ago is dropped, never one in view.
- **Why not send them from the page.** The page has the stops, but Taichung's are 730 KB of JSON to build in the web view and decode in Swift, on top of the same fill of the source, and again after each web view restart. A file read costs the page nothing.
- Between the map drawing a region and the page's own load of it (it asks on the same camera rest), a tap on its stop does nothing, as for any place the page does not know. The page also asks for fewer than three regions of the view when favourites and what is open already need four or more (`MAX_REGIONS`): stops of the ones left out are drawn but do not open.

**Not done yet:**

- **Catalog updates.** The bundled catalog is as old as the app build. A place the live data adds is drawn only while it is open. A place the live data drops still draws, and a tap on it does nothing. A side whose place id changed opens by its location id. The at-most-daily refresh, shared by the app and the renderer and keyed on `version`, is a later step. It must not route the catalog through the bridge.
- **The stop-open animation** on iOS is still laggy. That is a renderer-side issue, tracked separately.
- **GL JS can receive data inline**. The shipped `MapAdapter` indexes the place list when the static index arrives, keeps the citywide stop source in the MapLibre worker and repaints only the sides in the current context. A style rebuild restores the source from MapLibre's snapshot; only an index update received while the style was gone is sent again. The `GlJsRenderer` contract backend draws the city's stops from the app's place list (`stopCatalog` above), so a stop action hands it only the open place's sides; it keeps neutral stop data, the small active stop source and route lines separate. GPS, signals, fleet, unchanged contexts and same-style replay leave those sources alone. The GL JS consumer cutover is separate.

**Route geometry (2026-11-30).** The renderer also holds the app's road shapes: the same `public/geo/route-shapes*.json` files the page loads, read from the app bundle, with no second copy. The page still decides everything about the route: the stop pairs, which stretches are approximate or uncertain, the passed opacity and the loop. For each road stretch it adds a reference to `RouteGeometry`:

- `shape: { key, token, fromVertex, toVertex }`. The `key` is the pattern key (`routeId:direction`). The `token` is FNV-1a over the encoded shape's integers (`routeShapeToken`, mirrored in Swift `RouteShapeStore`).
- The desired scene keeps the points. A backend that reports `RendererCapabilities.routeShapes` gets the line without them. That encoding lives in its client (`NativeRendererClient`), not in the presenter.
- A reference the renderer cannot resolve is rejected as a whole transaction with the recoverable reason `missingRouteShape` and the keys. That happens if the key is unknown or the token differs (for example the page's data came from a newer OTA bundle). The client then sends those keys with points for the rest of the generation, and the presenter resends the context, like `missingPath`.
- The token covers the geometry, not only the stops, so a shape rebuilt with the same stops is never sliced at the wrong vertices.
- The page lays the learned overlay over a city only after it loads, so the renderer keeps the base and the learned shape under a key and resolves whichever token matches.
- Chords between stops with no road shape still go as two points.
- Route stop occurrences still go in `stops` with `routeOccurrence`: they depend on live data and the selection.
- Both native renderers read the shapes off the main thread. Android waits for the datasets before advertising capabilities so it can resolve the first references with no startup retry. iOS loaded 1,898 patterns in about 330 ms on the Simulator.

**Expected win:** a route direction's lines are 8 KB at the median and 33 KB at most (seed data, all 1,898 directions). That is small next to the 2 MB stop catalog, so this is an architectural move more than a felt speedup. It mainly removes the lines from every context resend while a route is shown.

**Fleet paths (2026-11-30):** a bus path on a road shape of the bundle now crosses as `MotionPath.shape` (`{ key, token }`) without its points or metres when the renderer reports `routeShapes`. The renderer builds both from its copy, measuring metres as `RouteShape` does (an equirectangular frame at the first vertex), so the knots' distances land on the same spots; a fixture of a real pattern checks Swift against TypeScript to the centimetre. On iOS, paths that arrive while the shapes are still loading are held so their buses draw once the shapes load. Android completes loading before the first reference can arrive. A key the renderer cannot build is rejected as `missingRouteShape`; the presenter then resends those paths with their points. A path on the stop-to-stop fallback shape still goes with its points. The same path id sent both ways is one path (the shape key decides, not the rounded points).

**Track knots (2026-11-30, not a contract change):** the app samples a bus's next 30 s once a second and thins the knots to the ones the Hermite curve needs (`thinTrack`, within 0.5 m; a cruise or a dwell is two knots). A native that reports `compactMotion` at initialize (a wire detail of its client, not a `RendererCapabilities` flag) receives each track's knots as columns (`motion: { at, t, s, v, brk }`) instead of objects. With about 30 buses on screen the fleet resent every 10 s was 65–155 KB; the ride-ahead highlight, a smoothed path with a point every 5 m, is simplified to 0.25 m and rounded to 1e-6 degrees before it crosses. Sending a catalog over the wire, as the early context v2 draft did, stays superseded. Splitting the remaining dynamic parts (selection, highlights, callouts, route state) into independently replaceable channels is still open. §18 turns these two moves into the general direction and lists what is next.

**Map theme on iOS (2026-12-05, not a contract change):** the Swift renderer compiles its base style once, at initialize, in `basemap.theme`. When the theme changes later, the iOS transport sends a direct-channel message `{ protocolVersion, kind: 'basemapPaints', paints }`. Each entry in `paints` is `[layer id, style-spec property, r, g, b, a]`, with components 0–1. The page computes the entries from `core/theme.ts` (`native-theme-paints.ts`), and the renderer sets them in place on its own style layers. A binary without the message ignores the unknown kind, so the protocol version is unchanged. Like Android's restyle, native shows the map view's theme only. `stopTheme` is not applied natively, since the compiled style folds the `stylized` state to the map view. Android still restyles by sending `baseStyleJSON` with the update.

---

## 18. North Star: the renderer owns static transit data (2026-11-30)

**Direction (owner, 2026-11-30):** over time, the rendering layer holds more of the app's static transit data itself. The data ships with the app and is built by the same scripts as the page's copy. Stops and road shapes are done (§17). Other static geography follows where the same reasoning holds, possibly including traffic-signal sites. The page names what to show, by id or reference, and sends what changes: the selection, emphasis, live buses and anything derived from live data. The renderer looks up what it looks like. §17 is the first application; this section is the rule for the rest.

**Why:** what crosses the bridge on a tap should scale with what changed, not with the city. Static data sent with every context made a stop open cost a 2 MB build, serialise and decode (§17). With the catalog in the renderer, a stop open sends a few sides, and the iPhone 11 Pro felt "significantly better" (owner).

**What moves and what stays**

- **Moves:** data that changes only when the data pipeline is rebuilt, is the same for every user, and is large next to what a tap changes.
- **Stays in the app:** anything live or decided. That covers the selection, the journey, ETAs and their freshness, bus prediction and correction, which stops and routes are relevant, labels built from live data, and the display hierarchy. §1's non-goals are unchanged: the renderer gains data, not decisions.
- **The app keeps its own copy.** It needs the same data for search, grouping, routes and reminders. The renderer's copy is for drawing and hit-testing.

**Rules for each move**

1. **One source.** The renderer's copy is generated from the same pipeline output as the page's (the seed, `public/geo/`), never hand-maintained or read from a separate feed. Ids match because the same code produces them (`groupPlaces`, pattern keys).
2. **Versioned by content.** Each dataset carries a content hash (the catalog's `version`, a shape's `token`). A reference names the version it means.
3. **A capability per dataset.** `RendererCapabilities` says which datasets a backend holds (`stopCatalog`, `routeShapes`). A backend without one keeps receiving that data inline, so backends adopt independently. The encoding belongs in the backend's client (`NativeRendererClient`), not in the presenter.
4. **A miss is recoverable, never drawn wrong.** A reference the renderer cannot resolve is a typed, recoverable rejection naming what was missing (`missingRouteShape`, like `missingPath`). The sender then sends that item inline. A hit on an item the app does not know is ignored.
5. **Prepared once, off the main thread.** Load and prepare at launch, and on a style or language change. A tap never rebuilds a citywide source (§10 rule 6).
6. **Measured.** Each move records the bytes and main-thread time it removes, on the same interaction before and after (`BridgeTrace` `BRIDGE window`, native `InteractionProbe` `NATIVE WINDOW`, `app/scripts/perf/README.md`).
7. **No catalog over the bridge.** Refreshing a dataset must not route it through the bridge, at launch, on recovery or on a language switch.

**Status (2026-11-30)**

| Data                                                                                                  | What crosses the bridge today                                                  | Status                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop catalog (every boarding side, its place, names, label weight)                                    | Only the open place's sides                                                    | iOS, Android native and GL JS (`GlJsRenderer`, from the page's place list; `MapAdapter` keeps its inline catalog)                                                                                           |
| Road shapes (route lines)                                                                             | A shape reference per stretch                                                  | iOS done                                                                                                                                                                                                    |
| Fleet motion paths (`fleet.paths`)                                                                    | A road-shape reference per pattern (points only for the stop-to-stop fallback) | iOS done (§17). At boot this was 343 KB for 28 paths on the Simulator                                                                                                                                       |
| Stop-side geometry (`SemanticHighlight`: boarding areas, approaches, lanes, bays, islands, crossings) | Points, for the open place                                                     | Candidate: static per place. The page would name which are shown and their colour                                                                                                                           |
| Route stop occurrences (`routeOccurrence`)                                                            | Per open route                                                                 | Stays for now: depends on live data and the selection                                                                                                                                                       |
| Traffic-signal sites (position, bearing, lamp layout)                                                 | Every shown head with its phase windows                                        | Possible. Open question: whether the timing plans move too. Today the shared layer evaluates them (an inference, with golden fixtures); moving that means a Swift and Kotlin mirror, as with the predictor. |
| Basemap, buildings, landmarks                                                                         | Nothing (tiles)                                                                | Already the renderer's                                                                                                                                                                                      |

**Updates:** data in the app bundle is as old as the build until the refresh exists. That refresh is at most daily, keyed on the dataset's version, shared by the app and the renderer, and never sent over the bridge (proposed rules in §19, pending ratification). Until then:

- An OTA bundle can carry newer data than the renderer. A shape's token then differs, and the line goes inline (by design). A stop the live data added draws only while open, and one it dropped still draws (§17).
- `stop-catalog.json` lives under `ios/App/App/`, so it counts towards the native fingerprint (`scripts/version-lib.mjs`). A release that rebuilds the seed rewrites it and therefore needs a store release ([release.md](../../docs/release.md)). The road shapes are read from the synced web copy in the app bundle, which the fingerprint excludes.

**Next, in order:** stop-side geometry, then a decision on signals. (Both native renderers support fleet paths by reference.) Measure each channel first.

---

## 19. Dynamic context channels and the shared dataset refresh

> **Status: ratified by the owner 2026-12-04, following the owner's decisions D3–D6 and D10 (the list is in the [architecture README](architecture/README.md#decisions)). This section is normative.** Where it changes §10 rule 6, §14 and §17–§18, it wins once its protocol ships; until then those sections describe the shipped protocol. The TypeScript presenter, the iOS work and the dataset refresh may start their contract-dependent changes. The wire split is deferred: migration step 3.8 was decided on 2026-12-09 as no protocol change now, with the thresholds that reopen it in the [migration plan](architecture/migration-plan.md). This section settles the two items that were still open (hotlist):
>
> - independent channels for the dynamic parts of the context (19.2);
> - the at-most-daily refresh of renderer-local datasets, keyed on version and region (19.3).
>
> What changed in this revision:
>
> - **No whole-context fallback** (D6). The channel split is a hard cutover by protocol version and `minNativeVersion`; an older binary keeps its last compatible OTA bundle and shows an update banner. C8 is rewritten.
> - **Datasets are published, versioned, regional artifacts** (D4, D10), day-stable with at most one normal refresh a day (D5). The page and the renderer read the same artifact. 19.3 is revised.
> - **The questions of 19.4 are resolved**: by those decisions, or as engineering choices under them. 19.4 records which.
>
> Renderer-local static assets (§17, §18) are kept as they are: nothing here moves a dataset back onto the bridge. Parity is semantic, not pixel-exact (D3).

> **Protocol 2 is in the code (2026-12-12; step 3.8 reopened).** The ride's road-ahead step resent the route's stops and pills unchanged every 6-9 s (24.9 KiB on the longest bundled Taipei route, about 35 KiB extrapolated to the full catalog's longest), past 3.8's reopen line, and the owner chose this hard cutover over a negotiated capability. What landed: C1 (partial `replace.context`, `null` refused, snapshots whole), C2 (`routeStops`; `liveHighlights` not split: ride-ahead and next-bus stay in `highlights`, Q7), C3 and C4 (the presenter tracks each part as sent and sends only dirty parts; after a rejection every part counts as unsent), C5 as before, C7 for the checks the renderers already had (run on the merged result), C8 (`RENDERER_PROTOCOL_VERSION = 2`; both natives report and require 2 and refuse a protocol 1 message as `invalidPayload`; the native change moves the native fingerprint, so the release scripts publish no v2 OTA bundle until a store build with the v2 natives is live, and its `minNativeVersion` floor holds older binaries back with the update banner). A ride-ahead step is now 0.4 KiB (`renderer-scale.test.ts`, `renderer-budget.test.ts`). Not done yet: C6 (`forEpoch` for late async parts) and C7's new check that a `routeStop` callout names an occurrence in `routeStops`. 19.1 below is the code as it stood when this section was ratified.

### 19.1 Where things stand (the code this builds on)

**The context on the wire**

- **The presenter sends the context whole** (`src/renderer-host/scene-presenter.ts`):
  - It keeps one desired `TransitContext`.
  - `ScenePresenter.updateContextPart` merges the part it is given into that context and calls `updateTransitContext`, which queues one flush per task (`queueMicrotask`).
  - `flushContext` sends the whole context when `!sameData(sentContext, scene.context)`, together with any pending epoch advance.
  - Since the presenter work (no wire change), `advanceContextEpoch` and the state parts committed while that flush is pending (basemap, interaction, viewport, …) join the same transaction, so a route open or close is one transaction. A camera command, a cancel, a fleet update or `suspend` sends it first.
- **The host builds every part from scratch on each change** (`src/renderer-host/renderer-map-host.ts`):
  - `syncStops` sends `stops: [...buildPlaceStops(), ...routeStops]`. Until the presenter work, `buildPlaceStops` walked every place in the city on each call, even when the renderer had the catalog. Now the host indexes the places by location id when they change (`setPlaces`), and with `stopCatalog` builds the sides from the open and highlighted places only. Without it every side is still sent, so it still walks the city.
  - `highlights` is one array put together by `syncLanes` (lanes and bays), `syncIslands`, `setCrossings` and `setRideAhead`. Each of them resends the whole array, and `setRideAhead` runs over and over while a ride advances.
  - `syncCallouts` rebuilds the boarding-side pills and the selected route stop's pill.
- **Late geometry for the open place** comes from three promises in `main.ts`: `platformsFor`, `lanesFor` and `crossingsNear` (on the page's `GeoBundles`, services/geo-bundles).
  - Each result is applied only if `screen === 'stop' && place?.id === p.id`.
  - That check cannot tell two opens of the same place apart. If you open place A, close it and open A again before the first fetch returns, the first open's result is applied.
- **The decoders require a whole context:**
  - Swift: `WireTransitContext` has non-optional `routes`, `stops` and `highlights` (`native/BusOverlay/Sources/BusOverlay/WireProtocol.swift`). That shape is in the v1.1.4 store release commit (88c50fa).
  - Kotlin: `Transit.read` requires the same three arrays (`android/.../renderer/RendererWire.kt`).
  - iOS drops a message it cannot decode and sends no event (`TPBusRendererPlugin.swift`, `userContentController`: `try? decoder.decode` … `else { return }`).
  - So a partial context sent to a binary that does not expect it is lost without any error. A partial context therefore needs capability negotiation; sending one and waiting for a rejection does not work.
- **iOS already applies the context part by part.** `syncTransitContextLayers(previous:)` in `NativeRendererController.swift` compares `highlights`, `routes`, `stops` and `callouts` with the previous context and rebuilds only what changed. For iOS, splitting the wire mainly saves bytes and decode time and lets validation see the merged result; it needs no new source structure.
- **GL JS** takes the same `SceneTransaction` in-process and validates it with the shared `invalidSceneParts` (`src/renderers/gl-js-renderer.ts`, `src/renderer-api/scene-validation.ts`).

**Static data and its refresh**

- **The page's stop data goes seed → IndexedDB → live refresh** (`src/data/worker.ts`, `src/data/cache.ts`):
  - The bundled seed is read only when IndexedDB has no `static-v1` entry. An existing cache wins even over a newer seed that a newer app shipped, until a refresh replaces it.
  - The refresh is scheduled from the index's `builtAt`. It starts when the index is older than `TTL_MS` (24 h) or lacks a city source. `scheduleRefresh` repeats it each time the index turns a day old (`nextRefreshIn`).
  - A failed attempt is retried after 1 minute, doubling to at most hourly. The failure count is kept in memory only.
  - A dataset that downloads but fails `validateRefresh` (counts shifted more than 20 %, too few locations, too many dropped visits) is not tried again for 6 h. That rejection is persisted (`REFRESH_REJECTION_KEY`). `rejectedRefreshDelay` treats a rejection time in the future (the clock went back) as expired.
  - A lost city source counts as a transport failure and is retried on the short backoff (`refreshOutcome`).
  - A `refreshing` flag stops two refreshes running at once in one process. When the last attempt happened is not persisted.
- **The main thread already waits for a safe moment to apply new data.** The `StaticCatalog` (`services/static-catalog.ts`) keeps a refreshed index as `latest` while a stop or a route's motion is open, and the adoption gate (`src/app/catalog-adoption.ts`) adopts it when `router.idle()` holds ("ids/places must not change under the sheet").
- **The renderer's stop catalog comes from the bundled seed, and on iOS the bundled regions (§17), only:**
  - `scripts/build-stop-catalog.mjs` writes `ios/App/App/stop-catalog.json` from `public/seed-static.json.gz` with `buildStopCatalog` (`src/core/stop-catalog.ts`). `build-seed.mjs` runs it.
  - Its `version` is an FNV-1a hash of the sides; its `builtAt` is the index's.
  - Android's Gradle task copies the same file (`android/app/build.gradle`).
  - The file is under `ios/`, which is part of the native fingerprint (`scripts/version-lib.mjs`, `nativeFingerprint`). So a new catalog needs a store release.
- **The renderers report the catalog at different times.** iOS reports `stopCatalog` as soon as the file is in the bundle (`StopCatalogLoader.cityURL != nil`), before reading it. If the file cannot be parsed, the loader logs "unreadable; no stops are drawn" while the capability still says `true`. Android reports it only after loading (`data.stops != null`).
- **Road shapes have no dataset version:**
  - iOS reads them from the web copy synced into the store build (`Bundle.main` `public/geo/route-shapes*.json`). An OTA bundle cannot replace that copy.
  - iOS reads every `route-shapes-<source>.json` in the bundle, not a fixed list (`RouteShapeStore.source(ofFile:)`). Taipei, New Taipei and `kl` are read at launch. The other sources (the scheduled regions and the `thb` coaches) are read when the map settles over a region that shows them (`public/geo/sched/regions.json`), or when a line or bus path first references one. Nothing waits for that read: a route line or bus path that arrives before its source is read goes back as `missingRouteShape` and comes with its points. A source read once (or found unreadable) is not read again that session. Android still reads only Taipei and New Taipei.
  - Each shape is identified by its own token (`routeShapeToken`). When a newer OTA bundle has a different shape, the renderer answers `missingRouteShape` and the line is sent inline (§17).
- **`src/data/quick-stops.ts`** keeps a small main-thread copy of the places, with a content signature (`quickSignature`). The app uses it at launch until the full data arrives. It is not a renderer dataset.

### 19.2 Dynamic context channels

**C1. Each part is replaced on its own.**

- In a `SceneTransaction`, `replace.context` is `Partial<TransitContext>`:
  - A part that is missing is unchanged.
  - A part that is present replaces that part whole.
  - An empty array clears that part.
- `null` is not allowed and is rejected as `invalidPayload`. Having one way to clear keeps three decoders simple. This narrows the original issue text ("empty/null = clear").
- `SceneTransaction` already works this way for its top-level parts; this applies the same rule one level down.
- A **snapshot** is always complete. That covers `RendererConfig.initialScene`, `SceneReplay.snapshot` on `resume`, and the replay after `attachReplacement`. It carries every required part, and an optional part left out means none, as `callouts` does today.

**C2. Which parts split.** Every part is replaced whole, with no per-item deltas (the earlier draft decided the same).

| Part                 | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Changes on                                             | Typical size                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------- |
| `stops` (stop state) | With `stopCatalog`: the sides whose look depends on what is open. That is the open place's sides (role, `colorIndex`, `selected`), the zero-state marks and the one `glow`. Without it: every side, as today. **No route occurrences.**                                                                                                                                                                                                                                                                                       | Stop open, side switch, close, marks                   | A few sides, ≤ 5 KiB                                             |
| `routeStops` (new)   | Route stop occurrences (`StopPresentation` with `routeOccurrence`), moved out of `stops`                                                                                                                                                                                                                                                                                                                                                                                                                                      | Route open or close, a route's live data               | 10–50 KiB per route with its lines (estimate in the early draft) |
| `routes`             | Route lines, by shape reference where the backend has the shapes                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Route open or close, ride hiding (`hideLayers`)        | Small with references                                            |
| `highlights`         | Stop-side geometry for the open place (`boardingArea`, `approach`, `lane`, `bay`, `island`, `crossing`). Today it also holds the live `nextBus` and ride-ahead lines. Since 2026-12-11 it also holds the journey planner's `planLeg` lines (one per leg of the shown options, in palette slot `colorIndex`, walks in slot `PLAN_WALK_COLOR`); iOS draws them as generic highlight lines; Android binaries that do not report the `planLegs` capability refuse unknown kinds, so the native client sends them there as `lane`. The trip's marks are highlights too (§22). | Open place, late async geometry, side switch (colours) | Per place                                                        |
| `callouts`           | Pills                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Open place, side switch, route stop selection          | Small                                                            |

Whether ride-ahead and `nextBus` get a part of their own (`liveHighlights`) is decided on the measurements (Q7). `stops` keeps its name (Q8).

```ts
// Illustrative; the normative types change in src/renderer-api/index.ts only after ratification.
export interface TransitContext {
  routes: readonly RouteGeometry[];
  /** Stop state: sides whose look depends on what is open (all sides for a backend without `stopCatalog`). No `routeOccurrence`. */
  stops: readonly StopPresentation[];
  /** Route stop occurrences, each with `routeOccurrence`. Omitted in a snapshot means none. */
  routeStops?: readonly StopPresentation[];
  highlights: readonly SemanticHighlight[];
  callouts?: readonly MapCallout[];
}

export interface SceneTransaction {
  generation: number;
  revision: number;
  contextEpoch?: number;
  replace: Partial<Omit<SceneSnapshot, 'contextEpoch' | 'context'>> & { context?: Partial<TransitContext> };
}
```

**C3. What the app wants and what the renderer has are tracked separately.**

- The presenter keeps:
  - the complete desired context, for every snapshot and replay;
  - for each part, what the current generation was last sent.
- A part is dirty when its desired value differs from what was sent. Compare by reference first, then with `sameData`. The catalog is now the renderer's, so the parts are small and comparing them is cheap.
- The host must not build a part by walking the whole city on an ordinary tap: no citywide scan, build or hash. `buildPlaceStops` was the case known; it now reads a place index built when the places change.
- After any `sceneRejected`, and after a generation change, every part counts as unsent. The next transaction then carries the whole context. That is the resync the presenter already does: on `missingRouteShape` it sends `this.scene.context`.

**C4. One commit per task (§10 rule 6, unchanged).**

- Part updates made during one task are sent together as one transaction.
- That transaction goes out before any other transaction or camera command, so ordering and epochs hold.
- A flush with no dirty part and no epoch advance sends nothing.
- A part that has not changed is never sent.

**C5. An epoch advance replaces everything from the previous context.**

- The epoch advances when the meaning of a tap or a camera command changes. Today that is `advanceContextEpoch`, `updateContextPart(…, true)` and `setRouteMode`. A route write (`RendererMapHost.writeRoute`) advances it only when its `routeContextKey` changes (another route, direction, visit set, your stop, the selection or the ride's destination): a redraw of the same route, or "no route" written again over no route, sends no advance. A sides write (`writeSides`) advances it when the open place changes (a stop opened, another place, a stop closed), not on a side switch inside the place or the same place written again. Both native renderers end their running camera command on every advance, so a spurious advance cut a route fit or the launch camera short at a random point (#136, #621). `setRouteMode` advances on its own, so a route open or close (route mode and the route key changing in one task) moves the epoch by 2 in its one transaction; tests should not assert +1 there.
- The transaction that advances the epoch must leave nothing from the previous context behind. It includes every context-scoped part (`stops`, `routeStops`, `routes`, `highlights`, `callouts`) whose new value differs from what was sent.
- So the host sets or clears all of those parts **in the same task** as the epoch advance, not later. This holds since the presenter work:
  - `setLocations` (`renderer-map-host.ts`) re-derives lanes and callouts in the same task.
  - When the sides it is given are another place's (or none), it also drops the previous place's islands and crossings in that task. Before the presenter work they stayed when `applyStopFrame` moved from place A to place B, until B's `platformsFor` and `crossingsNear` resolved.
  - A side switch or a language re-apply keeps the place's islands and crossings.
- A part whose data arrives later (async geometry) is set to empty in that task and filled when its data arrives (C6).

**C6. Stale async results are dropped before they reach the wire.**

- An async producer notes the context epoch when it starts. Producers are the open place's islands, lanes and crossings, and any future fetch-driven part.
- It delivers its result with that epoch: `updateContextPart(part, { forEpoch })`.
- The presenter drops a result whose `forEpoch` is not the current epoch, and counts it so tests can check.
- This replaces the place-id check in `main.ts`, which cannot tell two opens of the same place apart.
- The zero-state map's card lanes do not fit this rule as it stands. `syncCardLanes` (`features/home/controller` since step 6.2) starts its own `lanesFor` request, guarded by `cardLanes === l.id && !place`. That request runs while no context epoch changes: the carousel card in view changes, the epoch does not. Two options:
  - keep it outside C6, with its own token;
  - give card changes a token the presenter can check.

  This is open; it is part of Q7.

- A result for the current epoch goes out as its own transaction, carrying only its part, without advancing the epoch.
- The renderer needs no change for this: a stale result never reaches the wire.

**C7. A transaction is validated as a whole, against its result.**

- The renderer merges the parts it received into its current context, then validates that merged candidate:
  - each item, as `invalidSceneParts` does today;
  - unique ids within each part;
  - a `routeStop` callout target must name an occurrence in the candidate's `routeStops`.
- It then applies every part and the epoch, or rejects the whole transaction and changes nothing.
- The rejection reasons are unchanged: `invalidPayload` (not recoverable) and `missingRouteShape` (recoverable).
- A stop state or a `stop` callout target may still name a side that is not in the catalog. Such a side is drawn from its own fields while its place is open (§17).
- iOS already validates before it changes anything (`handleUpdate`). What changes is that it validates the merged candidate.

**C8. A hard cutover, not a fallback (D6).**

- Partial `replace.context` and the `routeStops` part are a protocol requirement, not a negotiated capability: `RENDERER_PROTOCOL_VERSION` becomes 2.
- The presenter sends only the v2 shape. There is no whole-context expansion and no folding of `routeStops` back into `stops`, so there is one encoder and one decoder per platform.
- iOS and Android decode v2 from the store release that ships it, and report protocol 2 in `RendererCapabilities`. GL JS ships inside the web bundle, so it changes with the same OTA.
- The OTA bundle carrying the v2 presenter declares the native version it needs (`minNativeVersion`). On an older binary the OTA layer does not download or activate it: the app keeps its last compatible bundle and shows an update-required banner, bilingual, with a store link when an update is actually available. That banner and the hold-back must exist before this cutover ships.
- A binary that still receives a v2 transaction (a mis-published bundle) rejects it explicitly as `invalidPayload`, never silently.
- **Additive changes stay additive.** New optional members that an older decoder can ignore safely (`datasets`, `datasetReady`, `missingDataset`, `RendererCapabilities.datasets`) do not need a protocol bump (Q12). They may ship in v1 or with v2.
- Tests cover the old binary with a new manifest, the upgrade, a rollback, and dismissing and re-checking the banner.

**C9. Recovery and hits.**

- Replay sends a complete snapshot (C1). The presenter then marks every part as sent.
- Taps are checked as today, except that `isTargetPresent` looks up route-stop hits in `routeStops`.
- A hit from an older context epoch is dropped (Ordering rules). This also covers a dataset change (19.3 R9).

**C10. Gates.** These come from the earlier acceptance list and are measured on the scale fixture with at least 12,000 sides:

- zero catalog bytes on every bridge path;
- zero catalog rebuilds or source writes on an ordinary stop open, switch or close;
- zero unchanged parts sent;
- at most one synchronous context commit per action;
- at most 5 KiB for a selection-only payload.

Late async geometry is counted separately.

**Wire examples** (protocol 2)

```jsonc
// Stop open (epoch advance): no route was shown, so routes and routeStops are already [] and are not sent
{"generation":3,"revision":42,"contextEpoch":17,"replace":{"context":{"stops":[/* 2–6 sides */],"highlights":[],"callouts":[/* pills */]}}}
// Its lanes arrive later, for the same epoch
{"generation":3,"revision":43,"replace":{"context":{"highlights":[/* lanes, bays */]}}}
// Side switch inside the place: colours and the selected flag change, the epoch does not
{"generation":3,"revision":44,"replace":{"context":{"stops":[/* … */],"highlights":[/* recoloured */],"callouts":[/* … */]}}}
// Close
{"generation":3,"revision":45,"contextEpoch":18,"replace":{"context":{"stops":[],"highlights":[],"callouts":[]}}}
```

### 19.3 The shared refresh of renderer-local datasets

These rules cover every renderer-local static dataset: the stop catalog, the road shapes (Q10) and later §18 datasets. They follow the owner's decisions:

- **D4.** Datasets are published, versioned artifacts from one canonical pipeline, read by the page and the renderer alike, with a baseline that can be baked into the app for an offline first start.
- **D5.** Static geography is stable within a day. Nothing on an interaction polls, rebuilds, invalidates or resends it, and a dataset refreshes normally at most once per rolling 24 h. Live ETAs, GPS and disruptions are not affected.
- **D10.** Datasets are split into regional packs, loaded and cached on demand. A dataset family is keyed by region (`stopCatalog` for region R). Provider identity is not geography: a route crossing regions refers to stops in other packs by stable id, and an unloaded region reads as "not loaded", never as "no service".

The web app and GL JS keep inline data (GL JS's stop catalog is the page's place list); they follow the same versions and the same daily limit through the page's catalog (Q1). The rules below are numbered R1–R11 so they are not confused with the owner decisions D1–D10.

**R1. One source.**

- A dataset is built by the release pipeline with the same code as the bundled one: `buildStopCatalog` and `groupPlaces` for stops, `scripts/build-route-shapes.mjs` for shapes (§18 rule 1). It is published with its version, per region, next to the OTA artifacts (Q2, D4).
- The page's static index comes from the same published artifact, so the app and the renderer agree on one version by construction. The worker's live feed refresh becomes an input of the pipeline, not a second source on the device.
- The refresh never adds a second builder, such as a Swift or Kotlin parser of the live feeds.

**R2. Keyed on version.**

- A dataset is identified by its family, its region and its content version: the catalog's `version`, and a dataset version for road shapes (Q10), with per-shape tokens kept for recoverable misses.
- Versions are hashes and cannot be ordered; `builtAt` orders them.
- A check first fetches something small, a manifest or a conditional request. The dataset is downloaded only when the version offered differs from the active one.

**R3. One refresh owner.**

- Exactly one component per app process schedules, downloads, validates, stages and records the refresh.
- It lives outside every renderer instance. A renderer's new generation, style reload, language switch or recreation never starts, joins or resets a refresh.
- The renderers and the app only use what it stages.
- Engineering's choice (Q1): one refresh owner per process with two halves. The page's data worker schedules, records and validates. On native, a small process-scoped file store downloads the artifact straight into app storage from a URL and expected hash that the worker hands it, so no dataset bytes cross the bridge (R10 below).

**R4. At most one check per rolling 24 h.**

- Each dataset family persists `lastAttemptAt`. It is written **before** the request goes out, so a crash or a kill during the attempt still counts.
- A check runs only when `now − lastAttemptAt ≥ 24 h`.
- A `lastAttemptAt` in the future (the clock went back) counts as expired, as in `rejectedRefreshDelay`.
- A caller that asks while an attempt is running joins it. There is only ever one attempt at a time, across the app and every renderer.
- These never start a check:
  - a stop tap;
  - a route change;
  - a language change;
  - recreating a renderer or reloading a style;
  - applying an OTA bundle;
  - a resume inside the 24 h window.
- **Accounting (Q3, engineering's choice under D5).** An attempt that reaches the publisher (unchanged, downloaded, or rejected) uses up the window. An attempt that cannot reach it (offline, DNS, timeout) is not a refresh: it is retried at the next launch or reconnection, no more than once an hour, and it never resets `lastSuccessAt`.
- **Long sessions (Q11).** An app left open past 24 h checks at its next safe moment, without a relaunch.

**R5. Separate from the page's index refresh and from ETAs.**

- This limit does not slow down the worker's index refresh (its 1-minute doubling retry and its 6 h rejection), any repair, or any ETA poll.
- None of those uses up this window either.
- The catalog is built from the published artifact, not from that index refresh (Q2).

**R6. What is persisted.**

Each dataset family keeps a record next to its files:

- `activeVersion` and `activeBuiltAt`;
- `previousVersion`;
- `lastAttemptAt`;
- `lastOutcome`: `unchanged`, `staged`, `activated`, `failed` or `rejected`, with a reason;
- `lastSuccessAt`;
- a download validator, such as an ETag.

On native platforms the record and the files live in app storage that the renderer reads directly. The renderer cannot read IndexedDB.

The active and the previous version both stay on disk until the next activation succeeds. A replay in the middle of an activation can then still load the version it names.

**R7. Validate before staging.**

- A download must pass these checks before it is staged:
  - its content hash equals its declared version;
  - it matches the schema;
  - every id is unique;
  - New Taipei ids keep their `ntpc:` prefix;
  - it is close enough to the active version, with the same limits as `validateRefresh`: counts within ±20 % and no city source lost.
- A download that fails is thrown away and recorded as `rejected`. The active dataset stays.
- A stop id may disappear. R9's epoch rule covers that.

**R8. A failure keeps what works.**

- When the device is offline, a download fails, a dataset is rejected or a staged file is corrupt, the active dataset stays.
- Age never makes a dataset invalid: nothing is evicted when a TTL runs out.
- A **missing or corrupt active dataset** is repaired at once, from local copies: first the previous version, then the bundled baseline. A repair download is the exception and may ignore the 24 h window, because it is a repair, not a refresh (Q4).
- A renderer reports a dataset capability only after it has loaded and validated that dataset. Today iOS reports `stopCatalog` as soon as the file exists, which is not enough (19.1).
- After an app update, a bundled baseline with a newer `builtAt` than the persisted active dataset replaces it. The worker does not do this today: it keeps its IndexedDB cache over a newer seed until the next refresh.

**R9. Activation in two phases, for app and renderer together.**

1. **Stage.** The owner writes version V to local storage. V is not active yet.
2. **Prepare.** Each consumer prepares V off the main thread:
   - The renderer parses V and builds the base features for both languages (iOS: 92 ms on the Simulator, §17). It then reports a small event: `{ kind: 'datasetReady', generation, dataset: 'stopCatalog', version }`.
   - The app builds its places and index from V.
3. **Activate.**
   - The app waits for a safe moment: no stop and no route motion open. That is the existing adoption gate (`router.idle()`, `src/app/catalog-adoption.ts`).
   - It then sends one transaction. That transaction advances the context epoch, names V in a new scene part `datasets?: { stopCatalog?: string; routeShapes?: string }`, and carries a context built against V.
   - The renderer swaps its base source while applying that transaction, before it sends `sceneApplied`.
   - The app switches to V only when that `sceneApplied` arrives. A tap from before the switch carries the old epoch and is dropped. **This epoch rule is what keeps an old selection from resolving against an incompatible catalog.**
   - **There is a gap.** The presenter advances `contextEpoch` when it sends, but the app switches to V only on `sceneApplied`. A tap in that window carries the new epoch while the app is still on the old version. The implementation must close it, either way:
     - hold stop taps until `sceneApplied`;
     - resolve them against V's place map, prepared in step 2.
4. **Miss** (Q5).
   - A renderer that has not prepared V, or cannot load it, rejects the transaction with a new recoverable reason, `missingDataset`, naming the datasets.
   - The app stays on the version the renderer has active and tries again at the next safe moment.
   - If the mismatch lasts after retries at three safe moments, the app falls back to §17's tolerance for that session (draw the open place inline, ignore taps on places it does not know), and records the mismatch for diagnostics.
   - Activation happens at a safe moment, not only at launch. Active sessions (an open stop, a journey, a reminder snapshot) keep the version reference they started with until they end (D5).
5. **Recovery.**
   - A snapshot carries `datasets`. A replacement renderer loads that version from local storage, with no bytes over the bridge.
   - `RendererCapabilities` reports the active version of each dataset (`datasets: { stopCatalog?: { version, builtAt } }`), so the app knows it from `initialize`.

**R10. Never over the bridge.**

- No dataset bytes go in `initialize`, `update`, `resume` or any renderer event. Only versions and dataset names cross the bridge.
- Staging happens outside renderer transactions.
- Staging never carries file contents through a plugin call either: native downloads the artifact itself from the URL and hash it is given (Q1).

**R11. Platforms.**

- Android reads the same artifact (its Gradle task copies `ios/App/App/stop-catalog.json`) and follows the same rules.
- GL JS and the web app keep inline data and the worker's refresh. `GlJsRenderer`'s stop catalog is the page's place list, so it changes exactly when the app adopts a new index (the adoption gate) and needs no `datasetReady`.
- `datasets` and `missingDataset` only add things. The presenter sends `datasets` only to a backend that reports `RendererCapabilities.datasets`.

### 19.4 How the open questions were resolved

The owner's decisions of 2026-12-04 answer the product questions. The rest are engineering choices made under them, which the owner may still veto.

| Question                                                         | Resolution                                                                                                                                                                                                    | By                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Q1.** Who owns the refresh?                                    | One owner per process: the data worker schedules, records and validates; a native file store downloads and stages from a URL and hash, so bytes never cross the bridge (R3 of 19.3).                          | engineering, under D4                                |
| **Q2.** Where does a refreshed dataset come from?                | (b): a published, versioned artifact from the release pipeline, per region, read by the page and the renderer alike. (a) and (c) are dropped.                                                                 | owner, D4, D10                                       |
| **Q3.** Does a failed or offline attempt use up the 24 h window? | An attempt that reaches the publisher does; one that cannot reach it does not, and retries at most hourly (R4 of 19.3).                                                                                       | engineering, under D5                                |
| **Q4.** May a repair skip the 24 h limit?                        | Yes: a missing or corrupt active dataset is repaired from local copies first, then by download if needed. A repair is not a refresh.                                                                          | owner (sensible default), D5                         |
| **Q5.** When to activate, and what about a mismatch?             | At a safe moment; `missingDataset` keeps the app on the renderer's version and retries; after three tries the session uses §17's tolerance. Sessions keep their version reference.                            | owner (D5) for safety, engineering for the mechanics |
| **Q6.** Where does the baseline live?                            | Optional and baked in (D4). Engineering recommends moving it into the web bundle (`public/`, outside the native fingerprint) so that OTA can ship a new baseline, with iOS reading it from the active bundle. | engineering, under D4                                |
| **Q7.** One `highlights` part, or a `liveHighlights` part?       | Decided on the measurements, as before.                                                                                                                                                                       | engineering                                          |
| **Q8.** Names                                                    | Keep `stops`, add `routeStops`. A rename would buy nothing now that the split is a cutover anyway.                                                                                                            | engineering                                          |
| **Q9.** Deleting the fallback                                    | There is no fallback (C8, D6).                                                                                                                                                                                | owner, D6                                            |
| **Q10.** Road shapes                                             | They get a dataset version and join this refresh, per region; per-shape tokens stay for recoverable misses.                                                                                                   | engineering, under D4, D5                            |
| **Q11.** Long sessions                                           | Check at the next safe moment once 24 h have passed, without a relaunch.                                                                                                                                      | engineering, under D5                                |
| **Q12.** New union members                                       | Allowed in v1: they only add things (D6's "additive compatible changes").                                                                                                                                     | owner, D6                                            |

No new product trade-off came up in this revision. If one does (for example, a region whose pack cannot load at all), it goes back to the owner.

### 19.5 What the presenter and iOS owners must test against this

The shared wire fixtures and decoder tests come first. They commit fixtures for each part: a partial context, an empty part and a complete snapshot, plus an explicit rejection on a v1-only decoder. TypeScript encodes them, and presubmit decodes them in `WireProtocol.swift` and `RendererWire.kt`.

**TypeScript presenter and host**

These are vitest tests, on the presenter with a fake renderer and on the host through its `Deps`.

- **Only changed parts are sent (C3, C4):**
  - Opening a place, switching side within it and closing it each send only the parts that changed.
  - Repeating an action that changes nothing sends nothing.
  - A part that is a new object but has the same value is not sent.
- **One transaction per action, in order:**
  - One transaction per synchronous action, sent before a camera command issued in the same task.
  - An epoch advance carries every context-scoped part that changed and leaves nothing from the previous place: its lanes, islands, crossings and callouts are cleared in the same transaction (C5).
- **Stale async results (C6):**
  - Lanes, islands or crossings that arrive after a close are dropped.
  - So are those that arrive after a switch to another place, or after opening A, closing it and opening A again.
  - Those for the current epoch go out alone, without an epoch advance.
- **Route mode (C9):**
  - `routeStops` and `routes` change without `stops` being resent.
  - A route-stop hit is checked against `routeStops`.
- **Cutover (C8):** the presenter sends only the v2 shape; an OTA manifest that needs it is held back on an older binary, which keeps its last compatible bundle (the hold-back gate's tests).
- **Recovery (C3, C9):** after `sceneRejected`, `attachReplacement` or `resume`, the next send is complete, and only changed parts are sent after that.
- **Language change and index refresh (C10):**
  - No catalog bytes are sent, and `stops` changes only through the open place's labels.
  - There is no walk over every place.
  - The scale fixture's counters on the fixture with at least 12,000 sides check bytes per part, commits per action and a selection payload of at most 5 KiB.

**iOS**

These are BusOverlay unit tests for the decoder, plus controller tests where they can run.

- **Decoding (C1, C8):**
  - A partial `replace.context` decodes: a missing part is unchanged, `[]` clears it, and `null` is rejected.
  - A complete snapshot still decodes.
  - A fixture this binary cannot decode produces an explicit rejection, not today's silent drop.
- **Validation against the merged result (C7):**
  - A `routeStop` callout target missing after the merge rejects the whole transaction, and no part is applied.
  - A rejected transaction does not advance the epoch.
- **Applying only what changed:**
  - A transaction with only `highlights` does not touch the stop, route or callout sources.
  - A transaction with only `stops` never writes the catalog's base source (`StopSplit`).
  - Source writes are counted per part.
- **Capabilities:**
  - Protocol 2 is reported.
  - `stopCatalog` is reported only after the catalog has loaded (D8).
- **Style reload and replacement:**
  - After a style reload, a new generation or a replay, the complete snapshot rebuilds every part once.
  - The catalog base is filled once per style or language, not once per part.

**Dataset refresh**

This belongs to whoever implements 19.3, not to the presenter or iOS owners unless the owner assigns it. It covers the earlier acceptance list, plus checks for D8:

- **The 24 h limit:**
  - No check at 23 h 59 m; one check at 24 h or later.
  - Concurrent callers make one attempt.
  - Relaunching, or recreating the renderer or style, inside the window makes no attempt.
  - A clock moved back is handled.
- **Failures:**
  - Offline, failed and rejected downloads keep the active dataset.
  - A corrupt staged file is thrown away.
  - A corrupt active file falls back to the previous version, then to the bundled baseline.
  - After an app update, a newer bundled baseline wins (D8, not in the earlier list).
- **Data changes:**
  - A changed dataset with removed stop ids is handled.
  - A language switch starts no refresh.
- **Activation:**
  - Activation is atomic.
  - A stop hit from the old epoch is dropped across a version switch.
  - `missingDataset` leaves the app on the renderer's version; after three tries the session uses §17's tolerance (Q5).
  - A tap between the activating send and its `sceneApplied` does not resolve against the wrong version (D9 gap).
  - No dataset bytes cross any bridge path.
- **Cost:** main-thread time and memory at startup and during a refresh are recorded. The device numbers belong to the device-measurement work.

## 20. YouBike stations (2026-12-13)

The map shows the YouBike 2.0 stations of Taipei and New Taipei: a badge with a generic bicycle (not the operator's logo, a registered trademark) from zoom 15 up. A tap rings the station and labels it on the map (its name, then "YouBike 2.0 · N docks"); there is no card. The catalog is static (TDX station lists, `public/geo/youbike.json`, `scripts/build-youbike.mjs`); without a live count the label gives the dock total, never "bikes" or "free"; live counts (Taipei only) are the `bikeCounts` part below.

- **A renderer-owned dataset (§18).** `RendererCapabilities.bikeStations`: the renderer draws and hit-tests every station from its own copy of the catalog. GL JS gets the app's parsed catalog in the page (`RendererMapHostOptions.bikeCatalog`); a native renderer reads `geo/youbike.json` from the synced web copy in its bundle (outside the native fingerprint, like the road shapes). No catalog crosses the bridge, and a native renderer needs only ids and positions.
- **Scene part `bikes`** (`BikeStationsState { visible, selectedId?, label?, dim? }`, deduped like the other state parts). `selectedId` is the tapped station: ringed, with `label` drawn beside it. `label` is the page's finished text in the UI language (lines split by `\n`), valid only with `selectedId` (with a fresh count, its second line is the count instead: "7 bikes · 3 free docks", plus "· 3 min ago" once the count is 2 min old or more); the renderer draws it as given, above the stop labels, and never drops it for space. On GL JS the label goes above its badge instead of under it when that covers fewer stop markers, chosen at the tap. The presenter sends the part only to a renderer that reports `bikeStations`, and again when one starts. Absent means hidden. `dim` (a stop or route is open): the renderer draws every badge plain and faint (about 60% opacity), no counts, so the open context leads; the tapped station's ring and label still draw at full strength. The page hides the stations (`visible: false`) during a ride.
- **Hit target `bikeStation`** (`{ id, screenDistancePt }`). Off the badge it ranks with signals, below stops, routes and buses. On the badge itself (`screenDistancePt` ≤ `BIKE_DIRECT_PT`, 10 pt, renderer-api/interaction.ts; `HitCandidateSorter.bikeDirectPt` in Swift) it ranks with the stops, by distance: a stop whose touch area or name merely overlaps the badge no longer takes the tap, and a tap on a stop's own marker still opens the stop. The host hands it to `onBikeStationTap`; the app labels the station (a second tap on it, a tap on bare map, a stop or a light, or a card opening clears it) and tells a screen reader what was tapped.
- **Live counts: scene part `bikeCounts`** (`BikeCountsState { ids, n, tone }`, parallel arrays keyed by station id, never by catalog index; capability `bikeCounts`). The renderer draws `n` on a station's badge as a pill with the number (above 99, "99+") from zoom 16.5, and below it a disc in the tone: `0` normal, `1` empty (hollow), `2` out of service (grey), `3` warn (reserved); an unknown tone draws as normal. A station not listed keeps the plain badge, which never means live. The renderer decides nothing: which number (bikes to rent), when a count is stale (8 min: longer than the fallback's 5 min plus the feed's lag) and the tones are the page's (core/bike-live.ts), so they change by OTA. The page sends only fresh counts for the stations within 3 km of the camera (typically 50–300, 1–5 KB), again on each poll and when the camera has moved 1 km. Polling (features/bikes/live.ts): the proxy's compact `GET /ntpc/youbike` every 60 s while the stations show and the page is visible; when it fails, Taipei's own feed (~960 KB) at most every 5 min, or at once on a tap on a station whose count is older than 2 min. New Taipei has no live source yet: its badges stay plain.
- **Shown from one store build on.** `BIKE_MIN_NATIVE` (core/bike-stations.ts): an app binary older than it never shows the stations, whatever OTA bundle it runs; the web always does. The page's code for it (features/bikes) is its own chunk, loaded the first time the map nears zoom 15.
- **Status:** GL JS (web, Android) and iOS (`NativeRendererController`, from `public/geo/youbike.json` in the bundle, read off the main thread the first time the scene shows them) draw them. The Android native candidate does not report `bikeStations`.

## 21. MRT and light-rail layer (2026-12-15)

The map shows the Greater Taipei MRT and light rail (Taipei Metro, New Taipei Metro's Circular and Sanying lines, the Danhai and Ankeng light rail, and the Taoyuan Airport MRT) as quiet background orientation: lines in their official colours, station discs and names. Static: the network is the bundled `public/geo/metro.json` (TDX, `scripts/build-metro.mjs`, read by `core/metro.ts`); there are no live trains. Station taps open a station card (below); stations are also found in search.

- **Style layers, not renderer drawing.** `core/metro-style.ts` builds one GeoJSON source (`metro`) and a fixed set of style layers from the network: lines (with a darker edge under the pale Y, O and LB), out-of-station change links (dotted), station discs (white, ringed in the line colour, from z11.5), one ink-ringed disc per interchange (same-name stations of one interchange within 150 m), and names (interchanges and termini from z11.5, the rest from z13; no 站 / "Station" ending; an interchange's name placed first, then a terminus, then the rest). Lines, circles and text only: no images, no `global-state`. The fragment (source, layers, base-map stand-ins) and how it goes into a style are `core/metro-inject.ts`.
- **Where in the style.** The layers go in below the first 3D-building layer, the first base-map label or the first layer of the app's own, whichever comes first (a raster or background layer, such as Liberty's `natural_earth` relief, never counts): above the roads, rail, bridges and flat buildings. On the GL map the station discs and names then move above the stop dots and icons, just below the stop names (`stop-label`), in the order discs, interchange discs, names, terminus names, interchange names; the stop names still win.
- **The base map's own subway.** Liberty draws the metro too: lines of class `transit` (`*_transit_rail*`) and points of interest of subclass `subway` and `subway_entrance` (in `poi_r1/r7/r20/poi_transit`). Inside a Greater Taipei box those features move to stand-in copies of their layers (`metro-base-<id>`, right after each, filter ANDed with the term; the base layer gets its negation), shown only while ours is not. So the two never double up, and the base map's subway is back on a ride, in the planner or with the layer switched off. Mainline rail (`rail`; 台鐵 and 高鐵 stations are subclass `station`) is untouched. The stand-ins keep the theme colours they were made with.
- **Three sets, switched by id.** Layers `metro-…` are the free map's; `metro-dim-…` are the same network faint (lines 30%, discs 45%, interchange names only at 55%), for an open stop or route; `metro-base-…` are the base map's stand-ins. A style starts with the free map's set on and the other two off.
- **Scene part `metro`** (`MetroLayerState { visible, dim? }`, deduped; capability `metroLayer`). The renderer shows `metro-dim-…` when `visible && dim`, the other `metro-…` layers when `visible && !dim`, and `metro-base-…` when not `visible`. Nothing else: it writes no paint. The page hides the layer on a ride, an active trip or a plan (`visible: false`), dims it with a stop or route open, and sends `visible: false` when the layer is switched off in Settings (Settings → Map layers → MRT, on by default).
- **GL JS** (web, Android): the page hands the built style over (`RendererMapHostOptions.metroStyle`, again on a language change; `null` when switched off, which removes the layers and stand-ins and restores the base layers' own filters) once the first view has drawn. `backends/gl-js/metro-layer.ts` adds it at runtime (a change asked for while MapLibre rebuilds its style is made when the rebuild ends) and keeps the stop names clear of the interchange and terminus names and of the open station's ring and exits (obstacle boxes, as for the bike badges and the tapped bike station's label).
- **Native (iOS):** the map takes its style once, at start, so the fragment goes into the base style the page compiles there (`compileNativeBaseStyle`'s injector, `renderers/native-metro.ts`). The map's first frame does not wait for the MRT chunk: the fragment built at an earlier start is kept in localStorage (`tpbus.metroStyle.v5`, per app bundle version and language) and injected from there with no network read, chunk load or native call. Only a start with nothing kept (the first after an install, an OTA bundle or a language change) builds it, and waits at most 1.5 s; past that the map starts without the layer and has it from its next start. Once its own layers are in, the renderer moves the MRT's up among them (`Renderer/MetroLayers.swift`), since MapLibre places the top layer's labels first and the base style lies under every stop: the station discs and plain names just under the stop names, the interchange and terminus names over them, the open station's set over those and the active stop. After that it only sets each `metro-` layer's `isVisible` from the part. A language change or the Settings switch reaches the native style itself at the next start; the part hides the layer (and shows the base map's subway) at once. The Android native candidate does not report `metroLayer`.
- **Shown from one store build on.** `METRO_MIN_NATIVE` (core/metro-gate.ts): an app binary older than it never gets the layer, whatever OTA bundle it runs; the web always does. The network and the style builder are their own chunk (features/metro); the launch bundle carries the scene part, the gate, the wiring and the injector (core/metro-inject.ts).
- **Station taps are found by the page** (step 3). No renderer reports MRT stations as hit targets. The presenter asks the page (`metroHitsAt`) for the stations near each tap's `coordinate`: discs within 22 pt at the camera's zoom (from z11.5; the map's pitch is ignored), as HitTarget kind `metroStation` (`id`: the tapped disc's own id, its first station id, so an interchange whose discs stand apart, such as the Airport MRT's 台北車站 400 m from the BL/R one, rings the disc tapped). Below z14 only a tap on the disc itself counts (≤ 10 pt): a station's touch area would otherwise cover much of the map, and a tap meant to close a card would open a station. On the disc (≤ 10 pt, `METRO_DIRECT_PT`) a station ranks with the stops by distance; farther out a stop, route stop or bus wins, as for bike badges (§20). A station is actionable only while the layer shows in full (`visible && !dim`). The same path serves GL JS and native, so iOS needs no native hit testing.
- **`metro.selected`** (`MetroSelection { at, name?, exits[{ at, label, near? }] }`, only with the layer in full): the open station's ring, its name and its exits. The renderer writes it, as points, into its own small source `metro-sel` (`core/metro-selection.ts` `metroSelectionFeatures`: a `ring` point with the `name`, `exit` points with their `label` and `near`), drawn by `metro-sel-ring` (an ink ring round the tapped disc), `metro-sel-name` (the station's name, always drawn, on a side clear of the exits when there is one; the free map's three name layers leave that name out meanwhile), `metro-sel-exit` (with its number from z15.5; the nearest exit filled ink when the rider is within 500 m) and `metro-sel-exit-label` (placed before the station names, which take another side). These layers show whenever the layer is `visible`. The renderer adds nothing else: which exits, which is nearest and the labels (the number on the station's signs: `A1-E3` is `3`; an unnumbered exit has none; one label within 25 m drawn once) are the page's (`features/metro/station.ts`). Native writes the source on change (`MetroLayers.sync`), and keeps the stop names off the ring with a clear image its size.
- **The station card** is the map's bottom card (`#mapcard`, kind `metro`; `ui/map-card.ts`), not a nav frame: name and line discs (none on a one-line station: the row has it), a plan-a-trip-here button, ✕, then one row per line: its ends as seen from here, each side's branch termini joined with `/` (`南勢角 ⇄ 蘆洲/迴龍`; at a terminus `往 南港展覽館`), and the timetable's `↻ 每 N 分`. Near a last train the row splits, one line per branch, each with the last train to the farthest place still served tonight and that train's own time (`往 老街溪 · 末班 23:08`, then `往 機場第二航廈 · 末班 23:38`), amber within 15 min; a direction not yet running says its `首班`; a closed line says `首班 HH:MM`. It refreshes every 30 s, adds no history, and closes on a tap on bare map, a second tap on the same disc, another card, an open stop or route, or the layer going away. A tap below z15.8, and a station chosen in search, move the map to the station at z16.8, midway between the top chrome and the card. It is measured once the card has stopped moving with the home sheet under it, and on a tilted map by where things are on screen. Closer in, a tap moves the map only when the card or the top chrome would cover the station. Search lists up to three stations (a `捷運` / `MRT` chip; first when the match is exact or a prefix, after the results that start with the query when a name holds every typed word, as "city hall" does in Taipei City Hall, else last; Enter opens the first row shown). The logic is `core/metro-station.ts`; the controller is `features/metro/controller.ts` (in the metro chunk).

## 22. The journey planner's trip on the map (2026-12-22)

A plan or an active trip draws its lines (`planLeg` highlights) and its marks, and none of the city's stops: they covered the line, and the end of a long trip was a line that stopped beside a town.

- **Marks are highlights with one point** (`features/plan/model.ts` `optionMarks`, `endMarks`). `planStop`: where the shown option boards, changes and gets off, a white dot ringed in its ride's colour with its name (`label`). A train's mark stands on the end of its line as drawn. A change within 25 m is one mark, in the colour of the ride boarded; two poles of one name, or two lines of an interchange that end apart, are two marks and one name. The rings keep their room among the labels, so the base map's names move off them. `planStart`: a hollow grey ring, the From field's sign; `selected: false` when the trip starts at the rider's own location, whose dot is already there. `planDestination`: the red pin, the To field's sign. An active trip drops the start once the rider is on the first ride.
- **The city's stops leave the map while a trip is open** (`tripOpen` in TypeScript, `WireTransitContext.tripOpen` in Swift): with a trip line, or with both ends while it is being planned. A single end leaves them, since the stops around it help. The stop layers are hidden, not drawn at opacity 0: an invisible stop still takes its place in the label collision, which kept the base map's place names off the map at city zoom.
- **Walks** (`planLeg` in the slot no ride uses, `PLAN_WALK_COLOR`) are grey dots, so they do not read as a ride: `plan-legs-walk` on GL JS, `TripMarkLayers.walks` on iOS.
- **Names stay whole** (`backends/gl-js/plan-name-sides.ts`; on iOS `TripNameSides` in BusOverlay with `Renderer/TripNames.swift`, the same rule): once the camera and the sheet rest, each stop's name gets one side of its mark where it is whole on the screen, clear of the sheet, the pin and the other names, and not nearer another stop's ring than its own if that can be helped. A name with no such side is left out.
- **GL JS** draws the marks in `backends/gl-js/plan-marks-layer.ts`, **iOS** in `Renderer/TripMarkLayers.swift`, with the same sizes and colours. An iOS binary from before this draws nothing for a single point, and keeps the city's stops. The Android native candidate accepts the marks and does not draw them; to an Android binary that does not report `planMarks` they are not sent, since it would refuse the whole context.
