# App architecture: target modules and contracts

> **Status: approved by the owner 2026-12-04 as the implementation of decisions D1–D10 ([Decisions](#decisions)); proposed 2026-12-02. Engineering choices stay open to the owner's veto, and the plan is revised as steps land.** A plan for the modularization (split `main.ts`) and for the renderer work. The [product north star](../../../docs/product-north-star.md) and the ratified [renderer contract](../renderer-contract.md) stay authoritative where they overlap. This plan builds on them and amends neither. Line numbers cited here are from `e4b6ccf` and will drift.

> **Reconciled with `main` at `9d8606a` (2026-12-03).** Counts and line numbers in these docs are still those of `e4b6ccf` unless marked. Since then `main` has added the following. None of it decides an open question below; where it bears on one, the decision says so.
>
> - **A renderer-neutral test hook**, `window.__tpbus.view` (`src/ui/view-hook.ts`). Flows that check product behaviour read the map's camera, idle state, route scene, ride line and buses through it instead of `__tpbus.adapter`; GL-specific checks still use `adapter`. It covers part of what the diagnostics surface below proposes (engineering choice 3; [app-shell.md](app-shell.md#diagnostics-surface-replaces-windowtpbus)).
> - **happy-dom for `ui/` controller tests** through their `Deps` interface (AGENTS.md, CONTRIBUTING.md; for example `tests/search-feature-controller.test.ts`). Relevant to engineering choice 2.
> - **[Renderer contract §19](../renderer-contract.md)**: independent dynamic context channels and the shared dataset refresh, *ratified 2026-12-04*. Relevant to engineering choice 4 and migration step 3.8; revised for D4–D6 and D10.
> - **Native suites in presubmit**: `swift (BusOverlay)`, `swift (app tests)` (`scripts/native-swift-tests.mjs`) and `android unit tests` (`scripts/android-unit-tests.mjs`), run where the toolchain exists and skipped, not failed, elsewhere.
> - **Shared wire fixtures**: value snapshots in `tests/fixtures/renderer/wire/` and the exact payloads `NativeRendererClient` sends in `tests/fixtures/renderer/wire-contract/`, read by the Swift (`WireContractTests`, `WireFixtureTests`) and Kotlin (`RendererWireContractTest`, `RendererWireFixtureTest`) decoders.
> - **Test gates for the refactor stages**: their status is in [migration-plan.md](migration-plan.md#test-gates-and-sequencing).
> - **Section-state records**, the "write down what a step owns and only reads" precondition: [stop-section-state.md](../stop-section-state.md) (stop view) and [ride-section-state.md](../ride-section-state.md) (ride).
> - **Measurement ports** ([analytics-and-observability.md](analytics-and-observability.md)): `src/analytics` (product actions, catalog v1), `src/observability` (named errors, breadcrumbs, timings, bounded metrics) and `src/measurement` (release context, bounded delivery, the fail-closed rollout policy), with the PostHog and Sentry SDKs isolated in `src/adapters`. Nothing is wired into the app yet. This plan adopts them as they are: see [Measurement](#measurement-analytics-and-observability).
> - **Coverage tooling** (`npm run coverage`, `npm run e2e:coverage`; audit), 45 browser flows (30 at `e4b6ccf`) and 179 vitest files (157), and **postsubmit CI** on `main` (`.github/workflows/ci.yml`; not a merge gate).

The other docs in this folder:

| Doc | What it specifies |
| --- | --- |
| [app-shell.md](app-shell.md) | The composition root, the app-level stores, the navigation router and screen lifecycle, sheet/layout geometry, the anatomy of a feature module, and who owns each piece of `main.ts` state |
| [data-services.md](data-services.md) | Platform ports (clock, scheduler, network, storage, presence), the feed sources, the data core, and the catalog, arrivals, fleet, signals and geo services |
| [map-presentation.md](map-presentation.md) | `MapIntent`, the pure scene-channel builders, the camera director, the renderer host, the backends, and how `MapAdapter`/`AppMap` retire |
| [active-journey.md](active-journey.md) | Hero CUJ #2 as modules: the journey controller, the follow view, the position estimator, the reminder session and the location service |
| [testing-and-simulation.md](testing-and-simulation.md) | The fakes each module ships with, the headless app kernel, recorded sessions and replay at any speed, e2e on a stable diagnostics surface, native parity fixtures |
| [migration-plan.md](migration-plan.md) | PR-sized steps in order, sequenced around the feature work in flight |
| [analytics-and-observability.md](analytics-and-observability.md) | Owner decision: product analytics and observability as separate ports, the event catalog, privacy and delivery rules, and the first instrumentation hooks |

## Why now

- **`main.ts` is the app.** It has 6,676 lines and 108 top-level mutable bindings (83 `let` statements), and about 45 field writes into the sheet controller from 8 sections. It has had ~197 commits since 2026-11-15 and has no unit tests. Route mode alone is about 2,050 lines spread over four places; the ride is about 780.
- **The bugs have a shape.** About 40 of the ~95 bug incidents since mid-November follow one pattern: several subsystems react to the same screen transition, ordered implicitly through `main.ts` globals or "last sent" caches in a host. Examples:
  - #33: the camera was saved before it moved.
  - #112: the `obscured` flag was never cleared.
  - One stop open fanned out into eight 2 MB commits.
  - Camera and dedupe caches (45f1203).
  - ◎ fired mid-close, and inset mismatches.

  Bugs in pure `core/` and `data/` code stayed local and were fixed with unit tests. The boundary that already exists works; the missing ones are where the bugs are.
- **Every map feature lands three times.** Presentation policy (bus muting, lanes and bays, stop roles, signal gates, the stale-bus grey) is decided separately inside `backends/gl-js/map-adapter.ts`, inside `renderers/native-map-host.ts` and again in Swift/Kotlin. Recent examples: a101c4a with 04173c7 (muted buses), and 939cdc3 (card lanes). `NativeMapHost` is the real presenter; `ScenePresenter` only stores and replays what it is given.
- **The contracts have matured.** Renderer API v1 is ratified and shipped (store v1.1.x). The static-data North Star (§17–§18) is in place. Contract §2 already names the owners the app lacks: `JourneyController`, `JourneyPositionEstimator`, `LocationService`, `RideReminderRuntime` and a shared camera policy. Nothing in `src/` is shaped like them yet.
- **Little can be simulated in isolation.** The predictor replays headless with an injected clock, and the worker message boundary can be intercepted. Nothing else has a seam:
  - There is no shared clock.
  - `?fixture` swaps only the static index and ETAs.
  - GPS, A2 stop events, geo bundles, signals and location always hit the real network or device.
  - e2e flows reach into `window.__tpbus.adapter` 123 times (more through aliases), so they are tied to the GL JS facade that a later step deletes. (At `e4b6ccf`; since then many have moved to `__tpbus.view`, see the note at the top.)

## Principles

1. **One writer per piece of state.** The owning module holds a writable store; everyone else gets a read-only view or a subscription. No module writes another module's state, and no module calls another module's teardown.
2. **Screens own their session resources.** A screen starts its pollers, bus demand, map intent and sheet geometry in `mount`, and releases them in `unmount`. Only the router calls those, in one fixed order.
3. **Decide in pure code; act in a thin runtime.** Reducers and builders take state and events and return the next state plus effects. A runtime executes the effects. Everything that decides is testable in Node with no DOM and no map.
4. **Everything outside the process comes in through a port.** That covers time, timers, network, storage, visibility, connectivity, location, haptics and native plugins. No `Date.now`, `setTimeout`, `fetch`, `localStorage`, `document` or `navigator` in `core/`, `presentation/` or the services.
5. **The map is declarative.** Features say what they want shown (a `MapIntent` slot each). Presentation builds the renderer channels once, for every backend. Backends draw, and decide nothing. Camera moves have one director.
6. **Every module ships with its fake.** A module is done when it runs in vitest against fakes. Simulation is built from the same fakes, driven by a virtual clock.
7. **Strangle, don't rewrite.** Each step is one PR with no behaviour change, and passes presubmit plus the e2e flows for that area. A directory moves only when its code moves.
8. **Keep the ratified decisions.**
   - Hard cutover with `minNativeVersion`, never bridge shims (D6: an incompatible OTA is held back on an older binary, which keeps its last compatible bundle and shows an update banner).
   - No generic MapLibre facade.
   - GL JS is second-class but working; every renderer has the same semantics, not the same pixels (D3).
   - The renderer owns static data, and the bridge carries ids and changes. Static data comes from published, versioned regional artifacts, is day-stable, and refreshes at most once a day (D4, D5, D10).
   - The renderer is disposable and never owns the journey.
   - ETAs are load-bearing truth.
   - No spatial uncertainty UI.
9. **Controllers are headless and embeddable** (D7, D8). Feature state, actions and view models are plain TypeScript with no DOM, WebView, map SDK or UI framework, so a later React Native UI reuses them. A feature can be embedded in another (an arrival board in the journey planner) without navigation.
10. **Lifecycles are not merged because they share services** (D1, D9). Browsing, arrival tracking and an active journey each have their own owner and end on their own terms.

## Target module map

Directories under `app/src/`:

```
 app/            composition root: picks platform adapters and the map backend, builds services, stores and features, wires them,
                 exposes diagnostics. The only place that imports platform/ or backends/.
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 shell/          router + screen lifecycle · Back/Escape chain · sheet & layout model · announcer · chrome placement
 features/       stop · route · home (zero-state) · search (+keypad) · journey (follow view, reminder, ride chrome)
                 · location (◎, nearby, you-dot) · settings (⋯ menu, Experiments, Map colours, About)
                 each = model (pure) + controller (DOM, implements Screen if it is one) + view (pure state → HTML in ui/)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 services/       stateful, port-driven, no DOM: StaticCatalog · Arrivals · Fleet (feeds + predictor + feed health) · Signals
                 · GeoBundles · Location · Prefs (settings, favourites, recents, language) · JourneyRuntime
 presentation/   pure: MapIntent → scene channels (stops, highlights, callouts, routes, fleet, signals, location, profile)
                 · CameraDirector policy · appearance tokens · tap policy
 renderer-host/  ScenePresenter: per-channel dirty tracking, revision/generation/epoch, replay, capability fallback, camera
                 command lifecycle, viewport/exclusion measurement
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 core/           pure domain: types, arrivals and freshness rules, navigation model, route/stop geometry, predictor, signals,
                 search, journey reducers
 prediction-production/  the production predictor behind core/prediction/contract (core/predictor/** + its model loaders in data/),
                 picked at build time by the @tpbus/predictor alias; src/app/predictor.ts is its one importer
 renderer-api/   the ratified TPBusRenderer contract (types, validation, fleet sync, camera restoration)
 ports/          interfaces only: Clock, Scheduler, Presence, Http, KvStore, Assets, WorkerHost, LocationProvider, ReminderRuntime, Haptics
 analytics/      the Analytics port and event catalog · observability/ the Observability port · measurement/ release context,
                 bounded delivery, rollout policy (exist on main; no SDKs, no app imports)
 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 platform/       live port implementations (browser, Capacitor plugins, the data worker)
 adapters/       vendor SDK adapters behind the measurement ports: PostHog, Sentry (exist on main)
 backends/       native/ (client + iOS + Android transports, style compile) · gl-js/ (GlJsRenderer + GlMapDriver)
 sim/            virtual clock, recorded-session replay feeds, SimRider, SimReminderRuntime, synthetic fleet (dev and test only)
 ui/             shared widgets and pure renderers (cards, tabs, focus, walk label, haptics wrapper, sheet drag controller)
```

### Dependency rules (to be enforced by ESLint in presubmit)

| Module | May import | Must not import |
| --- | --- | --- |
| `core/` | `core/`, `ports/` (types only) | everything else; no runtime globals (`Date.now`, timers, DOM, `fetch`) |
| `renderer-api/` | `core/types`, `core/prediction/types` | anything else (today `core/journey-position` imports `renderer-api`, which makes a type cycle; it moves to `presentation/`) |
| `ports/` | `core/` types | anything with a runtime |
| `presentation/` | `core/`, `renderer-api/` | DOM globals, `services/`, `features/`, backends, SDKs |
| `renderer-host/` | `renderer-api/`, `presentation/`, `core/` | backends, SDKs, `features/`; it is handed a `TPBusRenderer` and never constructs one |
| `services/` | `core/` (the predictor only through `core/prediction/contract`), `ports/`, the `Analytics` and `Observability` types | DOM, SDKs, `adapters/`, `features/`, `ui/`, backends, runtime globals, `core/predictor/` |
| `features/`, `shell/`, `ui/` | `core/`, `ports/` types, `presentation/` intent types, service interfaces, the `Analytics` and `Observability` types, `ui/` | `backends/`, `platform/`, `adapters/`, `maplibre-gl`, `@capacitor/*`, `main` |
| `core/prediction/`, `core/geometry/` (and `core/{feed-clock,stop-events,geo,types}.ts`, which they import) | the rest of pure `core/` | `core/predictor/`: the public contract, the shared next-bus policy and geometry stand alone from the production predictor |
| `prediction-production/` | `core/`, `data/` model loaders, `ports/` types | nothing public imports it, `core/predictor/` or the model loaders (`data/{dwell,progress,signals,sim-priors}.ts`): only `src/app/predictor.ts` through `@tpbus/predictor`, the tests the public export leaves out, and the offline research and model pipelines listed in `eslint.config.js` (enforced by `tpbus/predictor-boundary`) |
| `backends/*` | `renderer-api/`, their own SDK | `features/`, `shell/`, `ui/`, `services/` |
| `platform/` | `ports/`, `core/`, Capacitor and browser APIs | `features/`, `ui/` |
| `analytics/`, `observability/`, `measurement/` | each other's types as they do today (`measurement/` is shared; `analytics/` and `observability/` never import each other) | Capacitor, UI, map and analytics/diagnostics SDKs (enforced by ESLint) |
| `adapters/` | the measurement ports' types, their own SDK | `core/`, `services/`, `features/`, `shell/`, `ui/`; only `src/app/` constructs an adapter |
| `sim/` | `ports/`, `core/`, `services/` | production imports of `sim/` outside `src/app/` dev wiring and tests |
| `src/app/` | everything | — |

ESLint (`eslint.config.js`) restricts `core/`, `presentation/`, `renderer-api/`, five pure `ui/` renderers and, since Phase 0, `ports/` (only `core/` types), `platform/` (no features, UI or renderers), `ui/` and `renderers/` (neither imports the other, step 0.8), `sim/` (no platform, data, UI or SDK code), since the predictor split `core/prediction/` and `core/geometry/` (and the core modules they import: no `core/predictor/`), since step 1.4 `services/` (only `core/`, `ports/`, other services and the Analytics and Observability types) and, since step 1.5a, `shell/` (no backends, `renderers/`, `platform/`, `data/`, adapters, Capacitor, MapLibre or `main.ts`); no production module outside `src/app/` may import `sim/`, and nothing but `main.ts` imports `src/app/` (step 0.5). Since step 3.6a, `backends/gl-js/` (the GL JS drawing code moved from `ui/`, and `GlMapDriver` over MapLibre) is built by `src/app/platform.ts` only; since step 3.7 deleted `MapAdapter`, `main.ts` and `ui/` name its types only, but for the listed exceptions (features/follow's types of the GL bus and signal layers, one value import in `main.ts`, one in `ui/view-hook.ts`), which say so where they are. Since step P.10 of the predictor split the predictor boundary holds for every linted file: only the production predictor itself, the tests `scripts/public-export.json` excludes and a short commented exception list may import `core/predictor/`, `prediction-production/` or the four model loaders, and each of those must be excluded from the public export. Until the data transport moves (Phase 4), `platform/` wraps `data/gunzip.ts`, `data/cache.ts`, `data/asset.ts` and `perf.ts` rather than copy them. Nothing yet stops these imports, all of which exist today:

| Importer | Imports | Where |
| --- | --- | --- |
| ~~`renderers/native-map-host.ts`~~ | ~~`ui/map-kit`, `ui/app-camera`~~ | gone in Phase 0 step 0.8: `renderers/map-kind.ts`, `presentation/app-camera.ts`; ESLint now keeps `ui/` and `renderers/` apart |
| ~~`ui/map-kit`~~, ~~`ui/debug`~~ | ~~`renderers/native-availability`~~, ~~`renderers/native-experiments`~~ | gone in step 0.8 (the Debug tab takes the native experiments from `main.ts`) |
| ~~`ui/ride-service-orders.ts`~~ | ~~a whole fetch/cache/parse pipeline~~ | gone in step 5.1: `services/ride-service-orders.ts`, its downloads through `Deps` (`platform/ride-service-orders.ts` live) |
| 15 `data/` files | `perf` (its singleton) | |
| `main.ts` | `maplibre-gl` types | the ride-ahead source and layers |

The rules above are added one directory at a time as each directory is created, so a rule is never ahead of the code ([migration-plan.md](migration-plan.md) Phase 0).

## Module index

| Module | Owns | Today it is | Unblocks |
| --- | --- | --- | --- |
| `shell/router` | navigation state, epoch, mounted screen, transition order | `nav`/`screen`/`route` and the `apply*Frame` functions in `main.ts` | the `main.ts` splits; teardown bugs like #112 |
| `shell/layout` | viewport, safe area, sheet height and detent, framing insets, visible centre, touch-exclusion rects | `layout()`, 45 `ctl` field writes, `viewport-observer.ts` | earlier layout bugs |
| `features/stop` | the stop session (place, side, arrivals poll, departures, focus) | about 1,800 lines under the stop-view banner | stop-view UX workshop |
| `features/route` | the route session (about 30 bindings) and the route camera plan | about 2,050 lines in four places | route tests; route detail features |
| `features/home` | zero-state sheet, card in view, card lanes | `HomePanel` plus `syncHome` and the marks glue | — |
| `features/search` | search session, keypad | `SearchController`, `RouteKeypad` and the wiring (step 6.3) | earlier search and keypad work |
| `features/location` | ◎ cycle, nearby, the you-dot, launch from a fix | `userFix()` (was `userFix`/`youFix`)/`mapMode`/`nearby*` and their sections | earlier location work |
| `features/settings` | ⋯ menu, Experiments, Map colours, About | sections at the end of `main.ts` | earlier settings work |
| `features/follow` | the follow view: a browsing camera mode over one bus (D1) | `FollowController` and `RideSearchPanel` (step 2.4b, from the ride section of `main.ts`) | smart follow, low-power ride |
| `features/journey` + `services/journey` | Active Journey: the trip, candidate watches (D9), reminder mirror, rider estimate (D2) | `RideReminderUi`, `core/journey-position` | earlier journey work |
| `services/catalog` | the static index, its generation and adoption, restart and error state | `DataClient`, `setIndex`, `pendingIndex`, worker module state | earlier catalog and refresh work |
| `services/arrivals` | ETA watches per demand, city clocks, failure state | three `Poller` instances in `main.ts` and `home-panel.ts` | earlier arrivals work |
| `services/fleet` | GPS and A2 feeds, predictor, per-city feed health, demand-driven cadence | `startBuses`, `BUS_FEEDS`, `busPollers` in `main.ts` | earlier fleet work |
| `presentation/` | channel builders, camera director, tokens, tap policy | builders inside `NativeMapHost` and `MapAdapter`, camera logic in `main.ts`/`fit.ts` | renderer parity |
| `renderer-host/` | transactions, dirty channels, replay | `ScenePresenter`, plus the transaction half of `NativeMapHost` | earlier renderer-host work |
| `backends/gl-js` | GL JS drawing behind `TPBusRenderer` | `MapAdapter` with its layers (bus, stop, signal, labels, chevrons) | deleting `AppMap` |
| `sim/` | virtual time and replayable sessions | `perf-clock.ts` (a `Date` patch), `synthetic-fleet.ts`, `e2e/worker-fixture.mjs` | earlier route and ride flow coverage |

## Roadmap at a glance

Each phase is a series of small PRs. The full list, with the conflicts each step must avoid, is in [migration-plan.md](migration-plan.md).

| Phase | Theme | Conflicts with work in flight |
| --- | --- | --- |
| 0 | Foundations: ports in the pollers, the store primitive, the diagnostics surface, tokens, one `City` type, lint scaffolding | none |
| 1 | State owners inside `main.ts`: catalog, language, location, the router with mount/unmount, the layout model | low (touches the state block and the router) |
| 2 | Extract cold seams: settings/menus, live buses into the Fleet service, the ride into the journey follow view, gathering route mode | low (blame on the ride, route camera and route apply code since 11-25 is 0–1%) |
| 3 | Map presentation: channel builders out of `NativeMapHost` (the TypeScript half of the context-channel work), `MapAdapter` draws from channels, camera director, `GlMapDriver`, then delete `AppMap` | **high**: coordinate with the owners of the native renderer work on `native-map-host.ts` |
| 4 | Data core and services: `DataCore` in-process, StaticCatalog, Arrivals, the demand reducer, recorded-session replay | medium (the data worker) |
| 5 | Active Journey: the journey controller with candidate watches and the reminder, the evidence-based rider estimate, a headless Start → alert simulation (the follow view stays separate, D1) | after the device validation settles; native runtime untouched |
| 6 | The stop, home and search screens | only after the zero-state and keypad feedback loops quieten |

## Decisions

### Owner decisions (2026-12-04)

The owner ratified these as product direction, not as approval of every implementation detail. The engineering choices below are made under that delegation and stay open to the owner's veto. Engineering may recommend the mechanisms (store primitive, test split, diagnostics API, naming, channel granularity, publication and activation, protocol versions) with rationale and tests, without a separate owner decision for each, unless a new product trade-off appears.

| # | Decision | Where this plan applies it |
| --- | --- | --- |
| **D0** | **Directories** (2026-12-02): the full set (`src/app/`, `shell/`, `features/`, `services/`, `ports/`, `platform/`, `sim/`, `backends/`, `renderer-host/`), each created only as code moves into it. In the same change `mvp/` became `app/`, so the composition root is `app/src/app/`, always written `src/app/` in these docs. | [Target module map](#target-module-map) |
| **D1** | Watching, tapping or following a bus is a camera and browsing mode, not a journey start or boarding evidence. Arrival tracking and an active trip are distinct lifecycles, even where they share services. | [active-journey.md](active-journey.md#target): three lifecycles; `features/follow` apart from the journey |
| **D2** | Freshness thresholds are purpose-specific and owned centrally. Rider GPS, the predicted bus position and optional motion may be blended; modestly stale bus GPS stays useful when corroborated. Get-off alerts lean early, without false or wrong-route alerts. Exact thresholds are tuned and validated. | [active-journey.md](active-journey.md#the-rider-estimate-evidence-not-a-fixed-order): `core/freshness.ts`, the evidence-based estimate. This replaces the earlier fixed-priority estimator and the 60 s vs 90 s question |
| **D3** | Semantic parity across renderers (selection, navigation, hit semantics, essential information and behaviour), not pixel parity. Native improvements need not wait for GL JS cosmetics. | [map-presentation.md](map-presentation.md#semantic-parity-d3) |
| **D4** | Published, versioned static transit artifacts, from one canonical pipeline, for the app and the renderer alike, with a baseline that can be baked in for offline start. No routine static payload across the bridge. | [data-services.md](data-services.md#static-data-regional-versioned-packs-d4-d5-d10), [renderer contract §19.3](../renderer-contract.md) |
| **D5** | Static stop, route and road geography is stable within a day. No polling, rebuilding, invalidating or resending static data on interactions. At most one normal refresh per 24 h; active sessions keep a safe version reference during a refresh. Live ETAs, GPS and disruptions are not frozen. | as D4 |
| **D6** | A clean hard cutover for incompatible renderer and native API changes: hold back an incompatible OTA by native version and protocol requirements, keep the last compatible bundle, and show an update banner. No parallel old and new wire implementations, no permanent shims; additive compatible changes stay compatible. | [migration-plan.md](migration-plan.md#test-gates-and-sequencing) (the hold-back gate before the first incompatible OTA), [renderer contract §19](../renderer-contract.md) (no whole-context fallback) |
| **D7** | Framework-independent feature controllers, state and actions with thin DOM bindings now; a React Native UI later. Headless logic and contracts stay independent of React, the DOM, the WebView and map SDKs. | Principle 9, [app-shell.md](app-shell.md#anatomy-of-a-feature-module) |
| **D8** | Feature controllers and views can be embedded independently of navigation (arrival board, route progress, tracker, search). | [app-shell.md](app-shell.md#anatomy-of-a-feature-module): embeddable controllers, with `Screen` as an adapter |
| **D9** | One active rider journey, which tracks all top viable candidate routes to the destination, not one chosen bus. Candidate watches share resources, are distinct from the trip and from boarding, and are ranked by relevance and catchability. | [active-journey.md](active-journey.md#candidate-watches-d9) |
| **D10** | Regional static packs, loaded and cached on demand, with an optional baked baseline or default region. Provider identity is independent of geography; cross-region routes and transfers are supported. | [data-services.md](data-services.md#static-data-regional-versioned-packs-d4-d5-d10) |

The requirements of the roadmap checklist, headless sessions and reusable contracts, N providers with third-provider conformance, and one location owner are folded into the same docs; their acceptance fixtures are listed in [testing-and-simulation.md](testing-and-simulation.md#acceptance-fixtures).

### Engineering choices

1. **State primitive: an in-house `Store<T>`** (about 60 lines with `derived` and `batch`), with no UI framework and no reactive library. It meets D7 directly, and a later React Native UI can subscribe to it as it is. The options compared are in [app-shell.md](app-shell.md#options-for-the-store).
2. **DOM tests: vitest on two environments.** Models and services run in Node; `ui/` controllers run on happy-dom through their `Deps` interface, as `main` already does (AGENTS.md). Browser flows cover the composed app.
3. **The e2e surface: a typed diagnostics API**, grown from `window.__tpbus.view`, which now covers the map half: camera, idle, projection, route scene, ride line, buses, signal data and themes. Navigation, follow and journey state are added as their owners move. Raw GL access stays only in flows marked GL-specific. It is local and dev-only, and separate from outbound observability.
4. **Splitting `TransitContext` into channels** follows D6: one protocol requirement and a hard cutover, with no whole-context fallback kept for older binaries. The TypeScript per-channel dirtiness comes first (Phase 3) and needs no protocol change; the wire split is decided on the measurements ([renderer contract §19](../renderer-contract.md)).
5. **The location boundary** ([active-journey.md](active-journey.md#location-the-boundary)) is agreed (owner, 2026-12-04). Each lease states its update frequency and whether it must run in the background. Only the native reminder runtime holds a background lease.

### Measurement (analytics and observability)

The owner's vendor decision is recorded in [analytics-and-observability.md](analytics-and-observability.md). This plan follows it:

- **Two ports, injected.** Feature controllers and headless session owners take only `Analytics` in their `Deps`. Runtime and subsystem owners take only `Observability`. Neither is a global, and neither is reached through a store.
- **The composition root wires them.** `src/app/bootstrap.ts` builds the `MeasurementContext` from trusted build inputs, applies the rollout policy, and picks a live adapter or the no-op port. It refreshes the context when the renderer changes. Development, tests, `?fixture`, `?replay=` and perf scenarios get the no-op ports unless explicit QA turns them on ([app-shell.md](app-shell.md#srcapp-the-composition-root)).
- **One emitter per event: the owner of the transition.** Each catalog event belongs to the module that commits the action, listed in [app-shell.md](app-shell.md#who-emits-each-product-event). The journey events follow the three lifecycles of D1 and D9 ([active-journey.md](active-journey.md#measurement-the-three-lifecycles-and-the-reminder)). A paint, a restore, a remount, a resume or a native echo is never a second event.
- **Hooks land with their owner, not in behaviour-only steps.** A migration step that moves code adds no hooks, so its test-gate checks stay comparable. Each hook comes in its own follow-up change, after the extraction that creates its owner, with tests that drive the owning transition and cover restore and resume ([migration-plan.md](migration-plan.md#rules-for-every-step)).
- **Every end and failure has a name.** End reasons, outcomes and causes are exhaustive and closed by `other`; each owner's own union maps onto them through a compiler-checked table, added with its extraction ([failure coverage](analytics-and-observability.md#failure-coverage)).
- **Production sends what the build is set up for.** The rollout policy (`measurement/rollout-policy.ts`) allows a signal when its vendor is configured in the build, unless the person turned sharing off; the [privacy release gate](../../../docs/privacy/release-gate.md) lists what must be done before shipping such a build.

### Still open

- **The parity questions the audit surfaced, under D3.** For each, the question is now whether the difference changes the semantics:
  - ~~Native draws no pill for the route's context stop, but GL JS does.~~ Settled in step 3.4i on native's behaviour: no context pill on either map, and the ride destination's pill on both.
  - The stale-bus thresholds disagree (60 s on the banner and the grey bus, 90 s in the north star and the estimator). D2 settles the ownership: one table in `core/freshness.ts`. The values themselves are tuned.
  - Signal gates differ by backend. Which signals are shown and tappable is essential information, so the gates must agree.
