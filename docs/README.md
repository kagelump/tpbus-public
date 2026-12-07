# Documentation index

Living docs are kept in step with the code: change them in the same commit as the behaviour they describe. Anything in archive/ is a dated snapshot.

## Start here

| Doc | For |
| --- | --- |
| [product-north-star.md](product-north-star.md) | **Canonical product north star**: hero CUJs, product requirements, open UX workshops, superseded complexity |
| [README.md](../README.md) | What the project is, repository map |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Setup, workflow, presubmit/postsubmit, test suites |
| [AGENTS.md](../AGENTS.md) | Rules and commands for coding agents (canonical; no tool-specific copies) |
| [app/README.md](../app/README.md) | The app: current features, architecture, data sources, data pipelines, known gaps |
| [app/DESIGN.md](../app/DESIGN.md) | Current implementation data contracts, freshness rules, navigation model |

## Shipping

| Doc | For |
| --- | --- |
| [release.md](release.md) | Versioning, store and OTA releases |
| store-todo.md | What is left around store submission |
| [Telemetry privacy and release gate](privacy/release-gate.md) | Living (#432): staged rollout proposal, disclosure inventory and production evidence checklist |
| Support reporting | Living (#409/#439): Cloudflare services, LINE, GitHub shadow triage, App Check and owner setup |
| [launch-load-reliability.md](launch-load-reliability.md) | Living: feed and tile load, cadence, provider terms, costs at launch scale, monitoring and runbook (#18) |
| design/logo/README.md | App icon and how to regenerate it |
| ../store/README.md | Store graphics and screenshots |
| ../site/README.md, ../proxy/README.md | Static site and New Taipei proxy on `tpbus.hinoka.org` (the OTA Worker is in `../ota/`; the `/watch/*` spike Worker in ../watch/README.md; the web app at `/app/` in ../web/README.md) |

## Subsystems (app/docs)

| Doc | Status |
| --- | --- |
| [architecture/](../app/docs/architecture/README.md) | **Approved (2026-12-04):** target modules and contracts for the `main.ts` split (#333) and `AppMap` retirement (#241): app shell and router, data ports and services, map presentation and camera director, Active Journey, testing and simulation in isolation, and a phased migration plan |
| [Analytics and observability](../app/docs/architecture/analytics-and-observability.md) | Living (#428): separate ports, product catalog, privacy and release context, instrumentation audit and vendor migration |
| [PostHog product analytics](../app/docs/posthog.md) | Living (#429): isolated adapter, QA setup, reporting definitions and spending guardrails |
| [Sentry diagnostics](../app/docs/sentry.md) | Living (#430): isolated SDK adapter, native validation plan, symbolication and reporting |
| [renderer-contract.md](../app/docs/renderer-contract.md) | Living (API v1 ratified 2026-11-30): typed cross-renderer contract (`TPBusRenderer`), ownership boundaries, fleet/location/camera specs, release gates, and the North Star that the renderer owns static transit data (§17–§18) |
| [data-failure-scenarios.md](../app/docs/data-failure-scenarios.md) | Living: ETA and static-data failure scenarios (offline, timeouts, bad payloads, partial city failure, clocks, navigation races, worker failure), what the app does and says, the tests that prove it, and the device QA record |
| bus-predictor.md | Living: design of the bus position predictor (`src/core/predictor/`) |
| signal-heads-design.md | Living (shipped TSDM v1; simplified binary display and debug-only signal taps in [product-north-star.md](product-north-star.md) and [renderer-contract.md](../app/docs/renderer-contract.md)) |
| [bus-follow-view-design.md](../app/docs/bus-follow-view-design.md) | **Superseded (3D chase removed):** original follow-a-bus 3D view notes; replaced by [product-north-star.md](product-north-star.md), [smart-follow-design.md](../app/docs/smart-follow-design.md), and [renderer-contract.md](../app/docs/renderer-contract.md) |
| [stop-sheet-peek-design.md](../app/docs/stop-sheet-peek-design.md) | Living: stop view has no peek of its own; below mid it closes into the zero-state sheet with that side as card 0 and the sheet ranked around it until ◎ |
| [stop-section-state.md](../app/docs/stop-section-state.md) | Living (#333 step 3 precondition, #385): the `main.ts` state the stop view owns vs only reads, what else sits in its range, and the flows that gate its extraction |
| [smart-follow-design.md](../app/docs/smart-follow-design.md) | Living: fixed 3D and low-power 2D scenes when following a bus (sole follow model; renderer-local framing and bounded zoom precedence in [renderer-contract.md](../app/docs/renderer-contract.md)) |
| [low-power-ride-design.md](../app/docs/low-power-ride-design.md) | Living (partially superseded): low-power follow profile; see [product-north-star.md](product-north-star.md) and [renderer-contract.md](../app/docs/renderer-contract.md) for app-wide Low Power Mode and removal of uncertainty UI |
| [ride-reminder-design.md](../app/docs/ride-reminder-design.md) | Living: get-off reminder snapshot, matcher, native bridge contract and device release gates (`LocationService` extraction planned in [renderer-contract.md](../app/docs/renderer-contract.md)) |
| [ride-section-state.md](../app/docs/ride-section-state.md) | Living: the `main.ts` state the ride section (follow-a-bus, search while riding, route sheet) owns vs only reads, for #333 step 2; the location boundary is #375's to agree |
| signal-direction-model.md | Living: the per-direction signal model and how `signal-direction.json` is built |
| official-signal-data.md | Living: what Taipei's published signal data contains |
| signal-state.md, signal-state-official.md, signal-state-eval.md | Method specs and evaluation for the older two-axis signal bundle (`signal-state.json`); cited by the pipeline scripts |
| [route-geometry.md](../app/docs/route-geometry.md) | Method for GPS-learned route shapes (observatory) |
| bus-simulator-gonogo.md, bus-simulator-env-priors.md, bus-simulator-tsdm.md | Research reports (bus simulator, not shipped); the last adds the per-direction signal model |
| [../app/scripts/perf/README.md](../app/scripts/perf/README.md) | Performance harness guide |
| [native-map-spike.md](../app/docs/native-map-spike.md) | Current iOS MapLibre Native (`AppMap`) handoff and historical spike measurements; architectural direction superseded by [renderer-contract.md](../app/docs/renderer-contract.md) |
| ../app/research/simulation/README.md | Bus simulator research code |
| ../app/research/native-map-bound/README.md | Bare MapLibre Native app bounding a native map's CPU gain (native map spike, stage 2) |

## Data and research

| Doc | For |
| --- | --- |
| ../observatory/README.md, ../observatory/DESIGN.md | Feed collector, archive and analysis |
| ../app/data/official-taipei/README.md | Archive of Taipei's published signal data |
| ../app/data/official-phase-diagrams/README.md | Phase-diagram transcriptions and the reading guides |
| ../app/tests/fixtures/bus-eval/README.md | The predictor evaluation dataset |
| ../research/osm-taipei/README.md | OSM road-geometry coverage in Taipei |
| ../prototype/app/README.md | Historical early stop-view prototype (superseded by [product-north-star.md](product-north-star.md)) |

## Archive

archive/README.md: spikes, handoffs, reviews and investigations that are no longer maintained.
