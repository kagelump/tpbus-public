# AGENTS.md

Instructions for coding agents (and a fast orientation for people) working in this repo: the public source of the app. This is the **canonical agent doc**: keep it current, and do not add tool-specific copies (no `CLAUDE.md`, `.cursorrules`, etc.). Human onboarding lives in [CONTRIBUTING.md](CONTRIBUTING.md); this file is the short, rule-shaped version.

## What this is

**Dabala! / 搭巴啦！**, a Taipei + New Taipei next-bus app (bundle id `org.hinoka.tpbus`), built for the App Store and Play Store and updated over the air. The client reads the cities' open-data feeds directly. The production predictor, model data, servers and the website live outside this repository; see README.md, "What is public".

| Path | What | Stack |
| --- | --- | --- |
| `app/` | **The app** | Capacitor 8, iOS: MapLibre Native via `TPBusRenderer` (`NativeIOSRenderer` + `TransitOverlayView` + `LocationService`, see `app/docs/renderer-contract.md`); web/Android: MapLibre GL JS 6 drawn by `GlJsRenderer` behind the same renderer host (`gl`, the default since step 3.6d; the old `MapAdapter` was deleted in step 3.7) until the native renderer replaces it, Vite, TypeScript |
| `app/src/core/` | Pure logic: no DOM, no map, no network. Most tests target this | TS |
| `app/src/core/prediction/` | The prediction contract: what the app may ask of a predictor (`contract.ts`), its types, product policy, the shared fleet view and next-bus pick, and the public reference predictor (`reference/`), which this repo builds with (`@tpbus/predictor`, `src/app/predictor.ts`). The production predictor is not in this repo | TS |
| `app/src/data/` | Feeds, parsing, caching, polling (static index is built in a Web Worker) | TS |
| `app/src/ui/` | DOM and map rendering. Renderers are pure `state → HTML` where possible | TS |
| `app/src/backends/gl-js/` | The MapLibre GL JS map: its drawing (`GlScene`), fed by `GlSceneFeed` (the scene `GlJsRenderer` hands `MapLibreDriver`, the driver it drives). Only `app/platform.ts` builds it; `app/bootstrap.ts` and `ui/` name its types only | TS |
| `app/src/main.ts`, `app/src/app/bootstrap.ts` | `main.ts` is the environment choice (`?fixture`, `?replay=`, the OTA runtime, perf and native regression builds) and calls `bootstrap`, the app root: app wiring and screen state. Large (~4k lines): add new logic in `core/`, `ui/` or `features/` modules and call it from there | TS |
| `app/scripts/` | OSM-derived data builds (`build-*`; their raw inputs are not in this repo), release, perf harness | Node |
| `app/public/geo/`, `app/public/seed-static.json.gz` | **Generated** data bundles shipped with the app. Rebuild with the scripts; never hand-edit | JSON |
| `app/e2e/` | Headless-Chromium browser flows (postsubmit) | Node + playwright-core |
| `app/android/`, `app/ios/` | Native shells (`npx cap sync` copies the web build in) | |
| `docs/` | Product north star ([docs/product-north-star.md](docs/product-north-star.md)), release process, design specs | Markdown |

## Commands

Run from the repo root unless noted.

```bash
npm run setup              # once per clone: npm ci in every package + .venv with requirements-dev.txt
npm run presubmit          # REQUIRED before every commit (~1 min): format, lint, typecheck, all unit test suites
npm run presubmit -- vitest lint   # subset by step name; `-- --list` lists steps
npm run postsubmit -- --flows=<names>   # build + only the e2e flows relevant to a change (CI runs every flow on main)
npm run format             # Prettier --write (JS/TS/CSS/HTML/JSON)
.venv/bin/ruff format . && .venv/bin/ruff check --fix .   # Python
npm run lint               # ESLint

cd app
npm run dev                # http://localhost:5180 ; add ?fixture for offline simulated data (dev and test builds only)
npx vitest run tests/route-map.test.ts   # one test file
npm run e2e                # browser flows (needs Chromium; $CHROME overrides the binary; on a Mac with no Playwright download, the installed Chrome)
npm run native-e2e         # the installed app on an iOS Simulator and Android emulator (Maestro; app/native-e2e/README.md)
npm run coverage           # unit-test coverage (coverage/); then `npm run e2e:coverage -- <flows>` adds browser-flow lines, the app root (`app/bootstrap.ts`) by section
```

Presubmit is the gate: run it and make it pass before committing. If you cannot run part of it, say so in your summary instead of claiming it passed. Its native steps (Swift, Android JVM tests) skip themselves on a machine without Xcode or an Android SDK + JDK 21; say so when they were skipped for a change to native code. To check browser flows before merging, run `npm run postsubmit -- --flows=<names>` locally (names from `app/e2e/run.mjs`, whose comments say what each covers).

