# Documentation index

Living docs are kept in step with the code: change them in the same commit as the behaviour they describe.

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
| [Telemetry privacy and release gate](privacy/release-gate.md) | Living: staged rollout proposal, disclosure inventory and production evidence checklist |
| [launch-load-reliability.md](launch-load-reliability.md) | Living: feed and tile load, cadence, provider terms, costs at launch scale, monitoring and runbook (#18) |

## Subsystems (app/docs)

| Doc | Status |
| --- | --- |
| [architecture/](../app/docs/architecture/README.md) | **Approved (2026-12-04):** target modules and contracts for the `main.ts` split and `AppMap` retirement: app shell and router, data ports and services, map presentation and camera director, Active Journey, testing and simulation in isolation, and a phased migration plan |
| [Analytics and observability](../app/docs/architecture/analytics-and-observability.md) | Living: separate ports, product catalog, privacy and release context, instrumentation audit and vendor migration |
| [PostHog product analytics](../app/docs/posthog.md) | Living: isolated adapter, QA setup, reporting definitions and spending guardrails |
| [Sentry diagnostics](../app/docs/sentry.md) | Living: isolated SDK adapter, native validation plan, symbolication and reporting |
| [renderer-contract.md](../app/docs/renderer-contract.md) | Living (API v1 ratified 2026-11-30): typed cross-renderer contract (`TPBusRenderer`), ownership boundaries, fleet/location/camera specs, release gates, and the North Star that the renderer owns static transit data (§17–§18) |
| [renderer-channel-audit.md](../app/docs/renderer-channel-audit.md) | Living: each renderer bridge channel's cardinality, cadence and invalidation, and the per-interaction byte budget `tests/renderer-budget.test.ts` enforces |
| [data-failure-scenarios.md](../app/docs/data-failure-scenarios.md) | Living: ETA and static-data failure scenarios (offline, timeouts, bad payloads, partial city failure, clocks, navigation races, worker failure), what the app does and says, the tests that prove it, and the device QA record |
| [bus-follow-view-design.md](../app/docs/bus-follow-view-design.md) | **Superseded (3D chase removed):** original follow-a-bus 3D view notes; replaced by [product-north-star.md](product-north-star.md), [smart-follow-design.md](../app/docs/smart-follow-design.md), and [renderer-contract.md](../app/docs/renderer-contract.md) |
| [motion.md](../app/docs/motion.md) | Living: the motion system: duration and curve tokens, the sheet spring, camera durations, per-surface enter/exit, reduced motion |
| [stop-sheet-peek-design.md](../app/docs/stop-sheet-peek-design.md) | Living: stop view has no peek of its own; below mid it closes into the zero-state sheet with that side as card 0 and the sheet ranked around it until ◎ |
| [stop-section-state.md](../app/docs/stop-section-state.md) | Living (step 3 precondition): the `main.ts` state the stop view owns vs only reads, what else sits in its range, and the flows that gate its extraction |
| [smart-follow-design.md](../app/docs/smart-follow-design.md) | Living: fixed 3D and low-power 2D scenes when following a bus (sole follow model; renderer-local framing and bounded zoom precedence in [renderer-contract.md](../app/docs/renderer-contract.md)) |
| [low-power-ride-design.md](../app/docs/low-power-ride-design.md) | Living (partially superseded): low-power follow profile; see [product-north-star.md](product-north-star.md) and [renderer-contract.md](../app/docs/renderer-contract.md) for app-wide Low Power Mode and removal of uncertainty UI |
| [ride-reminder-design.md](../app/docs/ride-reminder-design.md) | Living: get-off reminder snapshot, matcher, native bridge contract and device release gates (`LocationService` extraction planned in [renderer-contract.md](../app/docs/renderer-contract.md)) |
| [ride-section-state.md](../app/docs/ride-section-state.md) | Living: the `main.ts` state the ride section (follow-a-bus, search while riding, route sheet) owns vs only reads, for step 2; the location boundary is the location owner's to agree |
| [route-geometry.md](../app/docs/route-geometry.md) | Method for GPS-learned route shapes (observatory) |
| [../app/scripts/perf/README.md](../app/scripts/perf/README.md) | Performance harness guide |
| [native-map-spike.md](../app/docs/native-map-spike.md) | Current iOS MapLibre Native (`AppMap`) handoff and historical spike measurements; architectural direction superseded by [renderer-contract.md](../app/docs/renderer-contract.md) |

