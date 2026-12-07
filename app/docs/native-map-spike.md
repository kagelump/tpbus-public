# MapLibre Native spike: design

Status: **merged: iOS uses MapLibre Native by default. Review and release checks are in the [handoff](#handoff-2026-11-29).** Reviewed 2026-11-28 (see [Review](#review)). The spike began as a decision on whether to move the iOS map from MapLibre GL JS (WebGL in the WebView) to MapLibre Native (Metal, a native view under the WebView); the phone cleared the go line, and the GL JS-free map was then built.

> **Next phase ([docs/product-north-star.md](../../docs/product-north-star.md), [renderer-contract.md](renderer-contract.md), #230):** The architectural direction replacing `AppMap` is now specified in **[renderer-contract.md](renderer-contract.md)** (v0.4 consolidated RFC): Native iOS first then Native Android (Web 2nd-class), hard cutover via `minNativeVersion`, decoupled native 2.5D/flat buses **without** building occlusion, zero WebView map overlays on native, no runtime style CRUD, and removing 3D chase and continuous sheet scrubbing. Historical measurements below predate restored overlay features and are not acceptance proof for the new contract.


> **2026-11-30.** The [pre-freeze work](renderer-contract.md#pre-freeze-decisions-for-review) replaces chase with Smart Follow and removes building masking, GPS stop facing, and continuous sheet-to-map scrubbing. The dated handoff below records the original native map cutover.

## Handoff (2026-11-29)

Where the GL JS-free iOS map stands, and everything found not done, not migrated, or not checked, from an audit of the code on 2026-11-29. The design and measurements are in the sections below ([Steps 1 and 2](#steps-1-and-2-ios-without-gl-js-2026-11-28-in-progress), [Steps 3 to 5](#steps-3-to-5-taps-swim-the-follow-camera-2026-11-29-in-progress)).

### State

- **Code.** Pull request #227 merged the GL JS-free iOS map onto `main`, including Smart Follow's halfway reframe, native get-off reminders and their Live Activity (#226).
- **What runs where.** iOS binaries with the NativeMap plugin (1.1 onwards) choose MapLibre Native at startup (`renderers/map-kind.ts`, formerly `ui/map-kit.ts`); web, Android and older iOS binaries keep GL JS. One web bundle and one OTA bundle serve all of them.
- **Phone.** A plain Release build of `409ae560` (before the #226 merge) is installed on the iPhone 11 Pro. The stoplight fix (below) is checked on the simulator only.
- **Release.** `npm run release -- 1.1.0 --store --allow-branch --dry-run` passes (1.0.3 → 1.1.0, native build 1010000). Not tagged. The release runs from `main` once the pull request is merged. No `minNativeVersion` change is needed: an older binary without the plugin falls back to GL JS, and a store update drops OTA bundles.
- **Measured.** Phone `mapbound` pan 49.5 % of a core against GL JS's 83.8 (−41 %, past the ≥ 35 % go line), at rest about −35 % (with the query caveat noted there). Simulator `general`: pan −48 %, stop view −42 %, route view −83 %; the chase ride about level (below); Smart Follow 9.9.

### Renderer and recovery review (2026-11-29)

- **Bus detail.** MapLibre Native still draws the map. Native dots draw the distant fleet. The shared bus canvas draws close-up fleet labels and GPS trails, stop and route next-bus overlays, and the followed bus. Smart Follow and Low-power follow use the shared ride renderer and their existing profiles. Low-power follow keeps flat buses and its capped canvas resolution and frame rate. The map's own pixel-ratio cap remains a GL JS setting. For comparisons, the `allnativebuses` perf flag uses native dots in every view, and `webbuses` uses the shared bus renderer in every view.
- **Buildings and glyphs.** At rest in a pitched view, MapLibre Native supplies a bounded set of visible building outlines for the bus and chevron masks. The result is cached even when the view contains zero outlines. Camera, viewport, layer, and connectivity changes invalidate that cache. Older bridges without the query run without native occlusion. The native renderer reads the bundled Latin glyph ranges and draws CJK with a local font. Additional glyph ranges and uncached basemap tiles still need a connection.
- **Startup.** The native path skips the GL JS kept-tile prefetch. The app waits for both the native map controller and its style. If either fails or times out, the web view reloads once with GL JS and the current URL. MapLibre Native manages its own tile cache and retries.
- **Touch and accessibility.** The native map captures symbol hits and the camera together. JS uses that camera to filter and rank candidates through the single-tap wait. The web view routes touches on the floating get-off reminder to its dialog. The attribution button follows the sheet or uses the free side in a wide layout. A full-screen web overlay hides the underlying map from the accessibility tree while it is covered.
- **Diagnostics.** Web-specific tooling still uses GL JS internals. The native plugin exposes frame and operation counts, camera projection, and rendered feature queries for tests and perf runs. Web browser flows exercise GL JS.
- **Simulator checks.** On an iPhone 16 Pro with iOS 18.3.1, XCTest exercised native pinch and pan, a drag from the route sheet handle, and route 22's get-off reminder through the floating button, Lock Screen and expanded Dynamic Island. A separate launch with an injected native creation failure recovered through GL JS. On an iPhone 16e, Low-power Follow displayed two countdown badges and the pitched stop view supplied building outlines for occlusion.

### Verification still needed before a store release

- On a physical phone, rerun `general` and `mapbound` with the current renderer and check peak memory, gestures, stoplights and get-off reminders together. The historical figures below used the earlier renderer and are baseline measurements.
- Confirm VoiceOver focus order, WebContent process recovery, and the native map's first launch with an empty tile cache and no connection.
- The older shadow mode remains available for reproducing spike comparisons. `research/native-map-bound` is the bare-map bound experiment.

### How to

- **Build for the phone** (from `app/`): `npm run build && npx cap sync ios`, then build and run from Xcode (`ios/App/App.xcworkspace`), or `xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Release -destination id=<UDID> -allowProvisioningUpdates build` and `xcrun devicectl device install app --device <UDID> <App.app>`.
- **Perf builds run their scenario by themselves on launch.** Drive a plain build for manual checks.
- **Console on the simulator:** a Debug build prints the page's console (`xcrun simctl launch --console-pty <sim> org.hinoka.tpbus`).
- **Browser flows** need a Chromium: `CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run e2e`, or `npx playwright install chromium-headless-shell`.

## The question

Does a native map cut the app's CPU and energy enough, in the views people use, to be worth the cost? That cost is a second map implementation, a native release for every map change, and more native work on Android.

Cheap experiments come first. Each stage can end the spike. The expensive part, a Capacitor plugin with touch routing and a style port, is built only if a cheap bound says the gain can clear the bar.

All measurement uses `npm run perf:ios` ([scripts/perf/README.md](../scripts/perf/README.md)). It plays the same scripted usage in every build and reports CPU per phase for the app, its WebKit processes and the render server (`backboardd`). The phone is the iPhone 11 Pro on iOS 18.7, deliberately the worst case among supported phones.

## What we know so far (2026-11-28)

Figures are the median of 2 passes, as % of one core. Rows: `withRender` (the app + WebKit processes + render server) and its split by process. These baselines were built **with** the `VITE_PERF` hooks, so they carry instrumentation cost; they are rerun without hooks in stage 0.

| Phase (phone) | withRender | webcontent | gpu | app | backboardd | MapLibre renders/s |
| --- | --- | --- | --- | --- | --- | --- |
| Map at rest, 120 buses | 12.8 | 5.1 | 1.5 | 0.9 | 5.2 | 0.9 |
| Pan, zoom, tilt | 88.7 | 41.6 | 21.9 | 4.5 | 20.5 | 39 |
| Stop open | 82.4 | 24.5 | 19.2 | 9.7 | 28.9 | 1.5 |
| Route open | 75.3 | 21.8 | 6.8 | 12.0 | 34.4 | 2.4 |
| Following a bus | 83.5 | 34.1 | 16.8 | 6.1 | 26.3 | 26 |

- **The simulator tracks the phone across phases** (Pearson 0.99) at about 0.55× the phone's CPU. It understates the render server (0.32×), because a simulator composites through the Mac's WindowServer. Use it to iterate on web-side changes. Comparisons between the web and native maps are **phone-only**, because they change exactly the GPU and compositing path the simulator gets wrong.
- **Pan/zoom and ride are map-bound**, but MapLibre's own JavaScript is a small part of their cost. A simulator profile (`--profile`) puts ~56 ms/s of main-thread JS in MapLibre's render callback during pan. That is about 6 points of the simulator's 54, and the rest is the WebKit GPU process (WebGL→ANGLE→Metal and IPC), WebContent outside that callback, and compositing. So a native map would have to win mostly on the GPU path and compositing, not on moving JS to native code.
- **The stop and route views are not map-bound.** MapLibre draws there less than twice a second. Two loops of our own run on every display frame:
  - The bus layer's animation-frame loop runs about 59 times a second (`schedule()`, `src/ui/bus-layer.ts:550`). It *draws* only at its cadence: 12 Hz for the overlay (`OVERLAY_MS`, `:27`) and about 30 Hz while riding (`RIDE_MS`, `:30`), plus redraws when the camera moved.
  - The lane chevron march (`startMarch()`, `src/ui/map-adapter.ts:1471`) runs every frame and redraws every 50 ms (20 Hz).

  Each redraw invalidates a canvas, and WebKit recomposites the page. Whether the idle frame callbacks also cost CPU, by keeping the rendering pipeline awake, is one thing stage 1 separates out.
- **The map renders at the device's full pixel ratio (3x).** No `pixelRatio` is set (`src/ui/map-adapter.ts:248`). The bus canvas is already capped at 1.5x (`bus-layer.ts:666`).
- **Moving buses through map sources was tried and dropped.** `docs/archive/bus-overlay-performance.md` measured 7.5–13% for dots driven through GeoJSON (re-tiling and full map repaints) against 1.5–3.5% on a canvas. The same is expected of `MLNShapeSource` updates on native (unverified), so native buses must not be driven that way.
- **The WebView runs near iOS's memory limit** (`map-adapter.ts:257`, #167). Moving tiles and WebGL out of WebContent may matter as much as CPU.

## Hypotheses

- **H1.** A native map cuts energy and `withRender` CPU in pan/zoom and ride on the phone by ≥ 35% against the best web build, at matched frame rates.
- **H2.** Most of the stop and route views' cost goes once the overlay loops stop redrawing, or stop running, every frame, whatever renders the map.
- **H3.** Overlays driven across the Capacitor bridge, or drawn in the WebView over a native map, either cost enough or lag enough to erase H1. They need to be native and anchored to the map within the same frame.

## Stages

Each stage records its numbers here and says whether to go on.

### Stage 0: a trustworthy baseline (simulator done; phone pending)

- Rerun **W0** (the current app, without hooks) on the phone and the simulator.
- **A/A noise.** Run W0 twice on the phone, on separate launches. A difference between builds counts only when it is well above the A/A spread for that phase. Raise passes from 2 to 3 if the spread is wide.
- **Fixed conditions:**
  - Auto-Lock off, brightness fixed, Low Power Mode off, on battery or always charging (pick one and keep it).
  - Thermal state recorded: the trace has `device-thermal-state-intervals`, and the harness should fail a run that leaves *nominal*.
  - Same Wi-Fi. Tiles are warmed by the warm-up pass.
- **Energy.** Add an Instruments Power Profiler run per build. CPU time is not energy: core type (E or P), clock and GPU time all differ between builds doing the same work.

### Stage 1: fix the overlays (W1), and ship it

- Make the bus layer's loop sleep between draws: schedule by timer at its cadence, with no animation-frame loop while nothing moves fast.
- Run the chevron march at its draw rate on a timer, or turn it off for the measurement.
- Measure W0 against W1 on the phone and simulator. This tests H2, and it is the check that the simulator predicts a web-side change.
- W1 is likely worth shipping whatever the spike decides. **W1 is the bar for everything after it.**

**Result, simulator (2026-11-28):** iPhone 16e on iOS 18.3, `withRender` in % of one core, median of 2 passes, both builds without hooks.

W1 as built:
- The bus layer sleeps on a timer until its next draw is due whenever the map is still and no ride is on (`schedule()`, `src/ui/bus-layer.ts`). A change to what is drawn cuts the wait short.
- The chevron march steps on a 50 ms timer, then draws in the next display frame (`startMarch()`, `src/ui/map-adapter.ts`).

| Phase | W0 | W1 | Change | Passes (W0 / W1) | backboardd W0 → W1 |
| --- | --- | --- | --- | --- | --- |
| Map at rest | 3.7 | 3.5 | −6% | 3.4 4.0 / 3.5 3.5 | 0.6 → 0.6 |
| Pan, zoom, tilt | 53.9 | 52.3 | −3% | 54.8 53.0 / 53.6 50.9 | 4.2 → 3.0 |
| Stop | 52.0 | 33.7 | **−35%** | 53.9 50.2 / 33.8 33.6 | 15.3 → 7.8 |
| Route | 36.0 | 16.1 | **−55%** | 35.9 36.0 / 15.6 16.6 | 15.5 → 4.6 |
| Ride | 44.7 | 43.6 | −2% | 42.8 46.6 / 42.3 45.0 | 4.0 → 4.7 |
| Route, longer stay | 34.8 | 15.1 | **−57%** | 35.3 34.4 / 15.1 15.2 | 15.1 → 4.7 |
| Ride, longer stay | 40.3 | 43.5 | +8% | 41.0 39.6 / 43.6 43.3 | 6.9 → 4.9 |

- **H2 holds on the simulator.** The stop and route views lose a third to over half of their cost, with no map change, and far outside the pass spread. The stop view keeps about 13% in the WebKit GPU process: the chevron canvas still redraws at 20 Hz.
- **Pan and ride are unchanged, as expected.** Ride keeps its per-frame loop. The +8% on the longer ride is outside both builds' pass spread but not seen on the shorter ride; it needs the A/A run on the phone before it is read as real.
- **Behaviour checked** in simulator screenshots during the run: chevrons march (they change between frames a second apart), the route view draws the next bus, and the follow button worked in all 6 rides.
- **Still to do:** the same pair on the phone, which is also the check that the simulator predicts a web-side change.

### Stage 2: bound the native gain before building it (about a day)

- **W-nomap.** The current app with the map hidden: an empty style, or the map canvas hidden, with everything else running. This is the floor for what a native map cannot remove (WebView, UI, buses, predictor).
- **N-alone.** A bare MapLibre Native sample app, no WebView, with the Liberty style, the same camera script and the same fixture area. It also answers the step-0 questions below.
- **Tooling.** `npm run perf:ios -- --scenarios mapbound --map none` (W-nomap) and `npm run perf:ios -- --native-bound` (N-alone, `research/native-map-bound/`), both on the `mapbound` scenario (`general`'s map-idle and map-pan); see `scripts/perf/README.md`.
- **Bound.** If W-nomap + N-alone is not ≥ 35% under W1 in pan, **stop**. The real thing would be worse: it adds a non-opaque, full-screen WebView blended over the Metal layer every frame, plus overlays.

**Result, simulator (2026-11-28, rerun after review):** iPhone 16e on iOS 18.3, `mapbound` scenario, `withRender` in % of one core, median of 2 passes. The three runs were made back to back.

| Build | Map at rest | Pan, zoom, tilt (passes) | Renders in pan | Split in pan |
| --- | --- | --- | --- | --- |
| W1 (GL JS) | 3.8 | 53.5 (55.4, 51.7) | 1046 | webcontent 23.0, gpu 25.0, backboardd 3.2 |
| W-nomap (map draws nothing; `gl=0` in every phase) | 2.8 | 31.9 (35.1, 28.8) | 1121 | webcontent 11.8, gpu 9.7, backboardd 6.8 |
| N-alone (MapLibre Native 6.31.0; started at idle, 0 load errors) | 0.9 | 23.1 (22.9, 23.4) | 1154 | app 17.2, backboardd 6.0 |

**What this shows:**

- **The bound fails for a native map under the web overlays (N1).** W-nomap + N-alone = 55.0, about 3% *above* W1, against a bar of ≥ 35% below (≤ 34.8). Some work is counted twice: W-nomap still runs MapLibre's JS frame loop and sends the app's GeoJSON to its worker, both of which a native map would take over. But W-nomap alone (31.9) almost reaches the bar, so N-alone would need to be under 3 to clear it.
- **On the simulator, the native map is not cheaper than GL JS's share.** GL JS adds 21.6 over W-nomap; N-alone costs 23.1 for the whole map, tile parsing and placement included.
  - The biases all run *against* native, so it may do somewhat more map work than GL JS:
    - field of view 36.87° vs 25°, so more ground in the pitched moves;
    - label fade at the native default vs 120 ms;
    - 1154 frames vs 1046;
    - no top and bottom padding.
  - Matched: pixel ratio 3, 390×844, the same tiles (maxzoom 14), and the same 133 layers including 3D buildings.
- **The bound does not cover native overlays (N2).** W-nomap's pan cost is our own overlays and WebKit, not the map:
  - The bus canvas redraws on every map frame (`bus-layer.ts`, `onMapPaint`).
  - The page recomposites each frame. Backboardd is higher with the canvas hidden (6.8 vs 3.2), so W-nomap is not a strict subset of W1 and errs a few points high.

  W-nomap's at-rest floor plus N-alone is about 26, roughly 50% under W1. But that would need every overlay ported to native, and those same ~29 points are a web-side target too: redraw the bus canvas less during camera moves (W2).

**What the map-off pan cost is made of (simulator, 2026-11-28).** The same map-off build was run twice more: once with predicted buses off (`VITE_PERF_FLAGS=nobuses`) and once profiled (`--profile`).

| Map-off build, pan | withRender | webcontent | gpu | backboardd | app |
| --- | --- | --- | --- | --- | --- |
| With buses (as above) | 31.9 | 11.8 | 9.7 | 6.8 | 3.5 |
| Buses off | 13.6 | 8.2 | 0.4 | 2.6 | 2.3 |
| **What the buses cost** | **18.3** | 3.6 | 9.3 | 4.2 | 1.2 |

- **Buses are most of the floor: about 18 points in pan**, and 2.4 at rest.
  - Half of it is the WebKit GPU process: the 1.5× bus canvas is redrawn and uploaded on every map frame.
  - About 4 more is the render server compositing it.
  - Their JavaScript is the smaller part (about 4).
- **The other 13.6 is mostly MapLibre GL JS's frame loop running without drawing**: the camera, transform and `render` events. The profile puts 70–82 ms/s of main-thread JS in MapLibre's frame callback during pan, even with painting off. That work belongs to the map, so a native map removes it. GL JS's whole map cost is therefore about 21.6 + most of 13.6, roughly 30, against 23.1 for N-alone: a native map *may* save several points by itself, not none.
- **Rough budget for pan on the simulator:**
  - W1 53.5 ≈ GL JS map ~30 + buses ~18 + WebView and the rest ~5.
  - N2 ≈ native map 23 + native buses (unmeasured; Core Animation layers moved per frame, a guess of 2–6) + the WebView over the map (~2–5).
  - That puts N2 at about 27–34, **roughly 35–50% under W1**, and most of that gain comes from the buses, not the map.
- **The same ~18 points are the web side's biggest lever.** Stop redrawing and re-uploading the whole bus canvas on every map frame during a camera move (stage 3). How much of the 18 a web fix keeps is what decides whether native overlays are worth porting.

**Reading for the decision:** on the simulator, nothing says a native *map* is cheaper. Any gain from going native would come from moving the overlays, and that has a web-side alternative.

**Decision rule:** web-versus-native comparisons are phone-only, because the simulator draws through the Mac's GPU and understates compositing, so this is a strong sign, not the decision.

**To settle it on the phone:** run the same three. N-alone on the device builds under a new bundle id (`org.hinoka.tpbus.nativemapbound`), and `-allowProvisioningUpdates` will register it in the developer account.

**Review and fixes (2026-11-28).** The implementation was reviewed by Claude Fable and by GPT-6.2 Astra (`codex review`). Fixed before the rerun above:

- The native app never reached idle and always started on its 10 s timeout. Two glyph ranges (55296–55551, 56576–56831) were missing from the five bundled ones. It now takes glyphs from OpenFreeMap as the web app does for every range it does not bundle, and `run-start` records `ready=idle|timeout` and `loadErrors`.
- The web builds could draw a style kept from an earlier launch while N-alone draws the bundled one. Perf scenario builds now always use the bundled style.
- A map-off run is rejected unless every phase reports `gl=0`.
- WebKit processes are no longer counted for the native app, which has no WebView. On a phone, another app's WebKit processes share `launchd`.

**Open:**

- The native camera has no padding where the web map has top and bottom padding (minor; it moves the target on screen).
- `--fps` on a device is untested, and 40 fps may round to 30 on a 60 Hz screen.

### Stage 3: tune GL JS (W2)

Run in parallel with stage 2, on the phone:

- `pixelRatio: 2`, and a lower ratio while moving.
- Bisect the style to find whether pan is bound by draw calls or by fill: drop fill-extrusion, then symbol layers.
- Check which GL JS 6 options exist before listing them (frame-rate caps, `renderWorldCopies`). `fadeDuration` is already 120 ms and antialias is off.

If W2 closes most of the gap the bound in stage 2 showed, the bar moves to W2.

### Stage 4: the plugin and N1 (only if stage 2 clears)

- **Step 0 checks, before building:**
  - Bridge cost per message on the phone: `notifyListeners`/`evaluateJavaScript` native→JS and `postMessage` JS→native, at 5, 30 and 60 Hz.
  - MapLibre Native iOS support for what the style and our layers use: `global-state` expressions (the stop-view styling uses them: `stop-layer.ts`, `signal-layer.ts`, `base-style.ts:162`); the animated fill-extrusion paint; CJK labels (`MLNIdeographicFontFamilyName`).
  - Dependency route: a CocoaPods pod or SPM.
- **Build:**
  - An `MLNMapView` behind a non-opaque WebView.
  - A container `hitTest` that sends a touch to the map unless it lands on an HTML rect JS reported as solid. Touch ownership is decided at touch-down, so a sheet drag that started on the sheet stays with it.
  - The style, with bundled sprites and glyphs. Today glyphs come through the custom `tpbus-glyphs://` protocol (`map-adapter.ts:238`), and the IndexedDB tile store is lost. App layers are baked into the style JSON where possible, with only sources updated at run time.
  - Camera calls, stop markers and the route line.
- **One anchored HTML label** (from `labels.ts`) positioned from native camera events, to measure how far HTML drawn over the map swims during gestures.
- **`PerfApi` made implementation-neutral.** Today it exposes the MapLibre `Map` (`src/ui/perf-runner.ts:22`), and the runner calls `easeTo`/`jumpTo` and counts `render` events. Replace that with camera calls (matched easing and duration) and a presented-frame count that both builds implement.
- **Matched work.** GL JS manages about 39 renders/s in pan, and native would present 60. Cap native at the web build's rate (`preferredFramesPerSecond`) for the comparison, and also report CPU per presented frame.

### Stage 5: buses on native (N2)

- **N2.** The buses as a native overlay, a `CALayer` or `UIView` positioned per frame from the map's camera (`convert(_:toPointTo:)`) in a `CADisplayLink` at the web build's cadences. JS sends each bus's path and timing from the predictor a few times a minute, not positions per frame.
- **Stress run only:** buses as a GeoJSON source updated at 5 and 30 Hz, to put a number on the design the archive already rejected.
- **Ride.** It is in the criteria, so the spike needs a native follow camera that moves with the bus in the same frame. Without one, ride is dropped from the criteria and the decision says so.

### Stages 4 and 5 so far (2026-11-28)

Built on the spike branch, not on main: the NativeMap plugin and N1 (`perf:ios --map native`), and the native bus overlay inside the app, fed by the app's own predictor (`--map native --native-buses on`, N2). `withRender`, % of one core, median of the measured passes, `mapbound` (map at rest, then pan/zoom/tilt). Release builds without perf hooks.

**Phone (iPhone 11 Pro, iOS 18.7).** The phone's frame counts match in pan (about 1,170 frames a phase in every build), so these compare like for like.

| Build | Runs | At rest | Pan, zoom, tilt | Pan passes | Pan: app / webcontent / gpu / backboardd |
| --- | --- | --- | --- | --- | --- |
| GL JS (W1) | 3 | 8.8–10.5 | **84.2** (83.2–85.1) | 79.5–89.0 | 3.7 / 40.6 / 21.9 / 17.7 |
| N1: native map, web bus canvas | 1 | 9.6 | 70.4 (−16%) | 66.5–74.4 | 27.2 / 19.9 / 8.3 / 14.8 |
| N1 at 30 fps (half the frames) | 1 | 8.8 | 56.6 | 55.5–57.6 | 20.2 / 19.0 / 6.1 / 11.1 |
| N2: native map, native buses | 2 | 6.7 | **62.7** (62.3–63.0, −26%) | 61.2–64.8 | 30.0 / 18.7 / 0.5 / 13.3 |

**Simulator (iPhone 16e, iOS 18.3), `general`.** About 0.55–0.6× the phone, and it understates the render server.

| Phase | GL JS | N1 | N2 | N2 vs GL JS |
| --- | --- | --- | --- | --- |
| At rest | 3.6 | 3.7 | 2.3 | −36% |
| Pan, zoom, tilt | 53.6 | 43.9 | 38.2 | −29% |
| Stop open | 33.4 | 29.6 | 19.1 | −43% |
| Route open | 18.6 | 13.6 | 5.0 | −73% |
| Following a bus | 43.3 | 45.8 | 38.3 | −12% (native drew 2× the frames) |

- **The bus canvas is gone, and with it the WebKit GPU process** (8.3 → 0.5 on the phone in pan). On the phone the native buses saved less than the canvas cost: N1 → N2 is about 8 points. The app process rose about 3 points: Core Animation commits for about 2,000 overlay layouts a phase. The overlay's own main-thread time was 0.3%.
- **What is left in pan: the WebContent process (about 19 on the phone).** That is the GL JS shadow map, which still runs its frame loop for every native camera frame (about 1,190 shadow renders a phase), plus the web overlays that place themselves on its `render` events (chevrons, signal heads, HTML labels). It is now the largest single cost a native build keeps, and the next lever: drive the overlays from the native camera without the shadow's frame loop.
- **The feed is cheap.** About 1 message a second during pan (3–5 every 30 s at rest), 75–140 ms of JS per 30 s phase on the phone, 0 buses skipped.
- **Against the criteria:** N2 is −26% in pan on the phone, between the no-go line (20%) and the go line (35%). Stop and route are better on the simulator, but N2 draws less there: no route labels, report dots, trails, approach path or next-bus chip. Ride is provisional: the web loop still steps the ride camera, and the native follow camera (`BusOverlay.follow`) is not wired. Not yet measured on the phone: `general` (stop, route, ride), energy, and memory.

### Where the shadow's cost went, and its two cuts (simulator, 2026-11-28)

Profile builds (`--profile`, Time Profiler) of N2 in pan, with the shadow timed per phase (`VITE_PERF=1`: `camMs`, `renderMs` and their listeners on `phase-end`). `shadowfull` (a perf flag) puts the shadow back as it was before the cuts, for the A/B. Shares of the WebContent process in a 20 s pan pass:

| | Shadow as built (every frame, symbol fades) | After the cuts (camera at 10 Hz while nothing needs every frame, no fades) |
| --- | --- | --- |
| WebContent, % of a core | 8.4 | 4.7 (−44%) |
| GL JS `_render` (sources, placement; draws nothing) | 30% (593 frames) | 0.9 points (120 frames) |
| Camera events applied in JS (`jumpTo`, move events) | 4% (835 events) | 0.17 points (90 events) |
| Other app JS (bus feed, worker messages) | 4% | ~0.35 points |
| The rest: `evaluateJavaScript` entry and compilation, JSC runtime, GC, WebKit | 61% | ~3.3 points |

Scaled to the phone's ~19 points of WebContent in pan (an estimate, the simulator's split applied to the phone's total): about 6 for GL JS's frames, under 1 each for the camera events and the app's JS, and about 11 for JavaScriptCore around them, mostly the 835 `evaluateJavaScript` calls (each compiles a script) and the garbage of GL JS's frames. So removing GL JS alone is not enough: the native → JS camera traffic must stay low too.

### Steps 1 and 2: iOS without GL JS (2026-11-28, in progress)

The target is a 1.1 store release in which the iOS app does not load MapLibre GL JS at all. Android, the web app and older iOS binaries keep it.

- **Step 1: one interface, chosen at startup.** The app talks to `AppMap` (`src/ui/map-api.ts`): the 57 members of GL JS's `Map` the app uses, as GL JS's own types (a `Pick`), so GL JS fits with no wrapper. `ui/map-kit.ts` (since Phase 0, `renderers/map-kind.ts`) chooses at startup, not at build time, so one web bundle and one OTA bundle serve every platform: iOS with the NativeMap plugin gets MapLibre Native; everything else gets GL JS. Every run-time import of `maplibre-gl` is in `ui/map-gl.ts`, a separate chunk (1.07 MB) loaded only on the GL path, and started alongside the style so it adds no round trip. The entry chunk has no GL JS. Markers come from the chosen map (`MarkerCtor`: GL JS's, or `NativeMarker`).
- **Step 2: the native map without a shadow** (`ui/native-map/native-map.ts`, `NativeAppMap`).
  - **Camera.** A JS model of the native camera (`core/camera-model.ts`): GL JS's Mercator camera on the ground plane, at MapLibre Native's 36.87° field of view, with padding. `project`/`unproject` stay synchronous for the web overlays. It matches GL JS's own camera maths to 1e-4 px in tests (flat, the stop view with the sheet as padding, the ride at 70° pitch, side padding).
  - **Movement.** Native gestures and animations come back as camera events. They move the model and fire GL JS's movement events, bracketed as one movement (`MovementEvents`), plus a `render` per event for overlays that draw on it. While nothing in the page needs every frame, the native map sends them at 10 Hz (`camhz`, as for the shadow).
  - **Style.** The native map starts from one style JSON with the app's layers, sources, data and global state in it (`start()`, at the end of the adapter's init), as the shadow build did: MapLibre Native parses it like any style. Later changes go over as operations, global state folded into each value that reads it. Global state starts from the style's defaults.
  - **Queries.** A tap's features come from the native map (one query per layer, each feature tagged with its layer and source; feature state attached from what the app set, through `promoteId`). They answer `queryRenderedFeatures` through the app's double-tap wait (2 s). Queries outside a tap (stop label placement, signal heads as obstacles) answer from features fetched each time the native map goes idle; when they change, `sourcedata` fires so stop labels place again, as with GL JS's tiles.
  - **Buses.** Native buses are the default on this map (perf flag `webbuses` keeps the canvas).
- **Stubbed or deferred (nothing here keeps GL JS loaded):**
  - Building occluders: no building tiles in JS, so chevrons and the followed 3D bus are not hidden behind buildings.
  - WebGL context loss and the style rebuild (`map-rebuild`): not applicable; `styleWritable` is always true.
  - The base tile retry, the launch tile grid and `_frameRequest` (`renderNow`): GL JS internals; the native map keeps its own tile cache.
  - The `_render` probes (`load-hud`, `installRenderProbe`): GL JS only.
  - (Fixed 2026-11-29) `setMissingStyleImageResolver`: the native map reports an image it lacks (`imagemissing`) and the app's resolver draws it, as with GL JS. Until then every image drawn on first use was blank: the ride's lit signal heads and countdown badges, while the prerendered pins still showed.
  - Cursor changes, `setPixelRatio` and the app's field of view: no effect.
  - `querySourceFeatures` reads the GeoJSON kept in JS and ignores filters.
  - A synchronous `queryRenderedFeatures` with no layers, outside a tap, returns nothing (none in the app today).
- **Measured on the simulator (iPhone 16e, iOS 18.3), `withRender`, medians of 2 passes.** `mapbound` both ways on the same binary (`--map gl` forces GL JS); `general`'s GL JS column is the run from earlier the same day (`s4-general-gl`).

  | Phase | GL JS | MapLibre Native, no GL JS | Change |
  | --- | --- | --- | --- |
  | Pan, zoom, tilt (`mapbound`) | 53.2 (1,057 frames) | 28.9 (1,202 frames) | −46% |
  | At rest (`mapbound`) | 3.3 | 2.1 | −36% |
  | Pan (`general`) | 53.6 | 28.1 | −48% |
  | Stop open | 33.4 | 19.3 | −42% |
  | Route open | 18.6 | 3.1 | −83% |
  | Following a bus | 43.3 (619 frames) | 33.7 (1,174 frames) | −22% |

  In pan the WebContent process falls from 23.2 to 1.9 and the WebKit GPU process from 24.7 to 0.5. The app process (MapLibre Native drawing) rises to 19.5, and the render server to 7.0. For comparison, the shadow build after its cuts was at 32.0 in pan (WebContent 6.9). The simulator understates the render server, where native work lands, so only the phone settles the go criterion (≥ 35% in pan). The stop view keeps about 5 points in the WebKit GPU process (the chevron canvas and the DOM pills). The ride is still stepped from the web loop, and native draws twice GL JS's frames there.
- **Measured on the phone (iPhone 11 Pro, iOS 18.7), 2026-11-29, `mapbound`.** Release builds without perf hooks; frames matched (about 1,165–1,178 a pan phase in every build).

  | Build | Runs | At rest | Pan, zoom, tilt | Pan passes | Pan: app / webcontent / gpu / backboardd |
  | --- | --- | --- | --- | --- | --- |
  | GL JS (W1) | 4 (one today, three the day before) | 8.8–10.5 | **83.8** (82.5–85.1) | 79.5–89.0 | 3.5 / 39.9 / 20.7 / 18.1 (today's) |
  | MapLibre Native, no GL JS | 2 | 5.8–6.9 | **49.5** (49.2, 49.8) | 49.0–49.9 | 30.4 / 3.6 / 1.3 / 14.3 |

  **−41% in pan, −35% or so at rest: past the go line (≥ 35% in pan).** The two GL JS-free runs agree within 0.6, and every GL JS-free pass is 30 points under every GL JS pass. The WebContent process falls from about 40 to 3.6, the WebKit GPU process from 21 to 1.3; MapLibre Native's drawing in the app process is the largest part left (30), then the render server (14).
  **Caveat:** in these runs, `queryRenderedFeatures({ layers })` (no geometry: stop label placement, signal heads as obstacles) was read as a geometry and found nothing, so the GL JS-free build skipped some label placement work. Fixed after the runs; a rerun will say how much it changes the number (expected small in pan, where labels place only when the camera settles). One more run failed its recording (the app started before the trace) and is not counted.
- **Checked on the simulator so far:** the plain build picks MapLibre Native by itself, loads 164 layers and 26 sources with no errors, draws the map, stop icons and labels, and a tap opens the stop view (3D camera, lane chevrons, the direction pill). Presubmit passes; GL JS's path is the code it was, with `AppMap` types.

### Steps 3 to 5: taps, swim, the follow camera (2026-11-29, in progress)

- **Step 3, taps.** The layers a tap queries now cover everything the click and pick code asks for (stop pins and arrows, the route's hit layer, stop dots and labels, signal heads and their countdowns), so the first tap on each finds it. Stop dots and signal heads are also refreshed each time the native map goes idle, for label placement and obstacles outside a tap. A gesture pass on the simulator (plain Release build, live data; the control tool's taps, swipes and two-finger paths): a tap on a stop icon opens its stop view; a double tap on a stop icon zooms and opens nothing; a pan that starts on a stop, and a pinch over one, move the map and open nothing; the direction pill (DOM) gets its own click. A tap on a signal head's body (drawn above its post on the pitched stop view) found nothing at first: the tap's features were kept only when their point fell in the caller's box, where GL JS hit-tests the drawn icon. Now the features drawn right under the finger (a second, 4 px native query) count for any box around the tap, and the head's card opens (checked on the fixture build). Not covered: a sheet drag and a tap while the launch camera moves (the control tool cannot hold a drag on the sheet reliably), and a physical phone. Note for later passes: a perf build runs its scenario by itself on launch, so drive a plain build.
- **Step 5, the follow camera.** During the chase ride on this map (native buses, not Smart Follow), the native map follows the bus itself (`follow`): on each step of the bus overlay it puts the camera on the bus as the overlay draws it, so the bus and the map come from the same step and the bus holds still on screen. The camera goes back to JS as follow moves. The ride's own jumps keep their zoom, pitch, bearing and padding, but native supplies the centre, and only while the overlay has a fix for the bus. A bus the overlay skips (no route match) gets no fixes, so JS's camera applies (the first version froze there). While following, the map is capped at 30 fps (GL JS's ride rate) and the overlay steps at most 30 times a second. A gesture pauses following until the ride asks again (the ride's look-around ends it).
- **Parity.** Each perf phase now ends with a comparison of the JS camera model with the native projection at five screen points (`parityPx`). It was 0 px in every phase of every run (map, pan, stop with the sheet as padding, route, the 70° ride).
- **Step 4, swim.** For camera moves while the page draws something from the camera every frame, the probe times the native map sending the camera to the next page frame that can draw with it (`swim*`). In the ride (DOM markers ask for every frame) that was 16.4 ms at the median and 21 to 33 ms at p95: one display frame, two at worst. The native map's own frame also reaches the screen about a frame after it sends, so web overlays trail the map by about a frame at worst. In pan nothing in the page draws every frame (the camera goes over at 10 Hz). The stop view's chevrons are drawn with a still camera. **No overlay fails the ≤ 1 frame line, so none was ported.**
- **Simulator, `general` (iPhone 16e), medians of 2 passes, ride phase:**

  | Build | Ride `withRender` | app / webcontent | Frames |
  | --- | ---: | --- | ---: |
  | No GL JS, the ride's camera from JS (`s2-general-native`) | 33.7 | 23.3 / 4.7 | 1,174 |
  | No GL JS, native follow (`follow-nogl-2`) | 34.9 | 23.5 / 6.5 | 753 |
  | Smart Follow, no GL JS (`sf-nogl`) | 9.9 | 5.3 / 1.8 | 245 |

  The follow camera costs about the same as before: fewer frames, but about 29 camera events a second now cross to the page for the markers, and the page still steps the ride. Its gain is the bus holding still, not CPU. Capping the overlay's steps at the map's 30 fps while following changed nothing measurable (34.6, `follow-nogl-3`). The other phases match earlier runs (pan 28 to 30, stop 19.4, route 3 to 4).

### Smart Follow on the native map

Smart Follow and Low-power follow ([smart-follow-design.md](smart-follow-design.md)) run in native-map builds, with or without `VITE_NATIVE_BUSES=1`. Plain builds are unchanged. How each piece maps:

| Piece | `VITE_NATIVE_MAP=1` | `+ VITE_NATIVE_BUSES=1` |
| --- | --- | --- |
| Scene cuts (650 ms eased flight) and low-power's top-down camera | The ride steps its camera with `jumpTo` on the shadow, which sends each step, padding included, as a `jump`. Each step is its own bracketed movement, as in the web build. | Same. The web layer's ride-only loop (`BusLayer.rideOnly`) steps at the profile's rate during a cut, a gesture or a camera animation. In a still scene it steps every 250 ms (banner, road ahead, the next cut). |
| Scene fit | The planner fits for the map's own field of view (`SmartViewport.fov`). The shadow reports MapLibre Native's 36.87°, so scenes are fitted for the lens the native map draws with. | Same. |
| The 12 Hz and 8 Hz overlay caps | They pace the web bus canvas, as in the web build. | No canvas and no canvas loop. The caps go to the native overlay's step rate (`bhz`, `BusOverlay.maxHz`). |
| Buses | The web canvas, at 1× (the shadow's pixel ratio), with 3D and flat bus models. | Native dots (`role: next` for the followed bus). **Fallback:** no 3D or flat bus models, no route labels. |
| Countdown badges | On the bus canvas, as in the web build. | **Fallback:** a canvas with the badges alone (`BusLayer.drawNativeBadges`), at the device's pixel ratio. It is redrawn on a tick and from the shadow's paint on a camera move, so it trails the native map by about a frame while the camera moves. The `sig-cd` map layer was tried first and cost more (below). |
| Low-power frame rate | `['fps', 15]` caps the native map at the low-power step rate during the ride. That includes gestures. `['fps', null]` restores the launch rate (`-fps N` or the default). | Same. |
| Low-power flat buildings | The ride map profile's zoom-range change goes over as a `zoomrange` operation. Visibility and `fill-antialias` changes go over as `layout` and `paint` operations. | Same. |
| Pixel-ratio cap, tile LOD | Not mapped. MLNMapView has no public pixel-ratio setting. The shadow ignores `setPixelRatio`, so it stays at 1×. Tile LOD has no effect at low-power's pitch 0. | Same. |
| Building occlusion of other buses | None: the shadow loads no base tiles. | Not applicable. |
| Gesture judgement, scene-change checks | `map.project` on the shadow, which matches the native camera. | Same. |

**Simulator results (2026-11-28).** All runs used the `general` scenario with `--map native --native-buses on` unless the run names say otherwise, on a second iPhone 16e simulator (iOS 18.3) with no other run active. The figures are `withRender` in % of one core and native presented frames (GL JS renders for `sf-gl`), as medians of 2 measured passes over a 30 s ride. Screenshots were taken during the warm-up ride, which is not measured.

| Run | Ride `withRender` | Ride frames | Notes |
| --- | ---: | ---: | --- |
| `sf-gl`: Smart Follow on GL JS (plain map) | 13.5 | 155 | |
| `sf-native`: Smart Follow, countdowns as `sig-cd` | 18.4 | 496 | |
| `sf-native-ops`: the same build, with op counts | 17.6 | 498 | The warm-up ride sent 53 `sig-cd` updates, 91 badge images and 76 removals |
| `sf-native-badges`: Smart Follow, countdowns on the badge canvas | 13.0 | 277 | 1 `sig-cd` update and 3 to 6 images per ride |
| `sfo-native`: Smart Follow, native map only (`--native-buses off`) | 12.4 | 237 | Buses (3D models) and badges on the web canvas at 1×, visibly softer |
| `lp-native`: Low-power follow, countdowns as `sig-cd` (before the badge canvas) | 10.3 | 70 | The overlay stepped about 9.7 times a second under the 8 Hz cap. Its last back-idle phase was cut short (the app was sent SIGTERM from outside), so back-idle has 1 pass |

- The other phases match between the native runs (pan 38 to 39, stop 19 to 21, idle 2 to 3).
- The remaining native ride frames come from the cuts' `jump` steps (about 50 per ride) and from signal and label updates.
- The "position on the route unknown" stretch in the screenshots is in the fixture: the GL run shows it too.
- In `sfo-native`'s warm-up ride the banner went from "position unknown" to "Off its usual route" (a fixed local view), where the other runs went back to the route. The ride logic there is the web build's, so this is likely the fixture's timing, but it was not checked.
- Not measured: a phone, gestures during a ride (the simulator gets no touches), and Low-power follow with the badge canvas.

## Decision criteria

Set before measuring. Phone only, against the best web build (W1, or W2 if better), at matched frame rates, and only beyond the A/A noise:

- **Go:**
  - Energy and `withRender` ≥ 35% lower in pan/zoom and ride.
  - No worse at rest, in stop and in route.
  - Peak WebContent memory lower.
  - The anchored label swims at most one frame during gestures.
  - No dropped or misrouted touches in a scripted gesture pass.
- **No-go:** the stage 2 bound fails, or N2 saves < 20%, or overlay sync is visibly wrong.
- **In between:** weigh the result against the costs below. Weight phases by time in use: for a next-bus app, stop and route views are likely most of it, and stage 1 addresses those without a native map.

## Costs a go would take on

- **Two map implementations.** The web app at `/app/` and Android stay on GL JS (or Android needs MapLibre Native Android behind the same plugin surface), so no GL JS code is deleted.
- **Store releases.** Every map change becomes a native change, released through the store, not OTA (AGENTS.md: native fingerprint).
- **Overlay ports.** The bus layer, chevrons, signal heads and occluders all use synchronous `map.project` within a frame and need native ports.
- **Async queries.** Nine synchronous `queryRenderedFeatures` sites (taps: `stop-layer.ts:292,308,445`, `signal-layer.ts:664,762`, and others) become asynchronous.
- **Lost pieces.** The IndexedDB tile store and the custom tile and glyph protocols go.
- **Testing and size.**
  - The e2e flows cannot drive a native map.
  - The app download grows by MapLibre Native's binary.
- **Honesty copy.** Labels for inferred data (BRT islands, predicted signals, approximate route lines) must carry over unchanged.

## Out of scope

- 3D buses and building occlusion.
- Signal heads, lane chevrons, islands and crossings on native.
- Android, accessibility, offline style caching and launch time.

The spike builds (`VITE_NATIVE_MAP=1`) are never shipped or released over the air.

## Review

The first draft was reviewed by a separate model pass (Claude Fable) against the code. The review's main changes, adopted above:

- Cheap stages (overlay fix, a bound from W-nomap + N-alone, GL JS tuning) now come before the plugin.
- N2 is a native overlay, not GeoJSON updates, because of the archived measurement.
- The criteria now cover energy, matched frame rates, A/A noise, memory and a named anchored-HTML test.
- Web-versus-native comparisons are phone-only.
- Corrected: the bus layer's loop runs at about 59/s but draws at 12 Hz (30 Hz in ride).

Still unverified, and to be checked in stage 4 step 0:

- `global-state` support in MapLibre Native iOS.
- Whether `MLNShapeSource` updates re-tile and repaint the map.
- How `@capacitor/google-maps` routes touches.
- Bridge latency.
