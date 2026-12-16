# Contributing

How to get from a fresh clone to a tested commit. Agents: [AGENTS.md](AGENTS.md) has the same rules in short form.

## 1. Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js + npm | 22 or newer | everything |
| Python | 3.12 or newer | optional: `ruff` for any Python you add (presubmit skips it without one) |
| [uv](https://docs.astral.sh/uv/) | any | optional; `npm run setup` uses it when present, else `python3 -m venv` (`python` on Windows) + pip |
| Chromium | any recent | browser flows (`npm run e2e`) and perf scripts; Playwright's cached build or `$CHROME`; on macOS with neither, `e2e/run.mjs` uses the installed Google Chrome |
| Xcode 26 / Android Studio | | native builds and store releases ([docs/release.md](docs/release.md)); presubmit's native test steps use them when present (Android Studio supplies the JDK 21 the Android build needs) and skip them otherwise |
| `osmium-tool` | | only to rebuild the OSM-derived street data |

## 2. Set up

```bash
npm run setup              # npm ci in . and app; creates .venv from requirements-dev.txt; sets blame.ignoreRevsFile
npm run setup -- --hook    # optional: also run presubmit automatically on every `git commit`
```

Re-run it after pulling changes to any `package-lock.json` or `requirements-dev.txt`; `npm run setup -- --reuse` then reinstalls only the packages whose lockfile changed.

## 3. Run the app

```bash
cd app
npm run dev                # http://localhost:5180
```

- `?fixture` uses bundled, simulated data and asks no host but the page's own (labelled SIMULATED in the UI): bus GPS and stop events read the empty feeds in `app/fixtures/blobbus` and `ntpcbus`, and the map shows its style without OpenFreeMap tiles or glyphs, so it is blank apart from the transit layers. `?fixture&tiles` keeps the live base map (tiles and glyphs) for the flows that test it. The `smoke` flow resolves no other host and fails if the page or a frame asks for one. Use it for offline work and for anything you want to be repeatable. It works on the dev server and in the test builds that carry `app/fixtures/` (`VITE_NATIVE_E2E`, `VITE_PERF_SCENARIO`, or `VITE_FIXTURES=1`, which the `npm run perf` harnesses need); store, OTA and web builds leave the fixtures out and ignore `?fixture` (`vite.config.ts`, `__FIXTURES__`).
- `?replay=<name>&speed=<n>` runs the real UI on a recorded session (`app/fixtures/sessions/<name>.tpsession.json.gz`, git-ignored): the data core runs in the page on the session's feeds, the page's clock (`Date` and timers, not frames) starts at the session's start and runs at ×`speed` (0.1–100, default 1), and every ETA is labelled simulated. `?replay=journey` needs no file: it is the Active Journey scenario built in the page (`app/src/sim/journey-scenario.ts`), and with `&ridesim` its device track rides the simulated get-off reminder. `?record` reads the live feeds and records every download; save it from ⋯ → Settings → Developer options → Save session. Both are dev and test builds only, like `?fixture` (`app/src/app/dev-data.ts`, [app/fixtures/README.md](app/fixtures/README.md)).
- Without it the app reads live feeds. Map tiles come from OpenFreeMap (also with `?fixture&tiles`), so that map is blank offline.
- Dev builds add Developer options to ⋯ → Settings: live presentation tuning, debug map overlays and the perf A/B flags (applied on reload). They also expose `window.__tpbus` for scripting. Release builds include neither unless built with `VITE_DEBUG=1`.
- On a phone: `npm run build && npx cap sync ios && npx cap open ios` (or `android`).
- A phone running against the dev server (live reload) does not reload on its own: after a saved edit, or on returning from the background (iOS drops the dev-server connection of a suspended app), it shows a "↻ Refresh" button instead. Its console output appears in the `npm run dev` terminal, including a warning when a page replaced one that never unloaded (iOS killed the web view's process, usually for memory, or killed the app in the background).

## 4. Make a change

1. Branch from `main`.
2. Put logic in `app/src/core/` (pure, unit-tested) or a pure renderer in `app/src/ui/`; keep the app root (`app/src/app/bootstrap.ts`) to wiring. See [app/README.md](app/README.md#architecture) for the module layout.
3. Add or update tests next to the change (see the table below).
4. Update the docs that describe the behaviour ([docs/product-north-star.md](docs/product-north-star.md), `app/README.md`, `app/DESIGN.md` or a living doc in [docs/README.md](docs/README.md)).
5. Run **presubmit** and fix anything it reports.
6. Commit. Open a pull request against `main`.

## 5. Presubmit and postsubmit


**Presubmit: before every commit.** About a minute; all steps run and a summary lists failures.

```bash
npm run presubmit                  # everything
npm run presubmit -- vitest        # only steps whose name contains "vitest"
npm run presubmit -- --list
npm run presubmit -- --skip=swift,android   # all but the steps whose name contains one of the words
```

| Step | What it runs |
| --- | --- |
| format (prettier), format (ruff) | formatting check; fix with `npm run format` and `.venv/bin/ruff format .` |
| lint (eslint), lint (ruff) | lint; many issues fix with `npm run lint:fix` / `.venv/bin/ruff check --fix .` |
| doc links | relative links in living Markdown docs resolve (`scripts/check-doc-links.mjs`) |
| typecheck (app) | `tsc --noEmit` over `src` and `tests`; and `src` again on the reference predictor (`tsconfig.reference.json`) |
| vitest (app) | ~800 app unit tests |
| perf scripts (app) | unit tests of the perf harness |
| versions (app) | `package.json`, lockfile, native version files agree |
| swift (BusOverlay) | `swift test` for the Swift package the iOS renderer links (`app/native/BusOverlay`) |
| swift (app tests) | the iOS app's plain Swift test programs in `app/tests/native/` (`scripts/native-swift-tests.mjs`) |
| android unit tests | `./gradlew testDebugUnitTest` (JVM tests in `app/android/app/src/test/`) with a JDK 21 |


**Postsubmit** runs everything presubmit does plus the build and browser flows; check that it is green before cutting a release. It runs presubmit, then a production build (`vite build`) and the browser flows in `app/e2e/`. Locally, run only the flows that cover what you changed (names from `app/e2e/run.mjs`; its comments say what each covers), for example before merging a change to map or sheet behaviour. All flows take several minutes.

```bash
npm run postsubmit -- --flows=style-rebuild,camera-settle   # only the flows that cover a change
npm run postsubmit -- --flows=none                                 # a change no flow covers
npm run postsubmit                                                 # every flow (what CI runs on each pull request)
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) splits the same way. On a pull request it runs the Linux presubmit (without the native steps), a secret scan and every browser flow in six shards, gated by `ci-ok`, the one required check. After each push to `main` it also runs the native jobs: the Android JVM tests and Swift on macOS, gated by `postsubmit-ok`. To run those on a branch before merging, use `gh workflow run ci.yml --ref <branch>`. The device flows (`ios-sim`, `android-emu`) run only on `main` and by hand.

A nightly workflow ([.github/workflows/nightly.yml](.github/workflows/nightly.yml), 03:00 Taipei, and by hand) runs what is too slow or too noisy for a pull request: launch timing at 4x CPU slowdown against `app/scripts/perf/launch-budget.json` and the last week's nights (`app/scripts/perf/nightly-trend.mjs`; a metric fails only when it is bad two nights running), and every browser flow three times with no retries (`app/e2e/flake-report.mjs`: flaky flows are listed, a flow failing every run fails the night). A failing night opens or updates the issue "Nightly checks failing"; the next green night closes it. The split is deliberate: pull requests get checks that count (events delivered, work per task, rebuilds) and cannot flake, plus the loose `long-task-guard` flow (no task over 600 ms); budgets in milliseconds live in the nightly run.

If CI fails on `main`, fixing it comes before new feature work.

## 6. Test suites

| Suite | Location | Run one file |
| --- | --- | --- |
| App unit tests (vitest) | `app/tests/*.test.ts` | `cd app && npx vitest run tests/nearby.test.ts` |
| Browser flows | `app/e2e/*.mjs`, runner `app/e2e/run.mjs` | `cd app && npm run e2e -- smoke` |
| Native app flows (iOS Simulator, Android emulator; Maestro, not in presubmit; the public `ios-sim` workflow runs the fixture iOS flows on pushes to main, outside ci-ok) | `app/native-e2e/flows/*.yaml`, runner `app/native-e2e/run.mjs`, see [its README](app/native-e2e/README.md) | `cd app && npm run native-e2e -- --platform ios --flows launch` |
| BusOverlay (Swift) | `app/native/BusOverlay/Tests/` | `cd app/native/BusOverlay && swift test --filter StopLODTests` |
| iOS app Swift programs | `app/tests/native/*.swift` (each names its sources on its `// Run with swiftc` line) | `cd app && node scripts/native-swift-tests.mjs` |
| Android JVM tests | `app/android/app/src/test/` | `cd app/android && ./gradlew testDebugUnitTest --tests '*FleetStoreTest'` (with `JAVA_HOME` at a JDK 21) |
| Perf harness | `app/scripts/perf/*.test.mjs` | `cd app && npm run test:perf` |
| Performance measurements (manual) | `app/scripts/perf*.mjs` | see [app/scripts/perf/README.md](app/scripts/perf/README.md) |

Test conventions:

- Vitest tests are named after the module they cover (`src/core/route-map.ts` → `tests/route-map.test.ts`) and run in Node. A test that needs the DOM starts with `// @vitest-environment happy-dom` and drives the module through its `Deps` interface, as `tests/search-controller.test.ts` does for `ui/search-controller.ts`; code that needs the map is tested through its pure parts, or in an e2e flow.
- Shared fixtures: `app/fixtures/` (feed samples, also used by `?fixture`) and `app/tests/fixtures/`.
- Native wire contract: `app/tests/fixtures/renderer/wire-contract/` holds the exact payloads `NativeRendererClient` sends to a native renderer (built in `tests/fixtures/renderer/wire-contract-fixtures.ts`), beside the value snapshots in `tests/fixtures/renderer/wire/` (`renderer-wire-fixtures.test.ts`). `tests/renderer-wire-contract.test.ts` keeps them equal to the encoder; `WireContractTests.swift` (BusOverlay) and `RendererWireContractTest.kt` decode the same files and fail on a key their decoder does not read, unless their `ignored` list gives the reason, and check that each refuses the payloads in the manifest marked `reject`. After an intended payload change, run `UPDATE_WIRE_CONTRACT=1 npx vitest run tests/renderer-wire-contract.test.ts` in `app/` and then make both native decoders pass. `manifest.json` lists each payload's bytes and parts.
- Browser flows run against the dev server with `?fixture` where possible and assert with `node:assert`. Add a flow to `FLOWS` in `app/e2e/run.mjs` to include it in postsubmit. Screenshots go to `app/e2e/out/` (git-ignored). The runner fails a flow that runs longer than 10 minutes (`E2E_FLOW_TIMEOUT_S` overrides it) and stops its browser, so a hung page cannot stall the run. It also fails a flow that otherwise passed if any of its pages threw an uncaught error or left a promise rejection unhandled (`app/e2e/error-guard-hook.mjs`, loaded into every flow); an error a flow provokes on purpose goes in `app/e2e/page-errors-allowed.mjs` with the reason.
- A flow that checks product behaviour reaches the map through `window.__tpbus.view` (`app/src/ui/view-hook.ts`: camera, idle, projection, the route scene and ride line the app asked for, the buses, the signal data and the basemap themes), not the map host's own objects (`window.__tpbus.adapter` went with MapAdapter in step 3.7); a GL-specific check marks itself and reads the GL JS backend through `view.gl` and `window.__tpbus.diagnostics.gl()`. Navigation, stop, route, home and ride state, and the open/back/close actions, come from the typed `window.__tpbus.diagnostics` (`app/src/app/diagnostics.ts`); new flows use it rather than the old keys. Checks of how GL JS draws something go through `view.gl` by layer id, and say so. The comment above `FLOWS` in `app/e2e/run.mjs` lists which flows are which.

Coverage (not a gate; use it before and after a refactor step to see what a change left untested):

```bash
cd app
npm run coverage                       # unit tests: coverage/ (index.html, coverage-final.json), text summary in the terminal
npm run e2e:coverage -- smoke,ride     # browser flows: which app lines each flow ran, unioned with the unit run above if present;
                                       # tables in e2e/out/coverage/, including the app root by section
```

The browser-flow numbers say what *ran* during a flow, not what a flow checked. They cannot see the data worker, and the flows run GL JS, not the native renderer.

## 7. Style

- Formatting is automatic (Prettier and Ruff). Do not hand-format, and do not mix formatting changes into a functional commit.
- ESLint and Ruff configs are at the root (`eslint.config.js`, `pyproject.toml`). If a rule is wrong for this codebase, change the config with a comment explaining why; avoid scattered disable comments.
- Comments explain *why*. Module headers say what the module is for; many modules start with a one-paragraph comment, so keep that up when adding one.
- `git blame` skips the bulk reformat commits once `blame.ignoreRevsFile` is set (done by `npm run setup`; the list is in `.git-blame-ignore-revs`).

## 8. Data, releases and services

- **Rebuilding shipped data** (seed index, route shapes, street data, signals): [app/README.md § Data pipelines](app/README.md#data-pipelines).
- **Releases:** [docs/release.md](docs/release.md) (official releases are cut by the maintainers; OTA is off in your builds).

## 9. Docs

[docs/README.md](docs/README.md) lists the living docs. Rules:

- One living doc per topic. Update it in the same commit as the behaviour change.
- Investigation write-ups, reviews and handoffs are snapshots: keep them out of the living docs, and update the living docs instead.
- No new `HANDOFF` files: put lasting knowledge in the living doc for that area.
