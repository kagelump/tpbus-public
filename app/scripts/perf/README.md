# Transition performance harness

Run from `app/`. The harness builds no application code and changes no app source. It loads a production bundle built with the fixture data (`VITE_FIXTURES=1`) and `?fixture&tiles` (fixture data, the live base map), opens a stop through search, and verifies that closing restores the free camera, including pitch and bearing.

```sh
npm install
npx playwright-core install chromium  # alternatively --browser /path/to/chrome or CHROME_PATH
VITE_FIXTURES=1 npm run build
npm run perf -- --cpu 2 --scenario open --instrument --local-style --output perf-results/baseline
npm run perf -- --cpu 2 --scenario open --instrument --local-style --experiment overlays-after --output perf-results/deferred
npm run perf:report -- perf-results/baseline/results.json perf-results/deferred/results.json
npm run test:perf
```

With `--scenario all` (the default), each repetition opens the stop, expands and collapses the drawer through keyboard controls, then closes it. `--scenario open` closes between repetitions without measuring closing. Warmups run the same flow as measured repetitions. The selected fixture stop is recorded with each opening sample.

Use `npm run perf -- --help` for the full option list. With no `--url`, the harness starts and cleans up Vite preview on port 4173; build first. An existing HTTP(S) server can be selected with `--url`. Relative output directories resolve from `app/`, independent of the caller's working directory. Use a distinct directory for each condition; repeating a directory replaces matching files.

## Profiles and traces

Capture profiles separately from timing comparisons, since tracing and CPU profiling add overhead:

```sh
npm run perf -- --cpu 2 --scenario open --instrument --local-style \
  --iterations 2 --warmup 5 --profile both --output perf-results/traced
```

`--profile cpu|trace|both` saves Chrome `.cpuprofile` and/or `.trace.json` files per measured scenario. Load them in Chrome DevTools. Trace user-timing marks `tpbus:<scenario>:input`, `:settled` and `:complete` delimit the observation; the trace may contain work outside those marks. CPU sample and trace timings are not interchangeable, and inclusive stack timings overlap.

`--local-style` serves the bundled style JSON, but map tiles and glyphs can still use the network. Page exceptions fail the run. Failed requests are recorded separately; an aborted request does not necessarily mean the map failed. There are no timing pass/fail budgets. Timeouts, missing settlement, unavailable requested renderers and free-camera restoration errors fail the run.

## Renderer selection

- `--gpu default`: Chromium's default configuration; inspect the reported renderer.
- `--gpu vulkan`: request hardware rendering through ANGLE/Vulkan, disable software fallback, and reject missing/software renderer strings. Linux needs an accessible `/dev/dri/renderD*` and a compatible driver.
- `--gpu swiftshader`: explicitly request and verify the software renderer.

The renderer is read from the application's map context. A virtual display does not itself supply a GPU. Keep browser, GPU, CPU slowdown, viewport, DPR, fixture, warmups, instrumentation and map-asset availability comparable. Linux headless results need validation on the target iPhone.

## Metrics and deferred work

Every measurement records input-to-first-animation-callback time, controller settlement time, callback timestamps/intervals, long tasks, and opening arrivals-ready time. These are scheduling and controller measurements, not display presentation times or tile-completion guarantees.

The expected controller state must hold for three callbacks. Recording also continues for `--observe-ms` after the first settled observation (default **350 ms**), allowing deferred decoration work to remain visible. `--observe-ms 0` still requires three stable callbacks. Time spent waiting for arrivals after this observation is outside the frame metrics.

`results.json` has `schemaVersion: 1`, environment and options, Git commit/source hashes, raw samples and aggregate summaries. Its important fields are:

| Field                                           | Meaning                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `samples[].frames`, `frameTimes`                | Callback gaps and relative callback timestamps; interval i ends at `frameTimes[i + 1]`.         |
| `firstFrameMs`, `settledMs`, `cardsReadyMs`     | Time since input; `cardsReadyMs` can be null if not ready during observation.                   |
| `frameP95Ms`, `frameMaxMs`, `overBudgetPercent` | All observed callback intervals, including the post-settle window.                              |
| `phases.motion`, `phases.post`                  | Separate frame metrics, long-task counts and renderer diagnostics.                              |
| `instrumentation.frames`                        | Synchronous per-scene camera/global-state/paint/label/sheet timings and paint-property details. |
| `instrumentation.diagnostics`                   | Timestamped map-render/draw/placement/source-reload/worker-layer/flush timings.                 |
| `instrumentationCapabilities`                   | Available private renderer hooks; an absent hook does not imply zero work.                      |

