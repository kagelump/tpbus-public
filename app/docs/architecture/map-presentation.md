# Map presentation, camera, renderer host and backends

> **Status: approved by the owner 2026-12-04; proposed 2026-12-02 and revised the same day for owner decisions D3 (semantic parity) and D6 (hard cutover) ([README](README.md#decisions)).** Part of the [architecture plan](README.md). It implements the ownership table of [renderer contract §2](../renderer-contract.md#2-ownership-and-dependency-boundaries) and the North Star of §18. It proposes no protocol change, except where marked as a decision for the owner.

## Today

```
main.ts ── adapter = (nativeHost ?? new MapAdapter()) as unknown as MapAdapter
   │          ├─ GL:     backends/gl-js/map-adapter.ts (1,891) → maplibregl.Map, bus-layer (1,489), stop-layer, signal-layer, labels, chevrons …
   │          └─ native: renderers/native-map-host.ts (1,893) → renderer-host/scene-presenter.ts → native-renderer-client → iOS/Android
   ├─ ctl = ui/controller.ts SceneController(adapter): sheet p → core/scene.sceneAt → adapter.apply(frame)
   └─ nativeHost: 24 native-only calls (setRideAhead, setRideWatches, rideBusInBand, fitRide, setStopMarks, visibleBounds …)
renderers/gl-js-renderer.ts: protocol-complete; backends/gl-js/gl-map-driver.ts implements its GlMapDriver over MapLibre (3.6a),
   not yet wired to the app (3.6c)
```

- **`main.ts` has no declared map interface.** It programs against about 87 members of the `MapAdapter` class (53 top-level, 34 nested such as `adapter.buses.*`, `adapter.signals.*` and `adapter.map.*`). `NativeMapHost` imitates that class with stub `stops`/`labels` objects, a 19-member fake `map`, and about 10 no-ops. The cast hides whatever is missing.
- **Presentation decisions sit inside the backends and are duplicated** ([README](README.md#why-now)). Examples:
  - **Bus look:** muted, focused, and the `passedS + 25` cut (the 60 s grey is gone: a silent bus keeps its look until its hide limit, then is hidden; renderer contract §7). It lived in `native-map-host.ts` and in `bus-layer.ts`; since step 3.4e both take it from `presentation/fleet-channel.ts` (`fleetShows`, `busLook`, `busBodyHex`), with one margin (`TOKENS.stop.atStopM`, 30 m).
  - **Lanes and bays:** the same algorithm in both, with `LANE_FADE_M = 180` hard-coded in TypeScript and again in `LaneStyle.swift`.
  - **Island colours, stop roles and marks:** palette index in one, hex and state codes in the other.
  - **Signal gates:** native showed signals at zoom ≥ 15.5, at most 60, within visible bounds; GL JS at zoom ≥ 16, within a 25 % padded box, and only with an approach (arms ≥ 44 px, about z17.25). Since step 3.4f both take native's gate from `presentation/signal-channel.ts` (`signalFeatures`, `signalGate`) and `TOKENS.signal`.
  - **Tap ambiguity:** 14 pt in one, 6 px in the other.
  - **The route overlay:** built as GL-shaped GeoJSON by `core/route-map.ts`, then parsed back into typed fields by native.
- **The desired scene is assembled in `NativeMapHost`.** It rebuilds whole parts (`buildPlaceStops` still loops over every place) and hands them to `ScenePresenter`. `ScenePresenter` merges them into one `TransitContext` and suppresses a send by deep `sameData`. GL JS has no desired scene at all: it writes MapLibre directly and recovers from MapLibre's own style snapshot.
- **Camera policy is spread over several places:**
  - `core/scene.ts`, the sheet interpolation.
  - `core/fit.ts`, a TypeScript projection fit (`FOV_DEG = 25`) used for native too, although contract §4 gives projection-dependent fitting to the renderer.
  - Two Smart Follow loops in `features/follow/controller.ts`: `smartRideCamera` (GL JS, per frame) and `nativeRideStep` (native, per leg). Since step 3.6d only the per-leg loop is left (`rideStep`).
  - Sticky axes were kept in `ride.zoomOffset`/`lookUntil`, and `CameraStateTracker.sticky` in `renderer-api` also tracked them, though nothing read it. Since step 3.5e the rider's zoom while following has one copy, `CameraDirector.sticky.followZoomOffset`, and the tracker keeps checkpoints only; `lookUntil` and `paused` are the follow view's mode.
  - Since step 3.5b, `main.ts`'s own moves (◎, the heading, the compass, launch, nearby, reveal) go through `presentation/camera-director.ts`, and since 3.5c the route and stop screens' (route fits, stop anchors, a place opening); the paths above (the sheet's per-frame scrub, Smart Follow) do not yet.

## Target

```
features ──MapIntent slots──► presentation/ (pure)  ──SceneChannels──► renderer-host/ ──SceneTransaction / CameraCommand──► backend
        ──CameraIntent─────► presentation/CameraDirector ───────────────┘          ▲ events (taps, gestures, settled, watches)
                                                                                     └──────────────► shell event stream
```

### `MapIntent`: what the app wants shown

The intent is semantic. It holds ids, selections, flags and handles; no geometry for data the renderer owns, and no colours. Each slot has exactly one writer.

```ts
export interface MapIntent {
  base: { theme: { map: ThemeId; stop: ThemeId }; lang: Lang; power: 'normal' | 'low'; profile: 'map' | 'stop' | 'route' | 'ride' };
  screen: StopMapIntent | RouteMapIntent | SearchMapIntent | null;   // writer: the mounted screen
  home: HomeMapIntent | null;                                         // writer: features/home (card in view, starred sides)
  journey: JourneyMapIntent | null;                                   // writer: services/journey (ride-ahead, destination, watches)
  location: LocationMapIntent;                                        // writer: features/location (fix, heading, journey mode)
  fleet: FleetMapIntent | null;                                       // writer: services/fleet (view handle, scope, focus vehicle)
  signals: SignalMapIntent | null;                                    // writer: services/signals (evaluated heads in scope)
}

export interface StopMapIntent {
  kind: 'stop';
  placeId: Id;
  selectedLocationId: Id | null;
  sides: readonly { locationId: Id; label: string; secondary?: string }[];    // localized side destinations (live-derived)
  lanes: { ids: readonly Id[]; loaded: boolean };                              // the renderer/presenter resolve geometry
  nextBus?: { vehicle: VehicleKey; locationId: Id } | null;
}
export interface RouteMapIntent {
  kind: 'route';
  routeId: Id; direction: Direction;
  overlay: RouteOverlay;              // typed output of core/route-map (no GeoJSON property bags)
  selectedOccurrence: number | null;
  context?: { stopId: string; locationId: Id } | null;
  rideDestination?: number | null;
}
// HomeMapIntent: { activeLocationId: Id | null; starred: readonly Id[]; glow: boolean; zoomedOut: boolean }
// SearchMapIntent: { matchingPlaceIds: readonly Id[] }   (wide screens only)
```

`core/route-map.ts` returns a typed `RouteOverlay` with segments, occurrences, loop, branches, approximate stretches and labels with roles. GeoJSON becomes a GL JS backend detail. This closes the parse-it-back path in `NativeMapHost` and the context-pill difference ([README](README.md#still-open): cosmetic under D3).

### `presentation/`: pure channel builders

```ts
export interface PresentationInputs {
  intent: MapIntent;
  catalog: CatalogSnapshot;                 // places, sides (for backends without stopCatalog)
  geo: { lanes: LaneLookup; islands: IslandLookup; crossings: CrossingLookup };
  fleet: FleetSample;                       // sampled predictor View at a Clock time
  caps: RendererCapabilities;
  tokens: PresentationTokens;
}

/** Each builder is pure and memoised on the identity of the inputs it reads, so dirtiness is semantic, not a deep compare. */
export const channels = {
  stops:      (i) => StopPresentation[],       // only the open place's sides with stopCatalog; every side inline without
  highlights: (i) => SemanticHighlight[],      // lanes, bays, islands, crossings, nextBus, rideAhead (one rule, all backends)
  callouts:   (i) => MapCallout[],
  routes:     (i) => RouteGeometry[],          // shape refs with routeShapes; points inline without
  fleet:      (i) => FleetState,               // VehicleTrack + FleetPathSync (pushNow without its timers)
  signals:    (i) => SignalState,              // display gate: one rule (decision: native's or GL's thresholds)
  location:   (i) => LocationPresentation,     // computeLocationPresentation moves here from core/journey-position
  profile:    (i) => RenderProfile, interaction: (i) => InteractionPolicy, basemap: (i) => BasemapState,
};
```

**Tokens.** `presentation/tokens.ts` holds the shared constants: the fallback grey for a malformed colour, `atStopM`, lane fade and bay length, the signal gate (min zoom 15.5, at most 60 controllers, no padding around the view), the palette and the approach colour (taken from the renderer contract's `DEFAULT_APPEARANCE_TOKENS`, so a colour crosses the bridge once as a token, not once per track as `colorHex`). Route colours are not tokens yet.

**Parity fixture.** `tests/fixtures/renderer/tokens.json` is generated from `tokens.ts` (`npm run build:tokens`, Phase 0) and is to be read by the Swift and Kotlin tests, which adopt it with the next native change. It replaces `paletteHex`, `TransitStyle.boardingColors` and the unchecked copy in `LaneStyle`.

**How the hosts take the channels today (step 3.4i).** `MapIntentStore` hands each context write to the map host as a `SceneWrite` (`MapHost.updateScene`). Both `NativeMapHost` and `MapAdapter` turn it into their `SceneInputs` with `applySceneWrite`, the one place the input rules live (`presentation/scene-input-rules.ts`: the place index, the home marks' colours, what a place change clears), and build their channels with their own `SceneChannelBuilder`: the inputs differ by renderer (`rendererStopCatalog`). Native sends the channels; GL JS draws them, and keeps only its drawing (fades, DOM pills and dots, the pill placement). ESLint keeps `ui/` and `renderers/` from importing the input rules, so a host cannot grow its own copy. The five differences left after 3.4h (the context and ride-destination pills, the ride destination's taps under a hidden focus, what a place change clears, an unresolved bus's label and colour, the occurrence a route stop's pill opens) are settled on native's behaviour ([migration plan](migration-plan.md), 3.4i).

**Tap policy.** `presentation/tap-policy.ts` maps `HitTarget` to an app action: what is actionable, the ambiguity cluster size (one number), and stops winning over buses. The host applies it, and features receive resolved taps ([app-shell.md](app-shell.md#inbound-map-and-sheet-events)).

**What moves where:**

| From | To |
| --- | --- |
| `NativeMapHost`: `buildPlaceStops`, `sync*` lane, bay, island, callout and route code, `NativeFleetCoordinator.pushNow` sampling, `NativeSignalCoordinator` gating | the builders above, with their existing tests |
| `MapAdapter`: the duplicated policy | deleted once GL JS draws from channels |

### `CameraDirector`: one writer of camera commands

```ts
export interface CameraIntent {
  id: string;
  source: 'selection' | 'restore' | 'reveal' | 'recenter' | 'smartFollow' | 'arrival';
  target: FitTarget | { axes: Partial<CameraAxes> };     // fits are expressed as targets; the renderer fits (contract §4)
  owns: readonly CameraAxis[];                            // axis ownership: a stop open owns center+zoom, not bearing
  animation: 'instant' | 'ease' | 'flight';               // reduced motion handled here
}
export class CameraDirector {
  constructor(host: RendererHost, layout: ReadStore<LayoutState>, clock: Clock);
  request(intent: CameraIntent): Promise<'completed' | 'interrupted' | 'superseded' | 'rejected'>;
  onGesture(e: CameraGesture): void;                                       // manual axes become sticky (contract §4 precedence)
  readonly sticky: StickyAxes;                                             // the single copy (since 3.5e; not CameraStateTracker's)
  restoreSticky(s: StickyAxes): void;                                      // a suspended follow view's snapshot given back
  readonly camera: ReadStore<CameraAxes>;                                  // last settled camera, for frames and restore
}
```

- **Today (step 3.5b).** `presentation/camera-director.ts` holds the director with axes-only intents: `request(intent)` and `stop()` over a `CameraHostPort` (`moveCamera`, `stopCamera`) that `backends/gl-js/gl-camera-port.ts` (MapLibre's `jumpTo`/`easeTo`/`easeId`/`stop`) and `NativeMapHost` (its `CameraDriver`) implement. An intent owns axes and the others are left as the camera has them; targets are the app's numeric `Camera`, not `CameraAxes`, until the fits move to the renderer; reduced motion stays with the backends, which already honour it (MapLibre, and `RenderProfile.motion` natively). The GL port tags every move as the app's own (event data with no `originalEvent`), so GL's user-move checks never read an app move as a gesture; only an intent marked `byUser` (the compass on a route) carries a synthetic `originalEvent`, as `main.ts` passed it before. `main.ts`'s own moves go through it (◎, the 3D heading, the compass, the launch view, nearby, a stop or card opened off screen, the card in view, Back's stop), and ESLint keeps `main.ts` and `features/` off `adapter.map.jumpTo/easeTo/stop`. Not yet intents: the sheet's frames and `ctl.easeCameraFrom` (route and stop, 3.5c), `setInteractive` (3.5d), the sticky axes (3.5e) and Smart Follow (3.5f); `onGesture`, `sticky` and `camera` come with them.
- **Today (step 3.5c).** The route and stop screens' moves are intents too. A *scene move* (`SceneMove`) moves the open place's camera rather than the map's, owning every axis: `fit` (a route fit: entry, refit, arrival, ◎ on a route, the selected stop, the stale-stop reassert; it sets the stop and the free camera; the host eases from where the camera is, so a fit carries no start), `anchor` (the stop view's camera alone: a side, a resize) and `open` (a place opened: the sheet settles into the stop view). `ui/scene-camera-port.ts` is the director's port: it hands a scene move to `SceneController`, which stays the animator of the place's camera on both hosts (its per-frame tween on GL JS, one `animateCamera` command on native, so `ctl.stop`/`ctl.free` stay true and the frames keep the sheet's band), and every other move to the host's own port, routing on the move's kind (the compass on a route stays a map move). `stop(scope)` ends the map's motion (`map`, as in 3.5b), the map's motion and a route gesture with it as the app's own (`gesture`, MapAdapter's `stopRouteMotion`), or the scene's transition (`scene`, `cancelCameraAnimation`: a fit's tween on GL JS; any running scene command on native, as before). The controller's eases resolve with their end (best-effort; a native transition passes on the host's outcome). The controller takes a `SceneMapHost` (its Deps), and ESLint keeps `main.ts` and `features/` off `easeCamera` (named `easeCameraFrom` until its unused start went), `moveTarget`, `enterStop`, `cancelCameraAnimation` and `stopRouteMotion` (features/follow keeps its two until 3.5e/3.5f). The route fits read their band from `routeBand`, as the map is framed (with the side sheet's map column, `column`, in short landscape). Still outside the director: the sheet's per-frame scrub and settles (`apply`), closing a place (`ctl.closeTo`, the sheet's movement with the camera's ease to the free camera inside it), the scene cameras' direct seeds (`ctl.stop`/`ctl.free` writes with `render()`), and the follow view's camera.
- **Today (step 3.5d).** Whether the map takes gestures is the director's too: `interactive(on)` hands it to the port's `setInteractive` every time (not remembered, not a move). The scene port passes it to the host's port; `NativeMapHost` sends its interaction policy (`pan`, `zoom`, `rotate`, `pitch` while browsing, `doubleTapZoom`), and the GL port passes it to `MapAdapter.setInteractive` until GlJsRenderer replaces it (3.6). `SceneController` is the one caller: at its threshold (on at a settled stop detent, on the route screen and on the plain map; off while the stop sheet is between detents), when a place opens or closes, and on entering route mode (MapAdapter no longer switches gestures on itself there, so both hosts switch on at the same moment). ESLint keeps `main.ts` and `features/` off `setInteractive` and off any `enable`/`disable` (features/follow's too since 3.5e).
- **Today (step 3.5e).** The sticky axes have one copy, the director's: `sticky` is `{ followZoomOffset }`, the rider's zoom while following, relative to the ride's own (`RIDE.zoom`). Only it has a copy to move: a pan while following is the follow view's mode (`lookUntil`, `paused`, in `core/follow/follow-view.ts`, which [active-journey.md](active-journey.md) keeps there), and the ride takes no rotation, so there is no manual bearing to keep. `onGesture` writes it: `{ kind: 'end', camera, from }` when a gesture that kept the bus in the band ends (follow-view's relative rule, `rideZoomOffset(RIDE.zoom + offset + camera.zoom - from.zoom)`, where `from` is the camera the ride last set, so a leg's automatic zoom-out never becomes the rider's choice: contract §4; no `from`, no change), and `{ kind: 'recenter' }` for the follow button's return to the bus or resume (back to 0). A new ride starts from `NO_STICKY` and a suspended one from its memo's snapshot (`restoreSticky`); a ride's end clears it (after a suspend has taken its snapshot); `restoreSticky` keeps a restored zoom within the ride's range, as a gesture's is. Both Smart Follow loops read it; `smart.zoomOffset` is the offset the current scene or leg was framed at, the baseline a step compares with to see a zoom, not a copy. `CameraStateTracker` keeps checkpoints only (its `sticky`, `resetFollowPreferences` and `resumeFollow`, and `ScenePresenter.setSmartFollowActive`, are gone). The ride's gesture policy is the director's too: `rideGestures(on)` hands it to the port's `setRideGestures` every time (GL JS: `MapAdapter.setRideGestures`, the handler calls moved from features/follow, except that a ride's end leaves mouse rotation to `setInteractive(true)` on a non-interactive map; native: the policy's `rotate`, with zoom about the centre from `anchorGesturesToCenter`, set by the journey mode as before), and ESLint keeps features/follow off the handlers. Still outside the director: Smart Follow's own camera (GL JS's per-step `smartRideCamera` and native's leg fits, step 3.6), the ride's end ease and `stopRouteMotion`, and the sheet's per-frame scrub.
- **Today (step 3.6d).** `gl` (`GlJsRenderer` over `MapLibreDriver`, behind `RendererMapHost`) is the default on web and Android wherever `gl-legacy` was (native stays native; `src/app/platform.ts` `chooseMapKind`); `?map=gl-legacy` kept `MapAdapter` for browsing until 3.7 deleted it, with its ride camera holding still. Smart Follow has one loop, the per-leg renderer fit (`fitRide`) with its framing watches; GL JS's per-frame `smartRideCamera`, `smartRideViewport`, `rideBusPoint`, `blendCamera`, `planSmartScene`, `smartHalfway`, `smartLocalCamera` and `renderNow` are deleted. The ride's end is a director `restore` fit and its start ends the map's motion with `stop('gesture')`, so `features/follow` uses no scene camera member (ESLint `NO_DIRECT_SCENE_CAMERA`). GL's framing watches on a ride's bus read the contract's tracks (since #617, when GL's fleet moved onto them; before, the bus layer's drawn position), and are reported on the map's frames and the bus canvas's.
- **Framing insets come from the layout model, applied once** ("pad once", contract §15).
- **Today (step 3.7).** `MapAdapter`, `AppMap` (`ui/map-api.ts`), the `gl-legacy` backend and its Debug-tab option, `GlCameraPort` and the cast are deleted: `main.ts`'s `adapter` is the renderer host on every backend (`buildMap` returns it and, on gl, the GL JS backend's own objects for the dev diagnostics). The GL backend types its map as MapLibre's own `Map`. `SceneController` no longer steps the camera per frame: every scene transition is one `animateCamera` command on both renderers (only the stop anchor tweens while the sheet is dragged or settles). The host's stubs for MapAdapter's shape and its `map` facade are gone: main.ts reads `liveCamera()`, `mapReady()` and `onMapEvent()`, and the view hook takes `glMap()`.
- **Smart Follow has one loop:** `planSmartLeg` plus framing watches, in the journey's follow view ([active-journey.md](active-journey.md)). The GL JS per-frame `smartRideCamera` and its JavaScript projection are deleted (step 3.6d).
- **Stop and route framing become `FitTarget`s.** Native fits with its own projection. GL JS fits with MapLibre's `cameraForBounds` inside its backend. `core/fit.ts`'s fixed-FOV fit remains only as a GL JS helper, and only if it is still needed.
- **The sheet no longer drives the camera frame by frame** (`ctl.onFrame` → `adapter.apply`). The map switches framing at the settled detent, as the north star asks: discrete coordinated transitions, no `p ∈ [0, 1]` scrubbing.

### `renderer-host/`

`ScenePresenter` moves here, together with the transaction half of `NativeMapHost`:
- the ease chains and deferred frames;
- capability-driven inline fallback and resend on `missingPath`/`missingRouteShape`;
- the fleet push cadence and the sheet-motion hold;
- viewport and exclusion measurement, which reads the DOM and is marked as such.

```ts
export interface RendererHost {
  /** Called by the app root when presentation output changes; only changed channels are sent, in one transaction per task. */
  present(channels: Partial<SceneChannels>): void;
  camera(command: CameraCommand): void; cancel(id: string): void;
  readonly events: Subscribable<RendererEvent>;
  readonly capabilities: ReadStore<RendererCapabilities>;
  snapshot(): SceneSnapshot;            // the desired scene: diagnostics, replay, e2e assertions
  replaceBackend(next: TPBusRenderer): Promise<void>;   // disposable renderer: new generation + replay (invariant 1)
}
```

**Dirtiness becomes cheap:**
- A channel is resent only when its builder returned a new object. That is the per-channel dirty tracking the context-channel work asks for, done by construction instead of by a deep compare. It lands with 3.3's intent slots, which make memoising each builder by its inputs safe: today a caller can change a builder's input in place (the place list, `weightOf`), so a builder skipped by its inputs could show stale stops.
- Measured in step 3.2 (the ≥ 12k-side fixture, `sameData` nodes walked per action): the presenter's compare already stops at a part the host did not set again, so it walks only the parts rebuilt. With `stopCatalog`, every action walks at most 15 nodes, and 320 (the open place's sides) when the same stop opens again. The inline fallback (older natives) walks the city on that reopen (120,300 nodes) and up to about 10,000 on a switch or close. The byte saving needs the wire split anyway (3.8).
- `buildPlaceStops` no longer scans the city on a tap: with `stopCatalog`, the `stops` builder reads only the open place.
- A ≥ 12k-side fixture in the host tests asserts the earlier acceptance: zero catalog bytes, zero unchanged channels, one synchronous commit and at most 5 KiB per selection.

**Decision for the owner:**
- Splitting `TransitContext` on the wire into independently replaceable channels (stop selection, routes, highlights by kind, callouts) is a protocol change to a shipped v1. It needs ratification and a `minNativeVersion` cutover.
- With builders memoised per channel, the host can already avoid rebuilding unchanged parts on the TypeScript side. Only the wire still carries one `context`.
- Recommendation: measure after Phase 3, then decide.

### Backends

- **`backends/native/`:** `NativeRendererClient` (the wire encoding, the compact motion columns, the inline fallbacks), the iOS and Android transports, and style compilation. They move unchanged. `data/base-style.ts` moves here too.
- **`backends/gl-js/`:** `GlJsRenderer` (already protocol-complete) plus a real `GlMapDriver` assembled from `MapAdapter`'s internals:
  - style loading, tile protocols, the offline tile cache and the launch grid (`data/tile-cache.ts` moves here);
  - `bus-layer`, `stop-layer`, `signal-layer`, labels and callouts, and the chevron march;
  - real hit testing, returning `HitTarget`;
  - style-rebuild recovery and the ride map profile.

  GL JS keeps receiving data inline (it reports `stopCatalog: false`, `routeShapes: false`, as decided earlier). It draws what the channels say and decides nothing.
- **Only `src/app/` constructs a backend.** The detection logic in `renderers/map-kind.ts` (moved from `ui/map-kit.ts` in step 0.8) and `renderers/native-availability.ts` moves to `src/app/platform.ts`. `NativeMapHost` stops constructing `NativeIOSRenderer`/`NativeAndroidRenderer` itself.

### Semantic parity (D3)

Every backend must agree on **meaning**, not pixels:

| Must agree (semantic) | May differ (presentation) |
| --- | --- |
| What is selected, and what a tap on any target selects or opens | Line weights, colours within the palette's roles, label typography |
| Navigation outcomes: Back, close, route and stop open | Animation curves and durations, within the camera contract |
| Hit semantics: which targets exist, their priority, their ids | Exact label placement and collision choices |
| Essential information: which stops, routes, buses, signals and callouts are shown, with what role, and when they are hidden | Cosmetic extras, such as a pill that repeats information already on screen |
| Behaviour: follow, framing watches, ride-ahead, freshness-driven hiding | Rendering technique (canvas, symbol layer, native view) |

Consequences:
- The pure channel builders are the single definition of the semantic column. A difference there is a bug on one backend.
- Native improvements to drawing or interaction may ship without waiting for GL JS to match them cosmetically.
- The conformance tests and the browser flows assert the semantic column (the view hook's scene, hits and selection), not screenshots. Flows that check how GL JS draws are marked as GL-specific ([e2e/run.mjs](../../e2e/run.mjs)).
- An incompatible change to the renderer contract is a hard cutover (D6), never a second wire path kept for an older backend.

### Native parity

| What | Today | Target |
| --- | --- | --- |
| Wire schema | hand-written TypeScript, Swift and Kotlin; inline JSON in tests (at `e4b6ccf`; since the shared fixtures the Swift and Kotlin decoder tests read the shared `tests/fixtures/renderer/wire/` and `wire-contract/` fixtures) | a JSON fixture corpus `tests/fixtures/renderer/wire/*.json` (valid and invalid transactions, expected validation results) that the TypeScript, Swift (`swift test` in `native/BusOverlay`) and Kotlin tests all read. Schema-generated types are a possible later step, not a prerequisite |
| Motion | shared `motion-golden.json` ✔ | unchanged |
| Shape token | literal values copied into three test suites | read from one fixture |
| Palette, lane tuning | one TypeScript source (`presentation/tokens.ts`, Phase 0) and a generated `tokens.json`; the Swift and Kotlin copies are not yet checked against it | `tokens.json` read by the native tests |
| Conformance | TS fake + GL mock + TypeScript wire clients over a fake bridge | the same, plus a native-side runner of the conformance scenarios over the wire corpus (only where the toolchain exists; optional presubmit step that is skipped, not failed, without Xcode or Gradle) |

## How `AppMap`/`MapAdapter` retire

Each step leaves Android production (GL JS) working.

1. **Extract the builders** from `NativeMapHost` into `presentation/` with their tests. No behaviour change on native. This is the TypeScript half of the context-channel work.
2. **Make `MapAdapter` draw from the same channels.** It consumes `SceneChannels` through a temporary internal method instead of its own policy. This removes the duplication early, while Android still ships GL JS, and both backends now show one policy. Done in steps 3.4e–3.4i: the fleet, signals, stop context and route are drawn from the channels, and the map intent sink is gone.
3. **Make features write intents, not adapter calls.** `main.ts` sections (then features) set `MapIntent` slots and request `CameraIntent`s. Every `adapter.*` call site disappears this way, including the 47 raw `adapter.map.*` uses and the ride-ahead layer `main.ts` builds itself.
4. **Build `GlMapDriver` from `MapAdapter`'s internals** and point the app root at `GlJsRenderer`, behind a dev flag that runs the app on either backend; every product-behaviour flow passes on both before the switch. No temporary driver is built ahead of this step (moved from an earlier step). GL JS is now just another `TPBusRenderer` behind the host.
5. **Port the e2e flows** from `__tpbus.adapter` to `diagnostics.scene()` ([app-shell.md](app-shell.md#diagnostics-surface-replaces-windowtpbus)), and apply the GL JS test dispositions.
6. **Delete** `AppMap`, `MapAdapter`, `ui/map-api.ts`, the `as unknown as MapAdapter` cast, the `NativeMapHost` stubs and shim map, `SceneController`'s per-frame stepping (`smartRideCamera` went in step 3.6d).
