# Testing and simulation in isolation

> **Status: approved by the owner 2026-12-04; proposed 2026-12-02 and revised the same day with the acceptance fixtures of the modularization, headless-session and provider requirements and owner decision D3 (semantic parity).** Part of the [architecture plan](README.md). It complements [CONTRIBUTING.md §6](../../../CONTRIBUTING.md#6-test-suites), which stays the reference for the suites that exist today.

## Today

| Suite | Strength | Gap |
| --- | --- | --- |
| 161 vitest files (Node, no DOM) | pure `core/`, the predictor with replayed GPS, renderer conformance over a fake renderer, data-failure scenarios | no `main.ts` tests at all; controllers are tested only through their pure parts |
| 31 e2e flows (headless Chromium, dev server) | real gestures, real GL JS | they reach into `window.__tpbus`: `adapter` 123 times, `place` 37, `ctl` 26, `ride` 24 (direct `__tpbus.x` references), so they are tied to `MapAdapter` (deleted by the GL JS retirement) and to `main.ts` globals. Several are timing-sensitive. Coverage removed on 2026-11-25 is still open |
| perf harness | production builds, iOS devices | fixtures cover Xinyi only; the ≥ 12k-side fixture does not exist; `perf-clock.ts` pins `Date` with a fixed offset and cannot change speed |
| native | `RendererCoreTests` (Swift) and the shared `motion-golden.json`; C matcher via ctypes | Swift and Kotlin tests are not in presubmit; wire schema, palette and tokens have no shared fixtures; neither ride runtime has tests |

The table is as of `e4b6ccf`. On `main` at `9d8606a`:
- There are 179 vitest files, and `ui/` controllers are tested on happy-dom through their `Deps` interface (`// @vitest-environment happy-dom`). The app root (`src/app/bootstrap.ts`, main.ts's body until step 6.4) still has no unit tests.
- There are 45 browser flows. Flows that check product behaviour read the map through the renderer-neutral `window.__tpbus.view` (`src/ui/view-hook.ts`); GL-specific checks still use `__tpbus.adapter`. Some route and cache coverage is still open.
- Presubmit runs the Swift (`swift (BusOverlay)`, `swift (app tests)`) and Android JVM (`android unit tests`) suites where the toolchain exists, and skips them elsewhere.
- Wire fixtures are shared: see [Native parity](#native-parity). Palette and tokens still have no shared fixture.
- The ride runtimes' policies have native unit tests (`tests/native/RideReminderPolicyTests.swift`, `RideResumeTests.swift`, `LocationPolicyTests.swift`; Kotlin `RideReminderPolicyTest`, `RideLiveUpdateTest`).

**Where the existing seams are:**

| Seam | Used for |
| --- | --- |
| the worker message boundary | `e2e/worker-fixture.mjs` rewrites, fails, delays or drops replies |
| the predictor's injected `Clock` | headless GPS replays |
| `?fixture` | static data and ETAs only |
| `?replay=` (step 4.7) | every feed (static, ETA, bus GPS, stop events) of a recorded session, on the session's clock; with `&ridesim`, its device track rides the simulated reminder (step 5.4); `?replay=journey` is the journey scenario |
| `LocationTracker`'s `LocationProvider` | location tests |
| `renderer-api`'s `FakeRenderer` | renderer conformance |

## Target: four levels, one set of fakes

```
 L1 pure        core/, presentation/, feature models, reducers          vitest, Node, no fakes needed (inputs in, outputs out)
 L2 module      each service / feature model / renderer host            vitest, Node, with the fakes below
 L3 kernel      the whole app minus DOM views and the real backend      vitest, Node: services + router + feature models + presenter
                                                                         + host over FakeRenderer, driven by a recorded session
 L4 browser     DOM, gestures, a real backend                           e2e flows on the diagnostics surface; ?replay= for humans
```

### The fakes, one per port

They live in `sim/`, are exported, and are used by tests, e2e and dev builds alike.

| Port | Fake | Notes |
| --- | --- | --- |
| `Clock` + `Scheduler` | `VirtualClock` (with `advance(ms)`, `runUntil(t)`, their `…Async` forms that let awaited work settle between timers, and `run(speed)` for ×N in dev) | one timeline for the clock, timers and frames. Replaces `vi.useFakeTimers` in data tests and the `perf-clock.ts` `Date` patch |
| `Presence` | `FakePresence` | `hide()`, `show()`, `goOffline()`, `goOnline()` |
| `Http` | `FakeHttp` (route table: respond, fail, hang, delay) | replaces `vi.stubGlobal('fetch')` |
| `KvStore` | `MemoryKv` | also offers the sync `StorageLike` face already used by the home and settings stores |
| `Assets` | `FixtureAssets` (reads `public/geo/` from disk in Node) | |
| `WorkerHost` | `InProcessWorker` (a `DataCore` in the same thread) | makes "worker died" a one-liner; `InProcessWorker` exists (step 4.3, `data/in-process-worker.ts`), the `WorkerHost` port comes with 4.4 |
| `TransitFeeds` | `FixtureFeeds`, `ReplayFeeds`, `SyntheticFeeds` | see [data-services.md](data-services.md#feed-sources); the registry and `fixtureFeeds` exist (step 4.2, `data/transit-feeds.ts`) |
| `LocationProvider` | `FakeLocation`, `SimRider` | `SimRider` walks, boards, rides with noise and dropouts, gets off |
| `ReminderRuntime` | `SimReminderRuntime` | uses the TypeScript reference matcher, checked against the C matcher by the same replay fixtures |
| `TPBusRenderer` | `FakeRenderer` (exists, `tests/fixtures/renderer/fake-renderer.ts`) | moves to `sim/` so the kernel and dev builds can use it |
| `Haptics`, `Log` | `RecordingHaptics`, `MemoryLog` | `Log` is the local console (`tlog`, `timed`); it is not observability and sends nothing |
| `Analytics`, `Observability` | `RecordingAnalytics`, `RecordingObservability` (sinks over `createAnalytics` and `createObservability`) | the kernel asserts each catalog event once per transition, including across restore, resume and remount. Everything else in `sim/`, `?fixture`, `?replay=` and perf scenarios uses the no-op ports, so nothing leaves the device |

### L3: the headless app kernel

`src/app/bootstrap.ts` takes an `AppEnv`. The kernel is the same bootstrap with the DOM-bound parts left out: no feature controllers and no views, but every model, service, store, the router, the presenter and the host.

```ts
const k = await createKernel({ session: 'tests/fixtures/sessions/xinyi-am-peak.tpsession.json.gz', speed: 'manual' });
k.router.push(stopFrame(k.catalog, 'tpe:…'));            // or k.actions.openStop(…)
k.clock.advance(65_000);
expect(k.stop.model.get().cards[0].label).toBe('3 分');
expect(k.host.sent().filter(t => t.replace.context)).toHaveLength(1);   // the earlier acceptance check, at L3
k.presence.goOffline(); k.clock.advance(120_000);
expect(k.stop.model.get().refresh).toMatchObject({ kind: 'failed', retryInS: expect.any(Number) });
```

This level covers what today needs a browser, but deterministically and in milliseconds:
- navigation journeys (#43/#52: Stop → Route → Stop → Back → Back, with restored frames);
- teardown ordering (#112, #33);
- cadence and freshness;
- next-bus picks and A2;
- the full Active Journey ([active-journey.md](active-journey.md#simulation-start--alert-headless)).

Most of the removed-flow coverage gaps can be closed here instead of in long DOM flows, as those issues recommend.

**What exists (step 4.8).** `src/app/kernel.ts`: `createKernel({ fixtures })` (tests read the `?fixture` files with `tests/support/kernel.ts`) or `createKernel({ session })` (a recorded session replayed by `ReplayFeeds` on the kernel's clock, which starts at the session's start; the index is built from the session's static download on the live data path, as `?replay=` runs) composes, on one `VirtualClock` with `FakePresence`, `FakeHttp`, `MemoryKv` and `MemoryLog`: the data core in process (`InProcessWorker` behind the page's `DataClient`, restartable through a `WorkerHost`), `StaticCatalog` and the adoption gate, `ArrivalsService` over data/poller's loop, the router, the stop's session (`features/stop/controller`, the same `StopController` main.ts holds since step 6.1, with its arrivals session `features/stop/arrivals`) and the route's arrivals session (`features/route/arrivals`) and the connection handling (`src/app/connectivity.ts`), all the page's own code. Its screens are the headless half of main.ts's `apply*Frame`: each mounts its frame, starts its session and releases it on unmount, with the same redirects (a stop or route the index lacks goes to the free map). `k.actions` (`openStop`, `openRoute`, `back`, `close`, `refreshStop`) make the router calls main.ts makes; `k.stop()` is what the stop sheet renders (`presentLocation` and the ↻ status line), `k.route()` the mounted route frame, `k.demand()` the demand reducer's answer. The first scenarios: `tests/kernel-stop.test.ts` (stop open, cadence, ↻, Stop B never painted with A's arrivals, Back), `tests/kernel-refresh.test.ts` (a failing first fetch and its countdown, a failure after a result, offline and back, the catalog failing until Retry) `tests/kernel-route-back.test.ts` (Stop → Route → Stop → Back → Back → Back, a route from the map, route to route, Close, a route gone from the index) and `tests/kernel-replay.test.ts` (a session's downloads, its recorded failure and the recovery, at the stop). The fleet is `services/fleet` (`k.fleet`) over fake GPS: a session's `gps` feed, or the fixture containers' files served by `FakeHttp` at `kernelBusUrl(city, feed)` (empty batches unless a test serves buses), polled by data/busfeeds' `BusFeedPoller` on the virtual clock, with the build's predictor (`@tpbus/predictor`, production or reference) and no models, so scenarios assert what is polled, attached and handed on, never a predicted position. Each screen applies the demand reducer's fleet demand where main.ts's `startBuses` does; `k.actions.setShowBuses` is the ⋯ menu's switch and `k.actions.setJourneyCity` the ride reminder's city for the journey's GPS; `k.buses` records the layer's attaches, the batches, feed failures and the models asked for. `tests/kernel-fleet.test.ts` covers the demand per screen (map, stop, route), a failing GPS feed, the journey's GPS shared with a map poller or its own as the pollers change, and a session's GPS. The journey (step 5.4) is services/journey's `JourneyRuntime` over the simulated reminder (`sim/ride-reminder`) on the kernel's clock: `k.journey`, `k.ride` (its published statuses), `k.journeyDemand` (each `demand`), told about each route view as main.ts's reminder UI tells it (`KernelOptions.patterns` stands in for the geo bundles' road shapes), with a session's device track played into the runtime, and `k.actions.planJourney(from, to)` for the candidates (`core/journey-candidates`). `tests/kernel-journey.test.ts` is the Start → alert scenario on `sim/journey-scenario.ts`'s session: the boarding stop's sheet, two candidate routes, the commitment, the bell, the ride to one alert, and an embedded arrival board with a second projection of the journey attaching and detaching. Not in the kernel yet: the A2 stop events (`fleet.wantStopEvents` follows the route's next-bus pick; the feeds are wired), the route's entry priming (`fleet.prime`, with the card motion), the geo bundles, the presenter and host over `FakeRenderer` (Phase 3), going offline in a replay (offline fails only the fixture files' requests), and `bootstrap.ts` itself (6.4): the kernel composes these pieces directly until the app root does.

### Recorded sessions

A replayable record of what the app received:

```jsonc
// *.tpsession.json.gz
{
  "format": "tpsession/1",
  "recordedAt": "2026-12-02T08:10:00+08:00",
  "static": { "seed": "seed-static.json.gz#<hash>" },              // or an inline/trimmed index
  "geo": { "route-shapes.json": "<hash>", "lanes/17.json": "<hash>", "…": "…" },   // bundle versions, read from the repo by hash
  "feeds": [                                                          // ordered by receivedAt
    { "t": 0,     "city": "tpe",  "feed": "eta",    "receivedAt": 1764634200000, "body": "…" },
    { "t": 5000,  "city": "tpe",  "feed": "gps",    "receivedAt": 1764634205000, "body": "…" },
    { "t": 15000, "city": "ntpc", "feed": "events", "receivedAt": 1764634215000, "body": "…" }
  ],
  "device": [ { "t": 0, "fix": { "lon": 121.56, "lat": 25.04, "accuracyM": 12 } } ],   // optional rider track
  "failures": [ { "t": 120000, "city": "ntpc", "feed": "eta", "kind": "timeout" } ]   // optional injected faults
}
```

**Sources of sessions:**
- **Cut from the observatory archive** by extending `scripts/make-route-replay-fixture.py`, which already cuts `{gps, a2, eta}` for one route.
- **Recorded from a dev build:** `platform/` wraps the live `TransitFeeds` and appends to an in-memory session, downloadable from the Developer options page.
- **Synthetic:** `SyntheticFeeds` with `core/synthetic-fleet.ts` plans, for perf and the ≥ 12k-side scale fixture.
- **Prediction contract conformance**: `tests/contracts/prediction-conformance.ts` (`describePredictorConformance`) runs on a synthetic route for every predictor (`tests/prediction-conformance.test.ts`: the public reference and the production one without models). `TPBUS_PREDICTOR=reference` runs the app and the browser flows on the reference (P.9 records which flows pass there).

**Replay.** `ReplayFeeds` answers each `fetch()` with the latest snapshot at or before `clock.now()`. The app still polls on its own cadence, so cadence bugs show up in a replay instead of being masked by a push-based player.

**Speed.** The `VirtualClock` runs manually (tests), in real time, or at ×N (dev). `?replay=<name>&speed=10` runs the real UI against a session in the browser, for design review, bug reports and the Smart Follow and journey workshops.

Step 4.7 landed this ([migration plan](migration-plan.md#phase-4-data-core-and-services)). What differs from the sketch above, for now:
- **The format** is `sim/session.ts`: `tpsession/1`, `recordedAt` (ISO with its offset), `feeds` (`{ t, city, feed, receivedAt, body }`, `feed` one of `static`, `eta`, `gps`, `events`, so every feed of every source) and optional `failures` (`{ t, city, feed, kind: 'error' | 'timeout' | 'hang', message }`). `parseSession` checks a file and sorts it. Static data is recorded as the feeds' static download; there is no `static.seed` reference or `geo` versions yet. Step 5.4 adds the optional `device` track (`{ t, fix: { lon, lat, accuracyM?, speedMps?, headingDegrees? } }`), which `sim/device-track.ts`'s `playDeviceTrack` plays into the simulated reminder (`SimulatedRideReminder.locate`) in the kernel and with `?replay=…&ridesim`; `?record` does not record one yet.
- **`ReplayFeeds`** (`sim/replay-feeds.ts`) answers each feed's `fetch()` with a copy of its latest download at or before the Clock (`startMs + t`), with the recorded `receivedAt`; the latest failure fails the same way until a later download; before the first download it rejects with `ReplayGapError`. `src/app/session-feeds.ts`'s `replayTransitFeeds` makes it the app's `TransitFeeds` (simulated: `TaipeiProvider` labels every result built from it simulated), and `recordingTransitFeeds` wraps live feeds with a `SessionRecorder`.
- **In the browser** (`src/app/dev-data.ts`, dev and test builds only, loaded lazily behind `__FIXTURES__`): `?replay=<name>&speed=<n>` loads `app/fixtures/sessions/<name>.tpsession.json(.gz)` (git-ignored) and runs the data core in the page (`deferredWorkerHost` over an `InProcessWorker`, on an empty `MemoryKv`); the bus GPS and stop-event pollers read the same feeds. The page's clock is `src/app/replay-clock.ts`: `Date` from the session's start at ×`speed` (0.1–100), and `setTimeout`/`setInterval` shortened by the same factor, so the pollers keep their cadence on the session's time; frames and `performance.now()` stay real. `speed=manual` is not offered in the browser: a test steps a `VirtualClock` instead. `?record` runs the same in-page core on the live feeds with every download recorded (from the static download at launch); the Developer options page's Save session downloads it as `*.tpsession.json.gz`. Cutting sessions from the observatory archive is not done yet.
- **The journey scenario** (step 5.4): `sim/journey-scenario.ts`'s `journeySession()` is a synthetic session, committed with the code: two made-up routes over the same stops, two ETA downloads and a device track. `?replay=journey` (with `&ridesim` for the reminder) plays it in the page without a file; the `journey-replay` flow runs it, and `tests/kernel-journey.test.ts` replays it headless.
- **Not yet replayable:** the geo bundles (`GeoBundles` fetches through `Deps` and could be answered from a session; the journey flow serves its road shapes), the device's location beyond the simulated reminder (the you-dot and the location store do not read the track), and the predictor's own model bundles.

### L4: e2e on a stable surface

- **Flows assert on `diagnostics`** ([app-shell.md](app-shell.md#diagnostics-surface-replaces-windowtpbus)): `scene()` for what the map was asked to show, `nav()`, `stop()`, `route()`, `journey()` for app state, `actions` to drive it. Flows survive DOM moves (the removed-flow failure mode), and work on every backend that exposes `scene()`.
- **Timing comes from the session's `VirtualClock`** (`?replay=…&speed=manual`, stepped from the flow) instead of real waits. This removes the class of flake behind several earlier reports.
- **Flows assert semantics, not pixels** (D3). The renderer-neutral hook `window.__tpbus.view` already carries the map half. Only genuinely visual or GL JS-specific checks keep backend access, through `view.gl` and marked as such. The GL-mechanics flows (`bus-canvas-sync`, `bus-sources-idle`, `style-rebuild`, `empty-overlay-sources`, `camera-settle`, `launch-grid`, `marker-subpixel`) have approved dispositions in the GL JS retirement (2026-12-04): `bus-canvas-sync`, `bus-sources-idle` and `marker-subpixel` (unless `GlJsRenderer` keeps DOM labels) retire, with their behavioural and performance guarantees kept as `GlJsRenderer` checks; the rest are ported, as `e2e/run.mjs` records.

### Native parity

- **A wire fixture corpus** (`tests/fixtures/renderer/wire/`): valid and invalid transactions with expected results, read by the TypeScript conformance suite, the Swift `RendererCoreTests` and the Kotlin tests. It joins the existing shared `motion-golden.json`. *Since `e4b6ccf`:* `tests/fixtures/renderer/wire/{ios,android}.json` hold value snapshots generated by `tests/renderer-wire-fixtures.test.ts`, and `tests/fixtures/renderer/wire-contract/` holds the exact payloads `NativeRendererClient` sends, including `reject-*` cases, read by Swift `WireContractTests`/`WireFixtureTests` and Kotlin `RendererWireContractTest`/`RendererWireFixtureTest`.
- **A generated `tokens.json`** for the palette, route colours, lane tuning and stale ages.
- **An optional presubmit step** runs `swift test` (in `native/BusOverlay`) and the Gradle unit tests when the toolchain is present, and reports *skipped*, never *passed*, when it is not (AGENTS.md: say when part of presubmit could not run). *In place since `e4b6ccf`:* `swift (BusOverlay)`, `swift (app tests)` and `android unit tests` (on CI, a missing Android toolchain fails the step instead).
- **Shared ride fixtures.** `ride-reminder-replays.json` already checks the TypeScript and C matchers against each other. The journey kernel scenario reuses it so the simulator and the device agree.

## Acceptance fixtures

These are the concrete scenarios the issues ask the refactor to pass. Each runs headless (L2 or L3) and, where it has UI, as a browser flow on the same data.

| Fixture | Asserts | From | Exists |
| --- | --- | --- | --- |
| **Reminder alert sequence** (`tests/fixtures/ride-reminder-sequence.json`) | Start, the stop sequence, End, Undo, one alert, nothing after it; headless and under the real UI | reminder alert path, headless journeys | yes |
| **Follow is not a journey** | Following or tapping a bus creates no journey, no boarding and no rider evidence (D1) | headless journeys, location owner | no |
| **Two candidate routes** | A destination served by two routes tracks both, with one shared subscription per stop; committing to one retires the other; a missed bus falls back to the next candidate (D9) | headless journeys | partly (step 5.4): both tracked, committing retires the other, the reminder on the committed one keeps it so (`kernel-journey`, the `journey-replay` flow). No shared subscription per stop, no missed-bus fallback |
| **Embedded arrival board** | An arrival board created inside another feature's view, and a second read-only projection, attach and detach without changing the journey or navigation (D8) | headless journeys | partly (step 5.4): an `ArrivalsService` watch of the boarding stop inside the route view and a second subscriber to the journey attach and detach with the journey and the navigation unchanged (`kernel-journey`). Not yet an embedded feature controller, nor a watch shared with the journey's |
| **Stale bus, corroborated** | Bus GPS past its display age counts only when an independent source agrees; with no aboard evidence the estimate is `none`; a walking rider is never snapped to a bus (D2) | location owner | no |
| **Location consumers** | Two consumers with different needs share one watch; one leaving relaxes it; background and resume; a problem rejects promptly | location owner, location adapters | yes for the tracker and Android leases |
| **Third provider** (synthetic Taoyuan) | Registration without consumer changes; a route number that collides across sources; a shared stop keeping one boarding side; a source outage that leaves the others healthy; cache migration | providers, modularization | the two-city golden test exists; the third source does not |
| **Cross-region pack** | A route crossing two regional packs, one not loaded: its stops in the loaded pack resolve, the rest show "not loaded", never "no service"; a day-stable version holds through interactions (D5, D10) | providers, dataset refresh | no |
| **Old binary, new OTA** | An OTA that needs a newer native version is held back; the last compatible bundle runs; the update banner shows; rollback and upgrade work (D6) | update gate | partly. The hold-back and the banner: yes (`tests/ota.test.ts`, `tests/dev-ota.test.ts`, the `ota-hold-back` browser flow on Android, and native-e2e `ota-rejected`, which also keeps the running version across a restart). The upgrade (the store binary clears the note): unit tests and the flow. Not covered: that the last compatible bundle keeps running in the browser flow (its stand-in stages nothing), and rollback of a bundle that fails to start (the updater's own, not replayed) |

## Definition of done for an extracted module

1. It lives in its target directory and passes the dependency lint for that directory.
2. Its public surface is a `Deps` interface in and read-only stores, methods or events out. No exported mutable fields.
3. It has an L2 test file named after it, using only the `sim/` fakes: no `vi.stubGlobal`, no fake `document`.
4. If it owns a screen or a journey phase, at least one L3 kernel scenario covers its main path and one failure.
5. The e2e flows for its area read it through `diagnostics`, not through `legacy`.
6. Living docs that describe its behaviour (`app/README.md`, `DESIGN.md`, the subsystem doc) are updated in the same PR.