## Rules

- **Tests:** new or changed behaviour in `core/`, `data/` or a pure `ui/` renderer gets a vitest test in `app/tests/` (named after the module). A `ui/` controller is tested on happy-dom (`// @vitest-environment happy-dom`) through its `Deps` interface. Do not skip, delete or loosen a failing test to get green; fix the cause or ask.
- **Formatting and lint are enforced by presubmit.** Prettier (140 cols, single quotes) for JS/TS/CSS/HTML/JSON, Ruff for Python. Markdown is not auto-formatted. Prefix intentionally unused bindings with `_`. `any` is a lint warning in `app/src`; prefer real types in new code.
- **Generated files:** `app/public/geo/*.json`, `app/public/geo/*.json.gz`, `seed-static.json.gz`, `app/ios/App/App/stop-catalog.json`, `app/tests/fixtures/renderer/tokens.json` (from `presentation/tokens.ts`, `npm run build:tokens`), `app/data/lanes.json`, `app/native-version.json` and iOS/Android version fields are produced by scripts (`app/scripts/build-*`, `npm run build:tokens`, `npm run release`). Change the script and regenerate; never hand-edit them.
- **Ids:** Taipei and New Taipei ids never join by number. New Taipei ids carry an `ntpc:` namespace. Join stops by `stopLocationId`, never by name.
- **Bilingual UI:** every user-facing string goes through `core/i18n.ts` with Traditional Chinese and English. Source English is shown only when the feed supplies it.
- **Trust and honesty in the UI:** **ETAs are load-bearing truth** — missing or stale ETA numbers must always be surfaced clearly and honestly (never silently fall back to timetables or stale times: a timetable time, as the intercity buses show when their feed lags, always carries its clock mark). Spatial visuals (live bus GPS, traffic signals, your location) avoid **unnecessary visual clutter**: no confidence bands, GPS-age labels, evidence-tier rings, pulsing indicators or faded buses (a stale bus is hidden). A minimal, conventional cue is fine where it helps, such as the greyed location dot when your fix is stale; attribution, About and store copy still honestly state what is official vs. inferred or estimated. See [docs/product-north-star.md](docs/product-north-star.md).
- **Releases and OTA:** use `npm run release` (see [docs/release.md](docs/release.md)). Never edit version numbers by hand. Anything that changes the native fingerprint (Capacitor packages or config, `app/ios`, `app/android`) needs a store release, not OTA.
- **Secrets:** none in the repo. Signing keys (Apple team, Android keystore) are your own and stay outside it.
- **Docs:** [docs/product-north-star.md](docs/product-north-star.md) is the canonical product direction. If you change behaviour described in `app/README.md`, `app/DESIGN.md` or a living doc listed in [docs/README.md](docs/README.md), update it in the same commit. Do not put one-off investigation write-ups next to living docs. Do not add new HANDOFF files; update the living docs instead.
- **Commits:** small and focused. Do not commit scratch screenshots, logs or exploration scripts (`app/e2e/out/` and `perf-results/` are git-ignored for that).

## Gotchas

- Taipei feeds are gzip bytes served **without** `Content-Encoding`; the client inflates them (`data/gunzip.ts`, `DecompressionStream`, hence iOS 16.4+).
- Map tiles come from `tiles.openfreemap.org`. In a network-restricted sandbox the map is blank but the app, tests and e2e flows still run (`?fixture` asks no other host: no live feeds, no tiles).
- `window.__tpbus`, the Debug tab (⋯ → Experiments → Debug) and perf hooks exist only in dev builds or with `VITE_DEBUG=1` / `VITE_PERF=1`. The e2e flows rely on `window.__tpbus`, so they run against the dev server.
- CocoaPods (`npx cap sync ios`, `pod install`) fails with `Unicode Normalization not appropriate for ASCII-8BIT` unless the shell's locale is UTF-8, as in agent shells. Run `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` first; the same goes for `xcodebuild`.
- `git blame` ignores the bulk reformat commits only if `blame.ignoreRevsFile` is set (`npm run setup` sets it).

## Where to read more

- [docs/product-north-star.md](docs/product-north-star.md): canonical product north star, hero CUJs, product requirements and open UX workshops.
- [app/docs/renderer-contract.md](app/docs/renderer-contract.md): the ratified v1 typed cross-renderer contract (`TPBusRenderer`), ownership boundaries and release gates. Direction: the renderer owns static transit data (stops, road shapes, more over time; §18), so the bridge carries ids, references and changes.
- [CONTRIBUTING.md](CONTRIBUTING.md): setup, workflow, test suites in detail.
- [app/README.md](app/README.md): current features, architecture, data sources and pipelines, known gaps.
- [app/DESIGN.md](app/DESIGN.md): current implementation data contracts, navigation model, freshness rules.
- [docs/README.md](docs/README.md): index of the living docs.