Motion intervals end on or before settlement; post intervals end afterward, including any gap spanning a deferred update. Long tasks and renderer events are classified by start time. A task can cross a boundary. Aggregate medians/p95s summarize **per-run statistics**, rather than pooling frames from runs of different lengths. Empty phase percentiles are null.

`--instrument` adds scene timings and optional renderer counters to **opening** samples only. The renderer hooks use MapLibre private methods and can vary by version. Timings are inclusive: map rendering contains drawing and placement, so do not add those categories together. Wrappers add overhead and do not attribute all browser/GPU work. Without instrumentation, the frame/phase metrics and traces still work.

`npm run perf:report -- <results.json> ...` prints each condition's motion p95, worst post-settle gap, response/settlement times and reload counts. It rejects unsupported report schemas. Historical scratch reports without a schema version require their original analysis scripts and are not silently mixed with these reports.

## Animation experiments

All experiments require `--scenario open` and imply `--instrument`. Use `--instrument` on the baseline too. These are temporary browser hooks for investigation, not production implementations; see issue #3 for the measured motivation. They do not validate drag reversal or other interruption paths. They hook the GL JS map (`view.gl`) and its scene's layers (`diagnostics.gl()`); the `decor-*` experiments, which reshaped MapAdapter's scene frames, went with it in step 3.7.

| `--experiment`   | Change during opening                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `baseline`       | Current behavior (default).                                                                             |
| `overlays-after` | Coalesce lane, chevron, island and crossing opacity setters; apply their final values at settlement.    |
| `theme-before`   | Set global theme state to the stop endpoint on its first write. Overlay/marker fades continue normally. |
| `symbols-before` | Force place-marker opacities (`pl-*`) to zero on their first writes.                                    |
| `theme-frozen`   | Suppress global theme writes during motion, restoring the last requested value at settlement.           |

`--freeze-global-state` is an alias for `--experiment theme-frozen`. Deferred/restored work occurs before the observation tail, so it is included in measurements. The opening controller and final close/reset continue to run normally.

## Launch benchmark (`npm run perf:launch`)

