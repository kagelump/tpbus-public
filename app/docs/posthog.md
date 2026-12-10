# PostHog product analytics

The adapter sends the search controller's events from three places: a local browser fixture (QA project, explicit permission for the current page), the [native QA build](#native-qa-build) (QA project, off until the tester turns it on) and a [release build](#release-builds) set up with a production project (on unless the person turns **Share usage and diagnostics** off). A build set up with no project sends nothing. The [event catalog](architecture/analytics-and-observability.md#product-catalog-v1) defines what controllers may send.

Use the documented [PostHog Capture API](https://posthog.com/docs/product-analytics/capture-events) directly from the adapter. The PostHog browser SDK evaluated (1.457.5) maintains an automatic retry queue without a supported way to discard pending event retries on withdrawal. Direct capture gives this small catalog a fully inspectable request with no SDK enrichment, background work, retries, offline queue, or native dependency. Reevaluate the SDK after an opt-out and queue audit; a React Native host can reuse the port and use a separate transport if needed.

## QA setup and expected payload

1. Create an isolated QA project in the chosen PostHog region. Use its public project token only in the local harness. Never supply production project or personal API tokens to the client. Keep SDK/autocapture and replay absent; disable project GeoIP transformations and enable [IP discard](https://posthog.com/docs/privacy/data-storage). IP is still visible to the network endpoint.
2. For the browser check, create an ignored `app/.env.development.local` with `VITE_POSTHOG_QA_REGION=us` (or `eu`) and `VITE_POSTHOG_QA_PROJECT_TOKEN` set to the isolated project's public capture token. From `app/` run `npm run dev -- --host 127.0.0.1` and open `http://127.0.0.1:5180/?fixture`. In that page's browser console run `window.__tpbus.postHogSearchQa.start()` before searching in the fixture. Opening the page alone sends nothing. Search once for `信義敦化` and once for `QA-no-such-stop`; check the Capture API request or the QA project's live events. Use `window.__tpbus.postHogSearchQa.stop()` to withdraw or end the session. It aborts in-flight requests, drops the in-memory ID, and stops future sends; leaving the page also stops the session. Requests already received by PostHog cannot be recalled. These console controls are unavailable outside a local Vite dev fixture, including native and stock builds; for the installed app use the [native QA build](#native-qa-build).
3. Inspect the complete request, including headers, from web Chromium, an iOS build and an Android build. Verify the token lands in the isolated project and that accepted records contain the active bundle version, actual native build where available, platform/environment and allowlisted properties. Verify zero events under cold boot disabled, revoked access, offline reconnect, SDK/vendor failure and app resume. Confirm PostHog drops IP and GeoIP data server side.
4. Use the same fixture and interaction sequence as the earlier device measurement on the same devices. Compare cold launch, search/keypad latency, CPU, memory, and network bytes across disabled/enabled runs. The tests verify the request shape, bounds and cancellation locally; device intake and performance have not been verified.

The adapter sends at most two concurrent requests and 100 attempts per QA session; each times out after five seconds. It drops overflow and network failures. The browser fixture session gets a random in-memory ID for grouping its own events, with no cross-session linkage. The native QA build uses the installation ID instead (below), as a release would under the switch the privacy release gate approves. The Capture API's average HTTP bytes per action and server-side volume still need measurement.

## Native QA build

For device evidence, a separate test bundle sends the same search events from the installed iOS or Android app, and synthetic Sentry diagnostics (see [Sentry](sentry.md)). It is the web bundle built with `--mode telemetry-qa` ([app/telemetry-qa.ts](../src/app/telemetry-qa.ts)). In a production-mode build (every store and OTA build) the same module sends to PostHog only when the build names a production project ([release builds](#release-builds)); the WebView Sentry session and the QA controls in About are QA-only.

1. Put the isolated projects' values in an ignored `app/.env.telemetry-qa.local`: `VITE_POSTHOG_QA_REGION`, `VITE_POSTHOG_QA_PROJECT_TOKEN` and `VITE_SENTRY_QA_DSN`. Only `--mode telemetry-qa` reads that file.
2. From `app/`: `npm run build:telemetry-qa`, then `npx cap sync ios` (or `android`) with a UTF-8 locale, and install a **Debug** build on the device. The Debug build has the store bundle id, so it replaces an installed store copy.
3. Open **⋯ → About**. **Privacy → Share usage and diagnostics** is the same single switch a release has ([measurement/sharing.ts](../src/measurement/sharing.ts)); in this build it starts off and turns both QA projects on and off together. The choice is saved, so it survives a relaunch. The **Telemetry QA build** section shows each project's state and has *Send test error* / *Send test timing*. Turning the switch off stops both sessions synchronously and aborts in-flight requests. Events carry the installation ID ([installation-identity.md](installation-identity.md)) as PostHog's `distinct_id` and Sentry's `user.id`, so both projects show the same ID; resetting the ID ends both sessions and starts new ones under the new ID.
4. Inspect the WebView's requests with Safari Web Inspector (iOS, Debug builds are inspectable) or `chrome://inspect` (Android), and the QA projects' live events. Cover cold start with the switch off, switching on and off, withdrawal during a send, an ID reset, offline (requests are dropped, not queued) and relaunch.
5. Afterwards restore the shipped bundle: `npm run build && npx cap sync`. Never archive or publish from a QA sync.

This covers the WebView's JavaScript transport only. Native crash, hang and ANR capture do not exist yet.

## Release builds

A production-mode build sends the search events to the PostHog project named by `VITE_POSTHOG_REGION` (`us` or `eu`) and `VITE_POSTHOG_PROJECT_TOKEN` (the project's public `phc_` capture token) in the build's environment. Both values ship in the app bundle; never use a personal API key. Without them, or on the web, nothing is sent and the switch is not shown for usage data.

There is no separate approval list: the [rollout policy](../src/measurement/rollout-policy.ts) allows a signal whenever the build is set up for it, unless the person turned **Share usage and diagnostics** off. No saved choice counts as on; an unreadable or out-of-date choice counts as off. Turning it off stops the session synchronously and aborts in-flight requests, as in the QA build. Feedback linkage (the installation ID on a report) and native crash reporting follow the same switch.

Every event carries `bundle_version`, the running web bundle, and, from the native shell, `app_version` and `app_build`: the installed store binary. Telemetry starts only once the shell has reported them. An OTA install shows as a `bundle_version` newer than its `app_version`, so `bundle_version` splits events by OTA bundle and `app_build` by store build. Events from 1.2.0 (1020001) and earlier carry `bundle_version` only.

Before shipping a build set up for PostHog, finish the project settings below and the open items in the [privacy release gate](../../docs/privacy/release-gate.md): the published privacy policy, the App Privacy and Data safety answers, and distribution limited to Taiwan.

## Project setup (2026-12-07)

The free plan allows one project, so the existing US-region project (`Default project`, ID 789012) is the production project, and QA builds send to it too with `environment: beta`. Set with `hog` on 2026-12-07: IP anonymization on; autocapture, exception autocapture, web vitals, console logs, dead clicks, heatmaps, performance capture, surveys and session recording off; the GeoIP transformation disabled. Every event also sends `$process_person_profile: false` and `$geoip_disable: true`. Events retention should be **3 months**, the shortest period that still covers the pilot reports and the period the privacy policy states. Set it in the PostHog web app (project settings → data retention): `hog`'s retention tool was unavailable. Free allocation: 1,000,000 events a month, with no payment method, so going over drops events and costs nothing.

## Initial reporting definitions

Filter by environment, schema version, and reporting date. PostHog's free plan allows one project, so QA and production share it (below); always filter on `environment`, which is `beta` for QA events. Use the catalog's event properties only. Observation windows below are analysis windows, not retention commitments.

| Report | Definition |
| --- | --- |
| Search result funnel | Within one session, count distinct IDs with `search_started` followed by `search_results_shown` within five minutes, divided by distinct IDs with `search_started`. This is a session-level estimate; multiple attempts can mix. Segment by starting input mode. |
| Search failures | Report the share of search sessions with `search_no_results`, and separately `search_abandoned`, over sessions with `search_started`. The groups can overlap. Queries before the catalog loaded are `search_unavailable`; report them separately. |
| Feature adoption | Sessions with at least one accepted watch start, favorite add, or reminder arm, divided by sessions with `app_opened` for the same scope. Show each feature separately and exclude features without owner hooks. |
| Release breakdown | Attach platform, actual app build (when known), renderer and bundle version; missing native fields stay unknown. Show event counts and eligible-session counts. |
| Retention | Deferred: the anonymous ID resets between runs, so return visits and cross-release retention cannot be estimated. Adding a durable ID would require a separate product and privacy decision. |

Create these reports after representative device intake and controller hooks exist, rather than counting synthetic results as usage. For agent access, issue a scoped read-only project credential only to the approved operator or secret store; keep it out of builds, docs and chat. [Batch exports](https://posthog.com/docs/cdp/batch-exports) can keep a copy of the normalized event envelope if approved; a migration cannot carry over comparable retention when the identity model changes.

Before allowing production traffic: verify billing limits and configure a product analytics limit in [PostHog billing](https://posthog.com/docs/billing), confirm the vendor's actual behavior at the limit, and configure volume/cost alerts. Estimate monthly intake as eligible launches × measured events per launch plus feature usage, check against the budget, and keep a shutoff for this vendor. After 3–6 months compare total cost, actionable reports, coverage and portability; reconsider Firebase as described in the architecture decision. The search controller owns its attempt events behind an injected port. The local fixture forwards only those search events; stock builds use the no-op port. The other feature owners, vendor project, and production approval remain separate.

Owner confirmed on 2026-12-09 that the project settings (3-month retention, the billing limit and alerts, IP discard) and the store disclosures are in place.
