# Decision: product analytics and observability are separate ports

Owner vendor decision. This record supplies the measurement boundary for the [architecture plan](README.md) (approved 2026-12-04) and the hotlist coordination. The plan adopts it: see its [Measurement](README.md#measurement-analytics-and-observability) section, the event owners in [app-shell.md](app-shell.md#who-emits-each-product-event), and the journey mapping in [active-journey.md](active-journey.md#measurement-the-three-lifecycles-and-the-reminder).

## Ownership and dependency direction

- **Product analytics** answers which actions people take. Feature controllers and headless session owners inject only `Analytics` from [`src/analytics`](../../src/analytics/index.ts). They emit after a semantic action commits, once per action or state transition. A paint, restore, retry, resume, or bridge echo is not a second action.
- **Observability** explains why a capability failed or took too long. Runtime and subsystem owners inject only `Observability` from [`src/observability`](../../src/observability/index.ts). Callers report named error codes, breadcrumbs, completed timings and bounded numeric summaries. The port accepts no exception message, stack, attribute bag or free-form label. The native crash handler remains native; a future vendor adapter owns stack/symbolication and native redaction.
- The app composition root (`src/app/bootstrap.ts`, chosen environment from `main.ts`) selects the independent ports and policies, builds the shared release context, and injects dependencies. Keep action and timing decisions in their owners. Neither port imports Capacitor, UI, an SDK, or the other port. Keep SDK imports in platform adapters and initialization. React Native and headless hosts can supply their own clock, policy, context and adapter. The dev-only diagnostics surface proposed earlier still serves local tests and debugging; it is separate from outbound observability.
- Use no-op ports where collection is unavailable or disabled. The foundation adds no app hooks or outbound traffic. Add hooks with the relevant controller extraction or in a follow-up so behavior-only refactors keep their existing test-gate checks. Tests at each hook should exercise the actual owning transition and cover restore/resume and rerender behavior.

## Context, privacy and delivery

`bundle_version` is the running bundle's `__APP_VERSION__`, including OTA. `app_version` and `app_build` are the installed binary's actual release metadata when available; an OTA bundle's source-tree `native-version.json` cannot report what binary is running. On web, omit the optional native fields. Read platform and environment in the host and use the selected renderer and negotiated protocol where applicable. Refresh the context when the renderer changes. Release metadata must come from trusted build inputs, never user text. The ports omit unknown fields and have no correlation ID. Any future session or opt-in support correlation needs its own privacy decision.

Analytics and diagnostics each get their own live allow decision (environment, consent/opt-out and any stable sampling cohort). A denied event is dropped, and consent is checked again before handing work to the adapter. The allow decision may be read more than once for an event, so it must not reroll a sample. Adapter failures cannot reject feature work. Each port allows at most 32 pending handoffs, drops overflow, and does not store, retry or flush events. Use SDK-native transport and batching; adapters must bound SDK buffers, stop and clear queued delivery on opt-out, and own timeouts. Sampling and limits must be independently configurable: a product funnel should sample consistently across its steps if sampling is needed; diagnostics can sample bounded windows/timings once per record at the adapter and rate-limit failure bursts. Neither port is a replacement for adapter-side payload inspection or SDK rate limits.

No GPS, route/stop/bus IDs or labels, itinerary, search text, URLs, credentials, or personal data. No autocapture, replay or automatic collection by default. Keep collection and SDK initialization off for development, tests, fixtures and performance scenarios outside explicit QA. Before any production activation, the privacy release gate covers consent controls, disclosure, retention and deletion rules, inspection of complete outbound payloads (including SDK defaults), and store declarations. Follow the [store and OTA release rules](../../../docs/release.md) for native dependencies and the OTA hold-back gate for incompatible bundle activation.

## Product catalog v1

Canonical names and values are in [`catalog.ts`](../../src/analytics/catalog.ts). Proposed hook owners below describe what follow-up instrumentation must count; owners for future capabilities do not emit until those capabilities exist.

| Event | Owner and committed action | Properties |
| --- | --- | --- |
| `app_opened` | App shell: first ready state once per cold app start or web document launch. Exclude internal reloads (including renderer fallback and OTA) when the host can distinguish them; never count a tab/screen resume as another launch. | — |
| `search_started` | Search: first meaningful input or keypad action in an attempt. Typing and switching modes within the same attempt do not restart it. | `mode` |
| `search_results_shown` | Search: first nonempty settled result in the attempt, only when the catalog is ready. Ignore debounce repeats and redraws. | `mode` |
| `search_no_results` | Search: first settled empty result in the attempt with a ready catalog and valid input. Can coexist with later successful results. | `mode` |
| `search_abandoned` | Search: attempt dismissed without choosing a visible hit, once per attempt. Route or stop selection is committed separately by its own owner. | `mode` |
| `search_unavailable` | Search: first input in an attempt while the catalog is not ready or failed, once per attempt. Without it, searches against a missing catalog are invisible (they are excluded from `search_no_results`). | `mode` |
| `stop_selected` | Stop selection: accepted user action selects a stop, excluding map previews, automatic defaults and restoration. | `source` |
| `route_selected` | Route selection: accepted user action opens a route, excluding context sync and restoration. | `source` |
| `bus_selected` | Bus selection: accepted user action inspects a bus; does not imply following or boarding. | `source` |
| `favorite_added` / `favorite_removed` | Favorites: membership changes, excluding no-op writes or startup hydration. | `kind` |
| `bus_watch_started` / `bus_watch_ended` | Watch owner: enter/leave an actual follow session; camera pause/resume does not end it. Reasons: `user`, `unavailable` (the bus went away), `replaced`, `failed` (the view could not continue), `other`. | `source` / `reason` |
| `arrival_tracking_started` / `arrival_tracking_ended` | Arrival tracking owner: start/end a wait session, even when it watches several candidate buses. Reasons as for `bus_watch_ended`. | `source` / `reason` |
| `journey_started` / `journey_ended` | Journey owner: transition into/out of an active rider trip. Tapping or following a bus, viewing a reminder, or starting arrival tracking does not start a trip. Reasons: `arrived`, `cancelled` (the rider ended it), `expired`, `unavailable` (the route went away), `missed` (the destination was passed), `failed`, `other`. | — / `reason` |
| `reminder_armed` | Reminder owner: accepted scheduling result, once per armed reminder, excluding failed requests. | — |
| `reminder_start_failed` | Reminder owner: a request to arm a reminder that was refused or failed, once per request. The cause is the bounded class of the `RideReason` (`settings` never occurs here: a failure to open the platform's settings is reported as the error `reminder_failed` / `settings`) (`permission`, `notification`, `location_off`, `destination`, `route_unsupported`, `service_data`, `tracking`, `conflict`, `interrupted`, `settings` (the platform could not open its settings), `platform`, `other`). | `cause` |
| `reminder_cancelled` | Reminder owner: committed user cancellation, in the app or from the notification's Stop action (native reports both as `cancelled`). | — |
| `reminder_ended` | Reminder owner: non-user terminal outcome, deduplicated across native and JS: `triggered`, `expired`, `missed` (the destination was passed), `failed` (its cause goes to `reminder_failed`), `other`. | `outcome` |
| `low_power_changed` | Settings: user commits a change to app Low Power Mode. Exclude hydration and automatic OS changes. | `setting` |
| `ui_stall` | Responsiveness ([`responsiveness.ts`](../../src/measurement/responsiveness.ts)): a 250 ms timer check in the visible page ran 200 ms or more late, so the WebView's main thread was blocked. At most five per page load. `duration` is bucketed (`200_500ms`, `500ms_1s`, `1s_plus`); `phase` is `startup` within 10 s of the page loading, else `running`. Native hangs go to Sentry instead. | `duration`, `phase` |
| `search_tap_unresponsive` | Responsiveness: a tap on the search box while search was not in use, which the page handled 300 ms or more after it happened (`late`), or after which search was still not in use 300 ms later (`no_focus`). A tap the page never received cannot be seen. | `symptom`, `phase` |

Every record carries `schema_version`. Add new events/optional fields without changing existing meanings. Use a new event name for incompatible semantics and bump the schema version when the wire shape changes incompatibly. Keep definitions and reporting queries versioned; never reuse a retired name. Use lowercase names with underscores, at most 40 characters, few flat parameters, and avoid reserved names/prefixes; see [Firebase event naming](https://firebase.google.com/docs/reference/android/com/google/firebase/analytics/FirebaseAnalytics.Event).

| Logical record | Launch mapping | Possible later mapping |
| --- | --- | --- |
| Product action | PostHog: explicit event name; flatten allowlisted event properties, release context and schema version. | Firebase Analytics: same custom name and dimensions where supported; preserve their semantics in reports. Keep `app_opened` separate from automatically collected `session_start`. |
| Named error / breadcrumb | Sentry: group stable error codes and attach approved breadcrumbs and release context. Native reports use the platform SDK. | Crashlytics: nonfatal code and approved logs/keys; revalidate grouping, native coverage and symbolication. |
| Timing / bounded metric | Sentry: map a timing to a span or distribution and a summary to a diagnostic metric using the provider's supported APIs. | Firebase Performance: supported traces and numeric metrics; reports/aggregations need revalidation, and some diagnostic metrics may not have a direct equivalent. |

Ship adapters independently. Review cost and usefulness after 3–6 months; Firebase adapters are deferred. Treat historical data, retention and attribution as provider-specific; an adapter swap does not migrate past reports or turn SDK-generated sessions into equivalent denominators.

## Instrumentation audit and first hooks

| Existing source | Incremental hook and reuse |
| --- | --- |
| [`perf.ts`](../../src/perf.ts): `tlog`, `timed`, stall/slow callback and render probes; [`app/bootstrap.ts`](../../src/app/bootstrap.ts): boot/map/data milestones, local boot errors and retry UI. | Reuse the existing monotonic boot-to-ready interval (running map plus applied stop index, before asynchronous OTA checks). Treat recovered retries and terminal failures separately. Keep console/debug logs local: `timed` can log arbitrary fields and error strings. |
| [Search controller](../../src/features/search/controller.ts) already owns debounce, result rendering, and input/keyboard dispatch; stop/route/follow flows still have action and restoration paths in `main.ts`. | Start with search attempt boundaries and accepted selection actions as owners stabilize. Time the settled search response and one stop action to the required visible result, excluding superseded work. Never instrument `render()` or track each keypress. |
| [`BridgeTrace`](../../src/renderers/bridge-trace.ts) provides dev/perf bridge timings; [`BridgeMeter`](../../src/renderers/bridge-meter.ts) and the [scale test](../../tests/renderer-scale.test.ts) count actual bytes/messages by channel. iOS and Android renderer controllers expose existing diagnostic counts; native probes measure decode/apply and frame windows. | Preserve the existing instrumentation and [perf harness](../../scripts/perf/README.md). Feed safe aggregates derived from the same counters and interval boundaries into sampled diagnostic windows; no second serialization/parse, raw bridge traces, per-frame summaries or new high-rate bridge calls. Keep JS serialization and native decode/apply intervals distinct. Compare overhead with the earlier device measurement. |
| Data worker and feed pollers own fetch, errors, staleness and visibility pacing. Native location and reminder code owns platform tracking; reminder controller reconciles snapshots. | Count feed outage transitions and reuse age from the existing feed state, without adding polling or logging URLs. Keep freshness policy with the feed owners during the provider and location extraction. Classify reminder bridge failures once at the operation boundary; avoid mirror events from snapshot replays or native echoes. |
| `visibilitychange` / `pagehide` already control polling and saving; [`dev-lifecycle.ts`](../../src/ui/dev-lifecycle.ts) keeps a dev-only WebView heartbeat. Native integration roots are iOS App/SceneDelegate and Android MainActivity. | Put lifecycle instrumentation in the shell; use an agreed host signal and guard JS/native overlap. A missing shutdown heartbeat is not evidence of a crash. Keep supported crash/hang capture native. |

### Failure coverage

The catalog and the observability port must be able to express every way a session ends and every class of failure, so that a whole class of failures cannot go unseen because it has no name. Three rules hold this in place:

1. **Exhaustive vocabularies, closed by `other`.** Every end reason (`bus_watch_ended`, `arrival_tracking_ended`, `journey_ended`), outcome (`reminder_ended`) and cause (`reminder_start_failed`, each error code) lists every end or failure its owner has, plus `other`. Each list's type is `OpenList` (`readonly [...string[], 'other']`), so a list without a trailing `other` does not compile, and a test checks that exactly the `reason`, `outcome` and `cause` fields are open-ended. A value this bundle does not know, such as a JS caller's typo, or a missing or non-string value, is counted as `other` instead of dropping the event. An unknown error code is reported as `unclassified` with cause `other`. The unknown value itself is never sent. One exception: a reminder *state* the bundle does not know is not counted as an end, since a newer binary's new state may be an active one. It is reported as `bridge_mismatch` / `reminder_state`, and `reminder_ended` follows when a known terminal state arrives.
2. **Compiler-checked mappings.** Each owner's own union is mapped onto the vocabulary by a `Record` over that union, in [`measurement/outcomes.ts`](../../src/measurement/outcomes.ts). A new state, reason or failure that nobody maps is a type error. Today this covers `RideState`, every `RideReason` (including the web-only service-order failures), the native plugins' rejection codes (`RideBridgeRejection`: `settings-unavailable`), `HomeLoadStatus`, `SceneRejectionReason` and the location failures (`NearbyFailure`; lint keeps `measurement/` from importing `ui/`, so `tests/outcomes.test.ts` checks that it equals the mapped union). An error cause type-checks only with its own code, even when the code is a union-typed variable.

   `measurement/` holds what both ports share (`causes.ts`, which imports nothing, the release context and delivery) and the owners' mapping tables (`outcomes.ts`). The tables import the ports' *types* only, so neither port depends on them; an owner may move its table next to itself once it is extracted, if lint allows that import.
3. **Product outcome, diagnostic cause.** Analytics records *that* a session ended or a request failed, with a coarse class where the product needs it. Observability records *why*, as a bounded cause on a named error code, and Sentry groups each code and cause on its own.

Observability error codes and their causes ([`observability/index.ts`](../../src/observability/index.ts)):

| Code | Causes | Owner |
| --- | --- | --- |
| `startup_failed` | `map`, `data`, `worker`, `storage` | the shell |
| `feed_unavailable` | `offline`, `timeout`, `http`, `rate_limited`, `payload`, `stale`, `clock` (the classes of [data-failure-scenarios.md](../data-failure-scenarios.md)) | feed sources and pollers |
| `static_data_failed` | `fetch`, `payload`, `version`, `storage` | the catalog and static packs |
| `storage_failed` | `corrupt`, `unrecognized`, `quota` | prefs (favourites, recents, settings) |
| `worker_failed` | `crashed`, `timeout` | the data worker host |
| `location_failed` | `denied`, `unavailable`, `timeout`, `unsupported`, `invalid` | the location service |
| `renderer_failed` | `context_lost`, `style`, `scene_rejected`, `native_unavailable`, `bridge`, `internal` | the renderer host and backends |
| `reminder_failed` | the reminder causes above | `ReminderSession` |
| `ota_failed` | `download`, `verify`, `activate`, `native_version` (a bundle held back because the binary's version cannot be read) | the OTA updater |
| `bridge_mismatch` | `reminder_state`, `reminder_reason`, `reminder_rejection` | the owner of a bridge, when the native binary sends a value this bundle's types do not list (OTA skew) |
| `unhandled_error` | `exception`, `rejection` | the shell's global handlers, which catch what no owner classified |
| `unclassified` | `other` (always) | an unknown code |

Every cause list ends in `other`. Not covered yet: the feed, OTA, follow-view, candidate-service and journey owners have no state union in code to map. Their vocabulary exists, and each gets its compiler-checked table with the extraction that creates it. Native crashes, hangs and ANRs stay with the native SDKs ([sentry.md](../sentry.md)). Nothing here installs a hook or a global handler: the `unhandled_error` handlers are wired with the shell.

Metrics accept only catalog names, finite nonnegative numbers and no extra labels. Current bounds are 4 MiB for sampled payload bytes, 60,000/minute for renderer updates or feed failures, and one day for feed age; timings saturate at 10 minutes. Values are rounded and saturated, so a top-bin value means “at least this much.” Owners aggregate high-frequency signals locally and report only bounded samples/windows. Clocks are injected and monotonic; elapsed timing preserves the original result or error.