`scripts/perf-launch.mjs` measures launch on a production build (tpbus#148, #150, #159, tpbus-public#84): each run is a fresh profile's cold launch, then a reload of the same profile (the warm launch: stop data, quick stops and launch tiles from IndexedDB). It runs the live data path on the bundled seed; every other host is refused and the base tiles come from a one-polygon fixture tile, so it measures this thread's scheduling, not the network or tile size. It reads the `[tpbus:t]` timing lines, so build with `VITE_PERF=1`:

```sh
VITE_PERF=1 npm run build
npm run perf:launch -- --runs 7 --cpu 4 --output perf-results/launch
npm run perf:launch -- --budget      # fail when the warm medians are over launch-budget.json's `warm`
```

It prints medians (ms since navigation): `mapShown`, `dataReady` (the stop data in), `dataApplied` (the catalog built and on the map), `firstTileAsked`, `baseSettled` (the launch's base tiles loaded), and the main thread's long tasks: `blockedMs` (total blocking time before the stop data is applied), `longestTaskMs`, and over the first 4 s `blockedFirst4sMs` and `longestFirst4sMs`, which include the stop data's later work and the search pre-warm: what an early tap can wait behind. Raw lines and long tasks per launch are in `launch.json`. Headless Linux renders the map in software (swiftshader), whose frame commits are a large share of the long tasks after the map shows; compare runs of this harness with each other, and confirm on a phone.

The structure of launch has a budget that is not timing: `node scripts/launch-budget.mjs --build` (a presubmit step) builds the app and fails when the launch's entry script or stylesheet grows past `launch-budget.json`'s `bundle`, or when a chunk launch must not load (MapLibre, the GL map code) becomes a static import of the entry.

## Follow-a-bus benchmark (`npm run perf:ride`)

`scripts/perf-ride.mjs` rides one bus through the production bundle and measures each part of the ride: the opening flight, plain following (split into seconds when the bus moves and seconds when it stands at a stop), following at zoom 14, and a look-around drag with its return. Every run is the same ride:

- **Network replay.** Every request off this machine (tiles, style, glyphs, the static feeds, ETAs) is served from `perf-results/ride-cache/`. The first run fills it; later runs need no network, and `--offline` turns a cache miss into a failure. The cached static feeds also stop the app's background refresh from swapping the index mid-run. Delete the folder to re-record.
- **A synthetic bus.** `GetBusData.gz` is generated per poll: the recorded fleet (each bus keeping its age, moved to the pinned clock), minus the ridden route's own buses, plus one bus driven along the predictor's road shape for the route (`ride-feed.mjs`). It speeds up, cruises at 9 m/s, stops 15 s at each stop and reports a GPS fix every 10 s, 3 s late. `--no-others` leaves only that bus.
- **A pinned clock.** `Date` reads `--clock` (default a Wednesday 10:30 in Taipei) and advances in real time, so signal plans, countdowns and dwell factors are the same each run; `performance.now` and animation frames are untouched.
- **The scene is checked.** The run fails unless the ride starts with its bus. It warns when the ride passes no modelled junction. Each run logs how many heads and countdown badges show and how many buses are drawn. The default ride (route 307 along Linsen S. Rd. toward 捷運松江南京站) has signal heads and countdowns in view. `--screenshot` saves the screen to check.

```sh
VITE_PERF=1 VITE_DEBUG=1 npm run build          # `npx vite build --minify false` (same env) for readable names in profiles
npm run perf:ride -- --label before             # 3 runs, CPU x1; add --cpu 4 for a mid-range phone's main thread
npm run perf:ride -- --label after
npm run perf:ride -- --compare perf-results/ride/<before>/results.json perf-results/ride/<after>/results.json
npm run perf:ride -- --runs 1 --phases flight,cruise --profile cpu   # .cpuprofile + heaviest call trees and functions
```

The headline is **main-thread busy ms per second** (`busyMs`, from Chrome's `Performance.getMetrics` task time) per phase. Frame intervals are vsync-capped at 16.7 ms on a fast machine, so they cannot show work that still fits in a frame. That work still costs battery, and it is what runs out first on a slower phone. `renders` is MapLibre renders per second. `frameP95`, `frameMax` and `longTasks` matter under `--cpu 4`. The ride steps at 30 fps on a touch screen (`RIDE_MS` in `src/backends/gl-js/bus-layer.ts`), and the emulated phone reports `pointer: coarse`, recorded per run as `coarse`. The renderer string is recorded too. By default the browser uses this machine's GPU; SwiftShader (`--gpu swiftshader`) inflates GPU cost and hides JavaScript cost.

`--profile cpu` saves the cruise phase's `.cpuprofile` (open it in Chrome DevTools) and prints self time and inclusive call-tree time per function. Profiling adds overhead, so compare timings from unprofiled runs. Medians are taken over runs (`--runs 3`), each in a fresh browser. Before and after a change, use the same cache, clock, CPU rate and build mode.

## On-device CPU (`npm run perf:ios`)

`scripts/perf-ios.mjs` measures CPU on an iPhone or a simulator while the app plays scripted usage by itself. It exists to compare map implementations (MapLibre GL JS in the WebView against a native map), so it counts every process the app's work lands in, not just the app process. The Xcode CPU gauge shows only the app process, and in a WKWebView most of the work runs in WebKit's own processes.

```sh
npm run perf:ios -- --device "Ry’s Fennekin" --scenarios smoke --label smoke   # 30 s check that the pipeline works
npm run perf:ios -- --device "Ry’s Fennekin" --label baseline                  # general + route, ~14 min
npm run perf:ios -- --sim "iPhone 16" --label baseline
npm run perf:ios -- --analyze perf-results/ios/<run>                          # recompute from a saved run
```

What one run does:

- **Builds a perf scenario bundle.** `VITE_PERF_SCENARIO=<names> VITE_PERF_BUILD_ID=<id> vite build` (without the `VITE_PERF` hooks), `cap copy ios`, then `xcodebuild` (Release by default). A perf scenario build (`src/main.ts`, `PERF_SCENARIO`) uses the fixture data, a synthetic bus fleet (`src/core/synthetic-fleet.ts`: 40 route directions × 3 buses driven along their stops, the same every run), a clock pinned to a Wednesday 10:xx in Taipei (`src/perf-clock.ts`, main thread and worker), no device location, and settings and favourites in memory (default settings plus predicted buses on). It leaves the saved data of an app it replaces alone. Map tiles still come from the network, so each scenario starts with an unmeasured warm-up pass. In every other build `PERF_SCENARIO` is empty and the runner is not bundled.
- **Installs and records.** It starts Instruments' Activity Monitor for all processes (`xctrace record --all-processes`), then launches the app with its console attached (`devicectl ... --console`, or `simctl launch --console-pty`). A simulator has no Activity Monitor service of its own. Its apps are Mac processes, so for `--sim` the harness records the Mac. Release builds forward the WebView console only because the harness sets `loggingBehavior: production` in the copied, git-ignored `ios/App/App/capacitor.config.json` for the build.
- **Plays the scenarios.** `src/ui/perf-runner.ts` plays the phases defined as data in `src/core/perf-scenario.ts` and logs `[tpbus:perf] phase-start/phase-end t=<device ms> ...` at each boundary, plus MapLibre renders per phase. It does not run an animation-frame loop, which would keep an idle page busy. `general` covers the map at rest with buses moving, panning and zooming, a stop, a route, following a bus, and back to the map. `route` stays longer on a route and a ride. The ride follows the bus the follow button offers. If the fixture estimates don't match a synthetic bus, it follows the nearest bus approaching the stop and logs `via=nearest-approaching`.
- **Restores the plain build.** After `xcodebuild`, it rebuilds `dist/` without the scenario flag and copies it into the iOS project again, so only the installed app holds the perf bundle. Reinstall the normal app on the phone afterwards.
- **Checks the build.** The run fails if the app's `run-start` marker names a different build id, for example when an OTA bundle shadows the installed one.
- **Slices the trace.** It reads each process's cumulative CPU time from `activity-monitor-process-live`, takes the difference across each phase (minus `--trim-ms`, 1 s at each end, for clock skew between the phone and the Mac), and divides by wall time.

Results are in **% of one core**, as the median over measured passes:

| Column                            | What                                                                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `withRender`                      | appTotal + backboardd. Compare map implementations on this: a native map moves compositing work between the app's processes and the render server |
| `appTotal`                        | app + webcontent + gpu + networking: the app's whole cost                                                                                         |
| `app`                             | the app process (the native shell, the WebView's UI side)                                                                                         |
| `webcontent`, `gpu`, `networking` | `com.apple.WebKit.*`: JavaScript, layout and WebGL commands; GPU command submission and compositing; requests                                     |
| `backboardd`                      | the render server, which composites every app's layers. Reported on its own because a native map moves cost between it and the app                |
| `system`                          | every process (in `results.json` only: it swings with other processes, Instruments' own agents included)                                          |

The app's processes are the ones that first appear after recording starts and share the app's responsible process. On a phone that is `launchd` for all of them, and other Capacitor apps are also named `App`. On a simulator it is the simulator's `launchd_sim`, which leaves out Mac apps' WebKit processes with the same names. Close other apps first, especially web-based ones. `results.json` has every pass, the processes counted, any skipped actions and how the ride was chosen. `console.log` and `activity.trace` stay in the run directory (open the trace in Instruments).

### Bounding a native map (`--map none`, `--native-bound`)

Stage 2 of [`docs/native-map-spike.md`](../../docs/native-map-spike.md) bounds what a native map could save before building one:

```sh
npm run perf:ios -- --sim "iPhone 16e" --scenarios mapbound --map none --label nomap   # W-nomap: the app, map drawing nothing
npm run perf:ios -- --sim "iPhone 16e" --native-bound --label native                   # N-alone: a bare MapLibre Native app
npm run perf:ios -- --sim "iPhone 16e" --native-bound --fps 40 --label native40        # the same, frame rate capped
npm run perf:ios -- --sim "iPhone 16e" --native-bound --native-buses on --label nbuses   # N2: the perf fleet on the native bus overlay
```

- **`--map none`** builds the perf bundle with `VITE_PERF_MAP=none` (only honoured with `VITE_PERF_SCENARIO`; other builds bundle none of it). The map draws nothing and is not composited, while everything else runs: camera, `map.project`, the bus canvas, chevrons, sheet and scenario actions. Every map layer is hidden, so no base tile is loaded or placed; MapLibre's painter is stubbed, so a frame makes no WebGL call; the canvas is `visibility: hidden`. MapLibre's frame loop keeps running, since the overlays draw on its `render` events, so `renders` stays non-zero. Each `phase-end` says `gl=<WebGL calls in the phase>`, which should be 0. What reads rendered map features (stop labels, tap targets) finds nothing in this mode. The reasoning is at the top of `src/ui/perf-nomap.ts`.
- **`--native-bound`** builds `research/native-map-bound` (its README says what it does and does not do) with `xcodebuild`, installs it and plays the same camera script: home and camera actions, a `skip` for the rest. The default scenario is `mapbound`: `general`'s map-idle and map-pan, a warm-up pass and two measured ones. Its process is `NativeMapBound`, so the `webcontent`, `gpu` and `networking` columns are empty. `--fps N` sets `MLNMapView.preferredFramesPerSecond`. `results.json` has `cameraChecks`: the zoom, pitch and bearing each camera move reached against those asked for. `--native-buses on` (stage 5) draws the perf builds' synthetic fleet on the native bus overlay (`native/BusOverlay`). It defaults to off, which is stage 2's N-alone. A run with it on has `busStats` per phase.

`run.json` and `results.json` record `app` (`capacitor` or `native-bound`), `map` (`gl`, `none` or `native`), `fps` and `buses` (the native bound app's `on` or `off`). Compare `withRender`: W-nomap plus N-alone against the normal app on `mapbound` (or `general`'s map phases).

### The app on a native map (`--map native`) and the bridge benchmark

Stage 4 of the spike runs the app itself on MapLibre Native (N1):

```sh
npm run perf:ios -- --sim "iPhone 16e" --scenarios mapbound --map native --label n1     # the map phases
npm run perf:ios -- --sim "iPhone 16e" --map native --label n1-general                  # general + route
npm run perf:ios -- --sim "iPhone 16e" --map native --fps 40 --label n1-40              # native frame rate capped
npm run perf:ios -- --sim "iPhone 16e" --scenarios mapbound --map native --native-buses on --label n2   # buses drawn natively too
npm run perf:ios -- --sim "iPhone 16e" --scenarios bridge --label bridge                 # the Capacitor bridge benchmark
```

- **`--map native`** builds the perf bundle with `VITE_NATIVE_MAP=1`. The iOS app's NativeMap plugin (`ios/App/App/NativeMap/`) draws the map with MapLibre Native under a see-through WebView. The app's MapLibre GL JS map stays as a shadow that draws nothing, and the web overlays (bus canvas, chevrons, signal heads, labels) keep drawing in the WebView from the native camera (`src/ui/native-map/shadow.ts` says how). The process accounting is unchanged: MapLibre Native runs in the app process, and the WebKit processes still count.
- **Frames.** The runner moves the camera and counts frames through `PerfApi` (`src/ui/perf-runner.ts`), which both maps implement. `renders=` on a `phase-end` is the frames the map presented: GL JS renders, or the frames MLNMapView rendered. In native mode each `phase-end` also has `shadow=` (GL JS frames run without drawing), `ops=` and `msgs=` (operations and bridge messages sent to the native map), `resent=` (values resent because global state changed), `parityPx=` (the largest gap between the shadow's projection and the native map's, in points, checked when a native camera movement ends; -1 when none ended) and `nativeErrors=`.
- **`--fps N`** caps the native map's frame rate (`MLNMapView.preferredFramesPerSecond`), to match GL JS's rate, as with `--native-bound`.
- **`--native-buses on`** (stage 5, N2) also draws the buses natively: the build gets `VITE_NATIVE_BUSES=1`, the WebView's bus canvas and its loop stop, and the app's predictor feeds the native bus overlay (`native/BusOverlay`) paths and motion tracks about once a second when something changed (`src/ui/native-map/native-buses.ts`, `src/core/bus-track-feed.ts`). `run-start` says `buses=on`, and each `phase-end` adds the feed's counters (`nbMsgs`, `nbBuses` in the last message, `nbSkipped` without a route match, `nbJsMs`, `nbBytes`) and the overlay's (`nbSteps`, `nbLayouts`, `nbOnScreen`, `nbMs` of main-thread time, `nbErrors`). Route labels, report dots, trails and the stop view's approach path and chip are not drawn natively, so this build draws less than the canvas. While following a bus, the web layer still steps the ride camera from its own loop; the native follow camera is not wired yet. Smart Follow (`VITE_PERF_FLAGS=smartfollow`) and Low-power follow (`VITE_PERF_FLAGS=lowpowerfollow`) work in this build ([the spike doc](../../docs/native-map-spike.md), "Smart Follow on the native map"); each `phase-end` then also has `cdShown=` (the most ride countdown badges in scope during the phase) and `smart=` (1: the phase ended in a Smart Follow ride). Every native-map `phase-end` also lists what the shadow pushed, by operation (`opsBy=jump:50,paint:50,…`) and by data source (`dataBy=sig-live:13,…`).
- **`--scenarios bridge`** measures what a message across the Capacitor bridge costs, in any map mode (it uses only the plugin's bench methods). After an idle phase, one phase per step: JS → native as a plugin call (`call`) or through the direct WKScriptMessageHandler (`post`), native → JS through `notifyListeners` (`notify`) or `evaluateJavaScript` (`eval`); 5, 30 and 60 messages a second; a camera or a 120-point GeoJSON line. The host reports each phase's CPU as usual, and the delivery per step (messages sent and received, one-way latency p50 and p95 on the device clock, bytes) from the `bridge-stats` markers (`results.json` `bridge`). Perf builds log every Capacitor message (`loggingBehavior: production`, for the console), so `call` and `notify` include that log line's cost; `post` and `eval` do not log.

### The renderer bridge in a dev build (`BRIDGE`, `NATIVE WINDOW`, `MAPDRAW`)

Dev and perf builds of the app on the ratified renderer (`RendererMapHost`) trace both halves of the bridge into the page console, so on a device they reach the dev server log through `ui/devlog` like any other `[tpbus:t]` line. No harness is needed.

- **`BRIDGE window`** (page, `src/renderers/bridge-trace.ts`) is logged 2.5 s after the first context update of an interaction (a stop open, a close, a route). It covers messages out by kind and part (`update:viewport×28,requestCamera×3,…`), the UTF-8 bytes sent, the largest message and the JSON serialise time. It also covers the round trip from posting an update to its `sceneApplied`, matched by revision (p50 and max), and the events back.
- **`NATIVE WINDOW`** (native, debug builds) covers the same 2.5 s. It reports frame intervals (p50, p95, max, and how many were over 34 ms), transactions by part with their apply time and the slowest apply, the decode time and bytes, camera commands, content inset changes and events sent back. On iOS it ends with `writes`: each map source replaced in the window as `source=writes(features in the last write)`, without the `tpbus-` prefix (`SourceWrites`; `getDiagnostics()` reports the totals since the last reset as `transitSourceWrites` and `transitSourceFeatures`). Every source write re-tiles that source, so this is what an interaction rebuilt. iOS measures presented map frames and excludes gaps over 500 ms; its line also goes to NSLog. Android samples main-thread Choreographer callbacks every vsync during the window, even when the map is still. It also reports `late` (callback gaps over 1.5 display intervals) and writes the line to Logcat under `TPBusRenderer`. Android system traces expose `TPBus bridge decode` and `TPBus scene apply`.
- **`MAPDRAW`** (native, `ios/App/App/Renderer/MapDrawProbe.swift`, debug builds) is the steady state rather than one interaction: one line every 5 s while buses moved or the map drew. It reports the app's CPU (every thread in the app, MapLibre's included, but not the system compositor that composites the bus overlay), bus motion steps and projections per second with the projection's p95, buses on screen, close-up bodies re-rasterised, map frames per second, each map frame's main-thread time (p50, p95, max, and the total per second) and how often MapLibre went idle. A still map with moving buses should show 0 map fps: the overlay moves the buses without redrawing the map. It also reports the stop view's lane mask (re-tests, worst time, rect queries), the labels-avoid-bus-paths prototype's obstacle rebuilds (count, p95, lines, points; `-TPBusPathObstacles near|all`) and pills placed out of pills sent with an anchor on screen (a pill no spot is left for is not placed). It goes to NSLog and the page console. Debug builds also draw each bus's last-report age beside it.

The `lod` scenario (`VITE_PERF_SCENARIO=lod`) is for screenshots of the stop levels of detail: the bare map at zooms 11 to 18, then back out to 15 and 13.

- **`?bridgelog`** (or `VITE_PERF_FLAGS=bridgelog` for a simulator or device build) adds one line per message: `BRIDGE > update revision=… parts=… bytes=…`, `BRIDGE > requestCamera … detail=<id> <source> axes animate 520ms c… z… b…`, `BRIDGE < sceneApplied revision=… rttMs=…`.
- **`window.__tpbus.bridgeTrace()`** returns the last 400 records.
- **The `sweep` scenario** plays each everyday interaction once, short and spaced, twice (cold, then warm): the map at rest, a pan, a stop open and close, a route, following a bus, and back. Run it in the app against the dev server rather than through `perf:ios`: `VITE_PERF_SCENARIO=sweep VITE_PERF_FLAGS=bridgelog npx vite --port <the app's dev port>`, then launch the app. Each `[tpbus:perf] phase-start` line in the dev server log starts a phase, so the `BRIDGE` and `NATIVE WINDOW` lines that follow belong to it. It uses the fixture data and synthetic fleet of every perf scenario build. For Android, add `VITE_ANDROID_NATIVE_RENDERER=1` and use a debug build. If packaging the web bundle into the APK, also set `VITE_PERF=1` to enable the page trace. On iOS, MapLibre draws on demand, so a long presented-frame gap in a window with few frames may be an idle map; check a suspected stall against a Time Profiler recording of the main thread.
- **Instruments › Points of Interest** shows `bridge decode` and `apply update` intervals and `camera command` events (an `OSSignposter` in the controller and plugin), for a recording made with the device on USB or the Mac's Wi-Fi.

### The bridge at production scale (`npm run perf:bridge`)

`tests/renderer-scale.test.ts` drives `RendererMapHost` → `ScenePresenter` → `NativeRendererClient` over a synthetic city of at least 12,000 boarding sides (`tests/fixtures/scale/production-city.ts`: deterministic from a seed, calibrated against the bundled stop catalog's sides per place, label lengths and side spread, with intersection clusters and about 1,500 route directions). It plays the interactions of the scale fixture in one session for two backends: one that reports `stopCatalog` and `routeShapes` (iOS), and one that reports neither (the inline catalog of GL JS and older natives). It runs in presubmit.

`BridgeMeter` (`src/renderers/bridge-meter.ts`) wraps the transport the client posts through, so it counts the real messages: per interaction, messages, transactions and context transactions; UTF-8 bytes and commits by channel (each top-level part, the context split into `stops`, `routes`, `highlights` and `callouts`, the fleet into `tracks` and `paths`); channels sent equal to what the renderer already held; neutral catalog sides (contract §17: none with `stopCatalog`); selection bytes (stops and callouts) apart from geometry bytes (routes and highlights); the client's serialise time and the action's whole JS time. `RendererMapHost.perfCounters` adds how often a context build walked the city's place list, and how often the place list was indexed (on a place-list change only).

- `it` assertions hold what the contract already promises: no catalog side in any interaction with `stopCatalog` (launch, selection, route, buses, language switch, recovery), one context transaction per stop open, switch or close, a side switch within 5 KiB.
- `it.fails` assertions are the context-channel targets not met yet (no unchanged channel sent, no citywide walk on a selection, one context transaction per route open or close). Each is expected to fail; when one starts passing vitest reports it, and it becomes an `it`.
- `npm run perf:bridge` prints the table (`RENDERER_SCALE_REPORT=1`). Byte counts and commits are deterministic; the times are this machine's Node, not a phone.

Native decode and apply, native source rebuilds, input-to-present and frame gaps are not in it: they need a device or a Simulator (`NATIVE WINDOW`, `MAPDRAW` above).

### Where the time goes (`--profile`)

```sh
npm run perf:ios -- --sim "iPhone 16e" --profile --label prof
```

A profiled run uses the `profile` scenario: a warm-up pass, then 20 s each of the map at rest, panning, a stop, a route and a ride. It differs from a timing run in two ways:

- **The build has the perf hooks.** It is built with `VITE_PERF=1` and unminified, so callbacks keep their names. Each phase logs `phase-js` (main-thread time in all animation-frame, timer and event callbacks; MapLibre render time and count) and `phase-js-fn` (the heaviest callbacks by name).
- **It records Time Profiler instead of Activity Monitor.** That gives 1 ms call-stack samples of every process. Per phase and process, `results.json` (`profilePhases`) has the CPU share, self time by library and by leaf function, and inclusive time by function.

The app's processes come from the Mac's process list, taken when the run starts, which is why this mode supports `--sim` only.

Profiling adds overhead, so compare CPU between timing runs, not profiled ones. Timing runs are built without the perf hooks. They wrap every callback and add a 25 ms stall timer, which would inflate an idle page. On the simulator, JavaScript runs in the JIT: Time Profiler shows JavaScriptCore and unnamed JIT frames, not JS function names. `phase-js` is what names the functions. Some simulator-runtime frames (QuartzCore, WebKit) stay unsymbolicated and show as `library+address`.

Caveats: Activity Monitor samples about once a second, and CPU time does not include GPU execution time. Use Metal System Trace for that, as in `docs/archive/sheet-drag-lag.md`. The simulator runs JavaScript on the Mac's CPU and draws through the Mac's GPU, so compare conditions on the simulator rather than reading its absolute numbers as phone numbers. Check the simulator against the phone before relying on it.

## Files and maintenance

- `../perf.mjs`: CLI, preview/browser lifecycle, scenario execution, profiles and output.
- `options.mjs`: argument parsing and validation.
- `browser.mjs`: page-side observation, instrumentation and experiment lifecycle.
- `metrics.mjs`: phase metrics and per-run aggregation.
- `../perf-report.mjs`: comparison table for versioned reports.
- `../perf-ride.mjs`, `ride-feed.mjs`, `ride-metrics.mjs`: the follow-a-bus benchmark, its synthetic bus feed (re-exported from `src/core/synthetic-fleet.ts`) and its metrics.
- `../perf-ios.mjs`, `xctrace.mjs`, `ios-metrics.mjs`, `time-profile.mjs`: the on-device CPU benchmark, the Instruments export reader, the per-phase CPU and JS accounting, and the Time Profiler breakdown. The scenarios and the in-app runner are `src/core/perf-scenario.ts` and `src/ui/perf-runner.ts`; the map switched off is `src/ui/perf-nomap.ts`.
- `ios-options.mjs`, `native-bound.mjs`: which app a `perf:ios` run builds, and the native bound app's generated style, camera script and bus fleet.
- `src/ui/native-map/`: the app on a native map (`--map native`) and the bridge benchmark's JS side; `ios/App/App/NativeMap/`: the plugin.
- `*.test.mjs`: regression checks for phase accounting, CLI validation and deferred-state lifecycle; run with `npm run test:perf`.

Generated traces, profiles, screenshots, reports and investigation scratch scripts belong in **Git-ignored `app/perf-results/`**. Preserve useful harness behavior here instead of committing copied one-off capture scripts. `.cpuprofile` and `.trace.json` files are also ignored elsewhere under `app/`.
