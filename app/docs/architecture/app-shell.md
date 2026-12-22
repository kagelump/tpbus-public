# App shell, state owners and feature modules

> **Status: approved by the owner 2026-12-04; proposed 2026-12-02 and revised the same day for owner decisions D7 and D8 (headless, embeddable controllers; [README](README.md#decisions)).** Part of the [architecture plan](README.md). Line numbers are from `e4b6ccf`.

## Today

`main.ts` is the composition root, the router, five screens, the ride, the location UI and the menus, all sharing module-level state.

### Sections

| Region                                                                 | Lines (approx.)         | Notes                                                                                                                                                              |
| ---------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| imports and state block                                                | 1–439                   | ~105 imports; most of the 108 mutable bindings; `HomePanel` construction                                                                                           |
| language, favourites, zero-state, map-first nearby                     | 440–918                 | `setIndex` (the only writer of the index) lives under "language"                                                                                                   |
| boot                                                                   | 919–1253                | `boot()` is 291 lines and assigns 16 single-slot `adapter.onX` callbacks                                                                                           |
| stop view                                                              | 1254–3079               | ~1,800 lines, which also hold the **navigation router** (`apply*Frame`, `goBack`, `selectPlace`, `closePlace`), the live-bus block and ~275 lines of route helpers |
| search                                                                 | 3080–3333               | the rest of search was extracted to `ui/search-controller.ts` (`features/search` since step 6.3)                                                                   |
| route mode                                                             | 3334–3524 and 4305–5806 | ~2,050 lines with the helpers above, plus most of `ctl.onFrame`                                                                                                    |
| follow-a-bus and search-while-riding                                   | 3525–4304               | ~780 lines                                                                                                                                                         |
| menus, FABs, location, locate cycle                                    | 5807–6261               |                                                                                                                                                                    |
| glue, `window.__tpbus`, Experiments, system Back, About, ride reminder | 6262–6676               | `boot()` is called at L6555, before later declarations are initialised (system Back is `shell/back-chain` since step 6.3, installed at the same point)             |

### What makes it hard to split

The section boundaries are not the problem. The state is.

- **Navigation has three handles.** `nav`, `screen` and `route` are one state:
  - `route` is a hand-maintained alias of `nav.current`, re-synced at 19 sites (until 1.5b made it a mirror written by a router subscription);
  - `nav` is written by about 25 functions;
  - `screen` is the _mounted_ screen, which `apply*Frame` reads to know what it is leaving.
- **The router is a hidden lifecycle owner.** Teardown is inlined in every `apply*Frame`:
  - `releaseStopState`;
  - `clearRouteMapChrome`, which also stops the ride and the route poller;
  - `startBuses(scope)`, `applyPending` and `flushPendingClose`.

  `applyMapFrame` is also called directly from five places that skip the router's post-steps.

- **Navigations carry unwritten preconditions.** `flushPendingClose()` must run first, `syncCurrentFrame()` before `pushFrame`, and `stopRide` before `ctl.free` is read.
- **Navigation can nest.** `applyStopFrame` and `applyRouteFrame` call `applyMapFrame` when their data is missing.
- **Single-slot inbound events.** `adapter.onX` and `ctl.onFrame` can only have one listener each, so every reaction to a map or sheet event goes through `main.ts`.
- **Shared mutable objects.** `ctl` (SceneController) has its geometry (`topPx`, `fullPx`, `sheetPx`, `peekPx`, `padRight`) recomputed per screen in 6 places, and `free`/`stop` cameras written from 5. `adapter` has 16 callback slots.
- **Broadcasts are hand-written.** `setLanguage` calls 14 functions in 8 sections, and `applySettings` fans out by hand. (One change turned `setLanguage`'s 14 calls into subscriptions; another made `applySettings` a subscription but kept its body, so it still runs whole for any of the five toggle keys until 2.1 splits it per key.)
- **Order of evaluation matters.** The keypad must exist before search; `applySettings()` runs before the map exists; `boot()` runs before `browserBackArmed` and `rideReminder` are declared (since step 6.3 the system Back install, `systemBack`, which `syncBrowserBackArmed` skips until then).

### The pattern that already works

`SearchController`, `RouteKeypad` and `HomePanel` take a `Deps` object of DOM elements, live getters, a ready promise and outbound callbacks. Each owns its private state, registers its own listeners and never touches `nav`. This plan generalises that pattern.

`SceneController`'s public mutable fields and single-slot hooks are the pattern to retire.

## Target

### `src/app/`: the composition root

```ts
// src/app/bootstrap.ts: the only module that imports platform/, backends/ and sim/ (dev).
export async function bootstrap(env: AppEnv): Promise<App> {
  const ports = env.ports; // live (platform/), fixture or replay (sim/)
  // Measurement: context from trusted build inputs; the rollout policy and consent pick a live adapter (adapters/) or the
  // no-op port. Dev, tests, ?fixture, ?replay= and perf scenarios get no-ops unless explicit QA asks. Refreshed on a renderer change.
  const { analytics, observability } = createMeasurement(env.release, env.measurementPolicy);
  const prefs = createPrefs(ports.kv); // settings, favourites, recents, language
  const catalog = createStaticCatalog(ports);
  const arrivals = createArrivals(ports, catalog);
  const fleet = createFleet(ports, catalog);
  const location = createLocationService(ports.location, ports.clock);
  const host = createRendererHost(env.backend(), ports.clock); // backend chosen here (map-kit logic moves here)
  const layout = createLayoutModel(env.dom);
  const router = createRouter({ clock: ports.clock });
  const mapIntent = createMapIntentStore(); // presentation/
  const camera = new CameraDirector(host, layout); // presentation/
  const journey = createJourneyRuntime({ ports, fleet, location, reminder: ports.reminder, camera, mapIntent });
  // Feature construction order is explicit here (keypad before search, …) instead of implied by module evaluation order.
  const features = createFeatures({
    prefs,
    catalog,
    arrivals,
    fleet,
    location,
    router,
    layout,
    mapIntent,
    camera,
    journey,
    analytics,
    observability,
    dom: env.dom,
  });
  router.register(features.screens);
  installDiagnostics(env, { router, features, host, journey, catalog }); // target shape; local and dev-only; not observability
  return start(features, router);
}
```

`main.ts` shrinks to choosing an `AppEnv` (live, `?fixture`, `?replay=…`, a perf scenario) and calling `bootstrap`.

**Step 6.4** did that seam: `main.ts` (about 65 lines) chooses the `AppEnv` (the page's query, `?fixture` and `?fixture&tiles`, the `?replay=`/`?record` dev data, where the OTA check runs, a perf scenario build, a native regression build) and calls `bootstrap(env)`. `src/app/bootstrap.ts` is main.ts's body moved unchanged into that function, the environment's bindings read from `env` under their old names (a field only a dev, test, perf or native regression build sets is read behind that build's flag, so production builds still drop the code it guards). It is not yet the wiring sketched above: it still holds the screens' remaining wiring, the ride and location UI and the menus, as closures over its own bindings, and the kernel (`src/app/kernel.ts`) is still its own composition, not this function with the DOM-bound parts left out. Issue #137 moved three self-contained parts out unchanged, each still reading its build flags itself so production builds drop what they guard: the bus feed choice (`src/app/bus-feeds.ts`: live, `?fixture`, `?replay=`/`?record`, the perf build's synthetic fleet), the perf scenario hooks (`src/app/perf-scenarios.ts`, under the root's lint rules) and the telemetry wiring (`src/app/telemetry-wiring.ts`: the sharing switch, PostHog and Sentry, native crash reporting, the privacy preview and their About parts).

### The store primitive

```ts
// core/store.ts (~40 lines, no dependencies)
export interface ReadStore<T> {
  get(): T;
  /** Called after each change with the new and previous value; returns an unsubscribe. */
  subscribe(fn: (value: T, prev: T) => void): () => void;
}
export interface Store<T> extends ReadStore<T> {
  set(value: T): void;
  update(fn: (value: T) => T): void;
}
export function store<T>(initial: T, equals?: (a: T, b: T) => boolean): Store<T>;
```

The owning module keeps the `Store` and exports only `ReadStore`. Values are treated as immutable, so a change is a new object and subscribers can compare by identity. Notifications are synchronous, and a store does not notify again from inside its own notification (it queues). The plan uses no framework and no reactive library: views stay pure `state → HTML`.

Two helpers round it out:

- `derived(sources, fn)` is a read-only store computed from others; it recomputes when a source changes.
- `batch(fn)` holds every notification until `fn` returns, so a router transition that changes the navigation, layout and map intent notifies once per store, in the order the stores first changed.

#### Options for the store

The choice is engineering choice 1 in the [README](README.md#engineering-choices): the in-house store, under D7.

What this app needs, from the audit:

1. **One writer per slice, with subscriptions you can see.** The bug class being fixed is implicit ordering, so the dependencies must be readable.
2. **Synchronous, deterministic notification**, for the router's fixed transition order and for tests.
3. **No hidden timers.** Everything runs in Node on the `VirtualClock`.
4. **Small.** The main bundle is already 1.47 MB.
5. **No UI framework.** Views stay pure renderers.

| Option                                                               | What it is                                                                                             | Fit                                                                                                                                                                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **In-house `Store`/`ReadStore` + `derived` + `batch`** (recommended) | about 60 lines in `core/store.ts`                                                                      | meets all five; we own the semantics (synchronous, re-entrancy queue, batch); costs a small test file and no dependency                                                                                         |
| [nanostores](https://github.com/nanostores/nanostores)               | atoms, `map`, `computed`, explicit `listen`/`subscribe`; under 1 KB                                    | the best off-the-shelf fit. Caveats: the `onMount` lifecycle unmounts on a timer after the last listener leaves, which tests must flush; it has no `batch`                                                      |
| [@preact/signals-core](https://github.com/preactjs/signals)          | `signal`, `computed`, `effect`, `batch`; ~1.6 KB; automatic dependency tracking                        | small and fast, but effects subscribe to whatever they happen to read. That makes dependencies implicit again, which is the property the refactor is trying to remove. Better suited to views than to app state |
| [Zustand](https://github.com/pmndrs/zustand) (`zustand/vanilla`)     | `createStore` with `getState`/`setState`/`subscribe`, selectors, middleware (persist, devtools); ~1 KB | works, but it is built around one big store per app. The plan wants many small stores, each with its own owner                                                                                                  |
| [RxJS](https://rxjs.dev/) (`BehaviorSubject` + operators)            | full stream library                                                                                    | strong at time-based operators (debounce, retry), but heavy in bytes and concepts for what is mostly "current value + change"                                                                                   |
| Redux Toolkit, MobX                                                  | single global store with actions, or observable proxies                                                | too heavy and too global (Redux) or too implicit (MobX) for this codebase                                                                                                                                       |
| TC39 Signals ([proposal](https://github.com/tc39/proposal-signals))  | a standard signal primitive, with a polyfill                                                           | still a proposal, and its polyfill is not meant for production. Worth revisiting later: the in-house `ReadStore` is small enough to re-implement on standard signals                                            |

Switching later is cheap. Callers only see `get`/`subscribe` (and owners `set`), which every option above can implement behind the same `ReadStore` interface.

### App-level stores

| Store                               | Value                                                                                                                    | Single writer                                                                                               | Replaces                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.state`                     | `{ status: 'loading' \| 'ready' \| 'failed'; generation; index; places; placeById; locToPlace; searchIndex; routeKeys }` | `services/catalog`                                                                                          | `index`, `places`, `placeById`, `locToPlace`, `siFor`, `rkFor`, `dataLoaded`, `resolveDataReady`, and the in-place `index.routeIdByPath` patch |
| `prefs.language`                    | `Lang`                                                                                                                   | settings feature, via `prefs.setLanguage`                                                                   | `currentLang` and the 14-function broadcast in `setLanguage`                                                                                   |
| `prefs.settings`                    | `Settings`                                                                                                               | settings feature (the `core/settings.ts` `SettingsStore`, over `core/store.ts` since then, has `subscribe`) | the manual fan-out in `applySettings`                                                                                                          |
| `prefs.favourites`, `prefs.recents` | existing `HomeStore` and `RecentsStore`                                                                                  | stop and home features                                                                                      | —                                                                                                                                              |
| `location.state`                    | `{ fix: DeviceFix \| null; heading; permission; watching }`                                                              | `services/location`                                                                                         | `userFix`, `youFix`, `userHeading`, `courseAt`                                                                                                 |
| `router.state`                      | `{ nav: NavigationState; epoch; mounted: ScreenKind }`                                                                   | `shell/router`                                                                                              | `nav`, `screen`, `route`, `routeEpoch`                                                                                                         |
| `layout.state`                      | see [Layout model](#layout-model)                                                                                        | `shell/layout`                                                                                              | `ctl.topPx` and its siblings, `safeTopPx`, `barTravelPx`, the inset arithmetic                                                                 |

**Adopting a new index.** Before step 4.4 a refreshed index waited in `pendingIndex` while a stop was open or a card motion ran, and `applyPending` was called from six places. Now the catalog publishes `latest`, and a small adoption policy in `src/app/catalog-adoption.ts` swaps it into `catalog.state` when the router is idle. The idle condition is: no deferred close finishing (the router's own), no card motion and no open stop (`router.setBusy`, which `main.ts` sets). The six places call `router.settle()`, which runs the waiters if the app is idle then. The gate waits with `router.whenIdle(fn)`, the synchronous face of `router.idle()`, so an index adopted at a settle point is in place before the code after it runs, as before. One rule in one place, unit-tested (`tests/static-catalog.test.ts`).

### Navigation router and screen lifecycle

`core/navigation.ts` stays the pure model (frames, `pushFrame`, `back`, `closeToMap`; already well tested). `shell/router.ts` is the only code that applies it.

```ts
export type ScreenKind = NavigationFrame['kind']; // 'map' | 'search' | 'stop' | 'route'

export interface TransitionContext {
  epoch: number; // increments on every mount; replaces routeEpoch as the async guard
  reason: 'push' | 'back' | 'close' | 'replace' | 'restore' | 'redirect';
  from: NavigationFrame | null;
}

/** A destination. The router calls these and nothing else does. */
export interface Screen<F extends NavigationFrame = NavigationFrame> {
  readonly kind: F['kind'];
  /** Start this screen's session: pollers/demand, its MapIntent slot, sheet geometry, render, focus. May redirect instead,
   *  e.g. to the map when the place no longer exists (no nested navigation). */
  mount(frame: F, ctx: TransitionContext): void | { redirect: NavigationFrame };
  /** Same kind, frame patched in place (direction switch, selection, detent). Adds no history. */
  update?(frame: F, prev: F, ctx: TransitionContext): void;
  /** Snapshot scroll, detent, camera and focus into the current frame before it is left (today: syncCurrentFrame). */
  capture(): F;
  /** Release everything mount started. Must be idempotent. */
  unmount(next: NavigationFrame, ctx: TransitionContext): void;
}

export interface Router {
  readonly state: ReadStore<{ nav: NavigationState; epoch: number; mounted: ScreenKind }>;
  push(frame: NavigationFrame): void;
  replace(frame: NavigationFrame): void;
  back(): void;
  closeToMap(camera?: CameraSnapshot): void;
  /** In-place change to the current frame (no history): the typed replacement for the ~23 `updateCurrent` sites. */
  patch<K extends ScreenKind>(kind: K, fn: (f: Extract<NavigationFrame, { kind: K }>) => Extract<NavigationFrame, { kind: K }>): void;
  isCurrent(epoch: number): boolean;
  /** Resolves when no transition, deferred close or card motion is pending. */
  idle(): Promise<void>;
}
```

**The transition, in one place:**

1. Run `flushPendingClose()`. The deferred close becomes the router's own pending transition, not a `setTimeout` that flips `screen` later.
2. `current = mounted.capture()`.
3. `next = core/navigation(push | back | close)`.
4. `mounted.unmount(next.current, ctx)`.
5. `epoch++`.
6. Run `entering.mount(next.current, ctx)`. A `{ redirect }` result restarts at step 3 with reason `redirect`, and only once.
7. Post-steps, always run: `noteRecent`, re-arm browser Back, show or hide the home sheet, announce.

The five direct `applyMapFrame` calls become `router.closeToMap()` or `router.back()`.

**Ride is not a screen.** The journey survives navigation by design. Leaving the route screen _suspends_ the follow view instead of `clearRouteMapChrome` ending it as a side effect ([active-journey.md](active-journey.md)).

**Overlays are not screens.** The keypad, the 幹線 picker, search-over-ride, menus and dialogs are handlers in the Back chain instead.

#### The Back chain

Step 6.3 built it. `shell/back-chain.ts` is the one way into Back: every press, whatever gesture or key made it, is a `BackPress` run down one ordered chain of handlers, and the highest active handler takes it.

```ts
export type BackSource = 'escape' | 'system' | 'browser';
export interface BackPress {
  readonly source: BackSource;
  readonly search?: { readonly focusInput: boolean }; // Escape from the search box's own listener (input or results)
}
export interface BackHandler {
  readonly id: string;
  readonly priority: number; // higher first; equal priorities in registration order
  active(press: BackPress): boolean; // cheap, no side effects: peek asks it
  handle(press: BackPress): boolean | 'quiet'; // false passes the press on; 'quiet' keeps the key's default
}
export interface BackChain {
  register(h: BackHandler): () => void;
  peek(press: BackPress): BackHandler | null; // does the app own this press? (exact for system and browser presses)
  back(press: BackPress): { id: string; quiet: boolean } | null;
}
```

The sources and their bindings, in the same file:

- `escape`: `bindEscape(document, chain, isImeKey)` is the page's hardware Escape (an input method's own is left to it); it calls `preventDefault` unless the handler took the press quietly. The search box's controller keeps its own Escape listener, which stops the key there, and hands it to the chain marked `search`.
- `system`: Android's Back. MainActivity dispatches a cancellable `tpbus:android-back`; `installSystemBack` cancels it only when `peek` finds a handler, and an uncancelled event leaves the app. MainActivity's Back callback is enabled only while `peek('system')` finds something (#639): `installSystemBack` tells the shell through the `SystemBack` plugin (`adapters/system-back.ts`) on install, on each transition (`sync`), after each Back and after any tap, key, dialog close or finished transition that changed the answer, so at the root Android's predictive Back previews and performs going home. An older binary without the plugin keeps the callback always on.
- `browser`: popstate, answered exactly as `system`. One spare browser history entry makes a browser or WebView Back land in the app: `installSystemBack` arms it (unless `history.state` already has it), and popstate spends it, drops a deep-link hash, runs the chain and re-arms the entry only while `peek('system')` still finds something to close. At the true root (the free map, no history, no overlay) the spent entry is not replaced, so the next Back leaves the page. A transition re-arms it (`syncBrowserBackArmed`, `SystemBack.sync`); nothing disarms it, so when its overlay or destination closed another way (✕), the Back that spends it owns nothing and is passed on to the browser (`history.back()`): one press leaves (#639). A Forward onto the spare entry only marks it armed again.

An iOS edge swipe would be another `system` press.

`shell/back-handlers.ts` is what each press closes (`installBackHandlers`, main.ts's objects as `BackHandlerDeps` under their old names). Every source runs the same order, topmost layer first (#639: an open dialog used to sit below the keypad, the report sheet and ride search for system Back). Escape and system Back still differ in which layers each answers (the dashes), parked in #639 items 1–3:

| priority | handler          | page Escape                                                                       | search box Escape                          | Android and browser Back                                |
| -------- | ---------------- | --------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------- |
| 100      | `dialog`         | an open `<dialog>`: left to it                                                    | —                                          | closes the report sheet or the open dialog              |
| 95       | `card-route`     | cancels the card → route entry                                                    | —                                          | —                                                       |
| 90       | `route-loading`  | dismisses the route's loading                                                     | —                                          | —                                                       |
| 85       | `map-card`       | closes the map card (quietly)                                                     | —                                          | —                                                       |
| 80       | `keypad`         | closes 幹線/更多                                                                  | closes 幹線/更多                           | closes 幹線/更多, else puts the keys away               |
| 70       | `ride-search`    | closes search while riding                                                        | the same                                   | the same                                                |
| 60       | `menu`           | —                                                                                 | —                                          | closes the ⋯ menu                                       |
| 50       | `search`         | leaves the full-screen search panel (`exitSearch`)                                | the same                                   | the same                                                |
| 40       | `search-results` | closes the results dropdown (always tried: it drops the input's pending debounce) | the same, refocusing the box from the list | —                                                       |
| 30       | `pin-card`       | closes the dropped pin's card (with focus in it, the card's own Escape does)      | —                                          | the same                                                |
| 10       | `home-raised`    | —                                                                                 | —                                          | lowers the zero-state sheet to peek, or brings it back to peek from put away (#465) |
| 0        | `router`         | `goBack` on search, route or stop                                                 | the same                                   | `goBack` off the root (at the root the press leaves)    |

Not in the chain yet: the ‹ chevrons (they call `goBack` and `exitSearch` directly) and the ⋯ menu's own Escape (features/settings). `tests/back-chain.test.ts` checks the chain against the blocks it replaced (with #639's order fixes) in every combination of these overlays on every screen.

### Layout model

One read-only model is the single source for every inset and height:

```ts
export interface LayoutState {
  viewport: { widthPt: number; heightPt: number };
  safe: Insets;
  sheet: { kind: 'home' | 'stop' | 'route' | 'none'; detent: Detent; heightPt: number; moving: boolean };
  topBarPt: number;
  /** The map area the camera frames into: viewport minus the top bar, the sheet at rest, side panels. */
  framingInsets: Insets;
  /** The centre of the visible map (zero-state ranking origin after a pan). */
  visibleCentre: Point;
  /** Solid UI rects for the native touch router (measured from the DOM, as viewport-observer does today). */
  exclusion: readonly Rect[];
}
```

The rest of the app reads from it:

- the camera director reads `framingInsets`;
- the home feature reads `visibleCentre`;
- FABs, the attribution and toasts place themselves from `sheet` and `safe`;
- the renderer host sends `exclusion`.

Screens declare their sheet geometry when they mount (`layout.configureSheet({...})`) instead of writing `ctl.topPx` and its siblings. `ui/controller.ts` keeps the drag physics and publishes height and detent into the model. It stops owning cameras: `ctl.free` and `ctl.stop` move to the router's frames and the camera director.

**Phase 1 step 1.7a** built the geometry part of this: `shell/layout.ts` computes the stop and route sheet sizes, the top bar and the route map padding from measurements main.ts injects (`LayoutEnv`), and each screen's mount calls `layout.configureSheet('stop' | 'route' | 'free')`, which still writes the controller's geometry fields. Step 1.7b made `LayoutState` a store with the one copy of the sheet geometry: the controller reads and writes it through `layout.sheetCell`, and the page reads it from the layout, never from the controller. The sheet's height and detent stay derived from the controller's position on read. Step 1.7c gave the free map's visible band to the layout: `layout.homeBand()` (the top bar and the zero-state sheet's visible height, derived on read), which the pan handler hands to core's `visibleCentre`; the camera stays out of the layout. Step 3.5a gave it the framing insets: `framing(mode, geometry)` (pure, in `core/framing.ts` because `ui/` does not import `shell/`; the layout re-exports it) gives the insets for the free map, the stop sheet, the route band and the ride at any detent, from the stored sheet geometry and the route band (`routeBand`, which the route screen's layout stores on the controller). The controller frames every scene with it, `MapAdapter`'s top padding is the free map's insets, and both hosts' top padding is the stored sheet's top, the value `framing({ kind: 'map' })` reads. The exclusion rects move with their readers later ([migration plan](migration-plan.md)).

### Anatomy of a feature module

```
features/<name>/
  model.ts        pure state, actions and derived view model (a reducer, or a class over injected ports); no DOM; vitest in Node
  controller.ts   headless: owns the model's lifecycle (mount/unmount of its subscriptions); takes typed actions; no DOM, no navigation
  view.ts         the thin DOM binding: renders the view model with the pure renderers in ui/ and turns DOM events into actions
  screen.ts       only for a navigation destination: adapts the controller to the router's `Screen` (frame ↔ actions)
  map-intent.ts   pure: model → its MapIntent slot (see map-presentation.md)
  index.ts        the public surface: the controller factory, the view factory, read-only getters for diagnostics
```

Two owner decisions shape this ([README](README.md#decisions)):

- **D7: headless controllers.** The model, the controller and the actions use no DOM, WebView, map SDK or UI framework. `view.ts` is the only file that touches the DOM, and it holds no state of its own. A later React Native UI replaces `view.ts` (and `screen.ts`'s gestures) and reuses everything else.
- **D8: embeddable, not tied to navigation.** A controller can be created inside another feature's view (an arrival board inside the journey planner, route progress inside the journey bar, a tracker, search) with its own `Deps`. Being a router destination is one optional use of it, through `screen.ts`. Two embedded instances of one feature share services and subscriptions, never state.

```ts
export interface FeatureController<Action, ViewModel> {
  readonly view: ReadStore<ViewModel>;
  dispatch(a: Action): void;
  mount(): void; // starts its subscriptions and demand
  unmount(): void; // releases them; idempotent
}
```

Rules:

- A controller gets its dependencies as one `Deps` object of read-only stores, service interfaces and narrow callbacks, following the `SearchControllerDeps` precedent. A controller that owns a catalog event also gets `analytics: Analytics` there; it never imports an adapter or reads a global.
- A controller emits a product event after the action commits, once per action or state transition. `mount`, `unmount`, a re-render, a restore from saved state and a resume never emit. Embedded instances (D8) emit only for actions taken in them; the host feature does not emit for them.
- A controller never imports another feature. Cross-feature actions go through narrow callbacks in its `Deps` (`openRoute(id, dir)`), which the root wires to the router or, when embedded, the host feature wires to its own behaviour. A controller never assumes it is a whole screen.
- A controller never touches the map backend. It writes its `MapIntent` slot and asks the camera director.
- Async work captures `ctx.epoch` and checks `router.isCurrent(epoch)` before applying.
- A view repaints a live-times tick in place: it renders the whole HTML as usual and puts it in with `ui/patch-html`'s `patchHtml`, which writes only the changed text and attributes when the cards or rows are the same (same elements, ids and focus keys) and rebuilds with innerHTML otherwise. Layout reads (the stop cards' `fitCards`, the home sheet's peek and carousel offset) run only when the cards, side or size changed. Opening a stop mounts the sheet and starts the camera in the tap's task; the first poll and the geometry lookups start in the next frame.

### Features, and the state each one takes over

This table is from the `e4b6ccf` audit. `main` has since measured the stop view's and the ride section's owned and read state in detail, in [stop-section-state.md](../stop-section-state.md) and [ride-section-state.md](../ride-section-state.md); where they differ, those records are the newer measurement.

| Feature                              | Owns (moved from `main.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Main deps                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `features/stop` (Screen `stop`)      | `place`, `selLoc`, `result`, `lastError`, `poller`, `pollerPlaceId`, `stopRefresh`, `stopUnchanged`, `departures`, `pendingStopFocus`, `pendingStopScroll`, `mapCard`. Since 6.1 all but `mapCard` (the ⋯ menu's, a `closeMapCard` callback): `controller.ts` (the session), `view.ts` (the sheet), `screen.ts` (the destination)                                                                                                                                                                                                            | `catalog.state`, `arrivals.watch`, `fleet.setDemand` slot, `prefs`, `layout`, `mapIntent.screen`, `camera`, `router`                       |
| `features/route` (Screen `route`)    | about 30 route-session bindings (`routeArrivalPoll`, `routeFrameTruncated`, `pendingRouteEntryReveal`, `arrivalFit*`, `routeListIdleTimer`, `cardRouteMotionEpoch`, …), route camera planning, route sheet render, card-to-route entry                                                                                                                                                                                                                                                                                                       | `catalog`, `arrivals`, `fleet` (next-bus pick, A2 want), `router.patch('route')`, `camera`, `journey` (to start following)                 |
| `features/search` (Screen `search`)  | today's `SearchController` and `RouteKeypad`, `enterSearchNavigation`, `chooseHit`, `mapSearchCtx`. Since 6.3 all of them: `controller.ts` (`SearchController`), `keypad.ts` (`RouteKeypad`) and `screen.ts` (`SearchScreenController`: the keypad's context, walk minutes, `fitResults`, `exitSearch`, `closeSearchForAction`, entering Search, the overlay snapshot, `chooseHit`, `mapSearchCtx`; the keypad's Escape and Back steps are the Back chain's `keypad` handler); the destination's mount (`applySearchFrame`) stays in main.ts | `catalog`, `location.state` (keypad nearby, walk minutes), `router`                                                                        |
| `features/home` (map screen's sheet) | `HomePanel`, `cardInView`, `cardLanes`, `syncHome`, `homeHeight`, `revealHomeCard`, `noteRecent`. Since 6.2 all of them: `view.ts` (`HomePanel`, the sheet), `controller.ts` (`HomeController`: visibility, the card in view and its lanes, the reveal, 最近), `chrome.ts` (`homeHeight`)                                                                                                                                                                                                                                                    | `arrivals`, `prefs`, `location`, `layout`, `mapIntent.home`                                                                                |
| `features/location`                  | `youFix` presentation, `mapMode` (the ◎ cycle), `launchPending`/`launchState`, `nearby*` (8 bindings), `hintView`                                                                                                                                                                                                                                                                                                                                                                                                                            | `location` service, `camera`, `layout`, `home` (`offerFix`)                                                                                |
| `features/follow`                    | since 2.4b: `ride`, `rideFabVehicle`, `followSuspend`, the ride chrome (banner, FAB, line, gestures), the ride search panel and the route view's bus highlight (D1: the follow view, not the journey)                                                                                                                                                                                                                                                                                                                                        | `fleet` (shapes, stop events), the route frame (read), `camera`, the route screen's next-bus pick, caption and recenter button (callbacks) |
| `features/plan` (Screen `plan`)      | new (2026-12-11): the journey planner sheet. `model.ts` (option rows, map lines), `controller.ts` (`PlanController`: headway plan, then the live pass), `view.ts` (`#plan-sheet`), `screen.ts` (`PlanScreen`). The page registers it; the L3 kernel does not (`Screens.plan` is optional) | `core/planner`, `arrivals` (data worker), geo bundles (road shapes), `mapIntent.plan`, `camera`, `router` |
| `features/journey`                   | `rideReminder` UI, `mapReminderDestination`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `journey` runtime ([active-journey.md](active-journey.md))                                                                                 |
| `features/settings`                  | `labsOpener`, `themesOpener`, `aboutDialogOpener`, `verTaps`, `signalsLoading`, the Experiments/Map colours/About dialogs. Since 2.1a: the dialogs, the openers (kept in the view), `verTaps` and About's data; `signalsLoading` stays with `syncSignals` until `services/fleet` (2.2)                                                                                                                                                                                                                                                       | `prefs`, OTA, debug                                                                                                                        |
| map screen (Screen `map`)            | free-map camera capture, home sheet visibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `home`, `camera`                                                                                                                           |

Live buses (`predictor`, `busPollers`, `busView*`, `stopEvents`, `BUS_FEEDS`, …) leave the screen code entirely and become `services/fleet` ([data-services.md](data-services.md)). Screens state their demand and never start or stop pollers themselves.

### Inbound map and sheet events

The single-slot `adapter.onX` and `ctl.onFrame` hooks become one typed event stream from the renderer host and the sheet:

```ts
type ShellEvent =
  | { type: 'tap'; target: HitTarget } // already resolved by the host's tap policy
  | { type: 'gesture'; phase: 'start' | 'end'; axes: CameraAxis[]; camera: CameraAxes }
  | { type: 'cameraSettled'; camera: CameraAxes; userInitiated: boolean }
  | { type: 'sheet'; detent: Detent; heightPt: number; settled: boolean };
```

The root routes each event to the mounted screen first, then to the camera director, the journey and the home feature. Each subscriber gets its own subscription, so no one has to chain to the previous holder of a slot.

**Phase 1 step 1.8** built the subscription half: `shell/events.ts` binds each of the 16 slots once to a `Channel` (or a `ClaimChannel` for the two that answer), and main.ts subscribes to `mapEvents` and `sheetEvents` instead of assigning slots, which its lint now refuses. The events keep today's arguments; the `ShellEvent` union and the routing above come with the features in Phase 2.

### Who emits each product event

One owner per event, the module that commits the action ([analytics-and-observability.md](analytics-and-observability.md#product-catalog-v1)). Until a module is extracted its event is not added; the hook lands after the extraction (see the [migration rules](migration-plan.md#rules-for-every-step)).

| Event                                                          | Emitter in this plan                                                                                                                                                                                                                                                                                                                                                 | Not counted                                                               |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `app_opened`                                                   | `src/app/` (the shell), at the first ready state of a cold start or web launch                                                                                                                                                                                                                                                                                       | internal reloads (renderer fallback, OTA), resume                         |
| `search_*` (including `search_unavailable`)                    | `features/search` controller, per search attempt                                                                                                                                                                                                                                                                                                                     | debounce repeats, redraws, each keypress                                  |
| `stop_selected`, `route_selected`, `bus_selected`              | the feature that accepts the user's selection (`features/stop`, `features/route`, `features/follow`), with `source` from the caller's `Deps`                                                                                                                                                                                                                         | map previews, defaults, restoration, context sync                         |
| `favorite_added` / `favorite_removed`                          | the prefs service's favourites store, on a real membership change                                                                                                                                                                                                                                                                                                    | no-op writes, startup hydration                                           |
| `bus_watch_*`, `arrival_tracking_*`, `journey_*`, `reminder_*` | `features/follow`, the candidate service, `JourneyController`'s runtime and `ReminderSession` ([active-journey.md](active-journey.md#measurement-the-three-lifecycles-and-the-reminder))                                                                                                                                                                             | camera pause and resume, snapshot replays, native echoes                  |
| `low_power_changed`                                            | `features/settings`, when the user commits the change                                                                                                                                                                                                                                                                                                                | hydration, automatic OS changes                                           |
| `ui_stall`, `search_tap_unresponsive`                          | `measurement/responsiveness`, started by bootstrap while analytics is on; the search tap watch reads `SearchController.engaged`. Heavy work is named by `measurement/work` spans: `app/work-instrumentation.ts` wraps the synchronous methods, and the worker reply handler, the pollers' result callbacks, each step of the search index build (`core/search-index-steps`), the route sheet, the quick stops copy, the route keypad's catalog and the native base style call `work()`; `measurement/native-calls` watches the Capacitor bridge (the oldest unanswered call, a `native_reply` turn per answer), and the map host reports its start-up to `measurement/startup-state` | a hidden page (timers are throttled), taps while search is already in use |

Observability follows the same rule for runtime owners: the data core and feed sources report outage transitions and feed age (no URLs), the renderer host reports bounded bridge aggregates from the existing `BridgeMeter` counters, and `ReminderSession` classifies a bridge failure once at the operation boundary.

### Diagnostics surface (replaces `window.__tpbus`)

Since `e4b6ccf`, `main` has `window.__tpbus.view` (`src/ui/view-hook.ts`): a renderer-neutral read of the map (camera, idle, projection, the route scene and ride line the app asked for, the buses) that product-behaviour flows use instead of `__tpbus.adapter`. It covers the map half of `scene()` below, not navigation or journey state.

`src/app/diagnostics.ts` publishes a typed, versioned surface in dev builds and with `VITE_DEBUG=1`:

```ts
interface Diagnostics {
  version: 2;
  nav(): NavigationState;
  mounted(): ScreenKind;
  epoch(): number;
  stop(): StopDiag | null;
  route(): RouteDiag | null;
  home(): HomeDiag;
  journey(): JourneyDiag | null;
  scene(): SceneSnapshot; // the renderer host's desired scene (backend-independent)
  bridge(): BridgeRecord[]; // native builds
  actions: {
    openStop(locId: Id): void;
    openRoute(id: Id, dir: Direction): void;
    back(): void;
    closeToMap(): void;
    setLanguage(l: Lang): void;
  };
  /** Deprecated escape hatch for flows not yet ported; removed with MapAdapter. */
  legacy?: { adapter: unknown; ctl: unknown; predictor: unknown };
}
```

**Phase 0 (step 0.5)** built the part of this that exists today: `window.__tpbus.diagnostics` has `version: 2`, `nav()`, `mounted()`, `stop()`, `route()` (the route and direction, and since step 2.5d the route camera's `truncated` and `partial` frame flags), `home()`, `follow()` (the follow-a-bus ride, not the journey), `followSuspended()` (a ride suspended by leaving its route, step 2.4a), `view()` (the view hook above), `bridge()`, `lang()` and the five actions (since the 3.7 prep also `cameraAnimating()` (the renderer host's AppCamera tween is running) and `signalFeatures()` (the directional signal features the GL signal layer draws now), and a sixth action, `dropSignalDirections()`; since step 3.7 `gl()`, the GL JS backend's own objects (its MapLibre map and GlScene's stop, side label, bus and signal layers; null on a native renderer, `app/gl-diagnostics.ts`), and `scenePaint()` went with MapAdapter's stop-view stylisation); `otaChecked()` (this launch's OTA check has finished and its app-update note is painted, for the `ota-hold-back` flow); `epoch()` and `scene()` wait for the renderer host and `journey()` for `JourneyController`. `actions.openStop` takes a place id and an optional side (`openStop(placeId, locId?)`) until a location-to-place lookup exists, and `actions.openRoute`'s direction is optional (the route's default). Today's `installDiagnostics(target, legacy, diagnostics)` takes the old object and the surface, not the sketch's arguments above. The old keys stay on `__tpbus` for the flows not yet ported, and `__tpbus.legacy` names the same object; the typed surface replaces `__tpbus` itself once they are. New flows use `__tpbus.diagnostics`.

Flows move from `adapter.map.querySourceFeatures(...)` to asserting on `scene()`. A scene assertion holds on every backend, and it is what the app _decided_, which is what most flows mean to test. Until `scene()` exists, the flows that check how GL JS drew something (`failed-tile-retry`, `cjk-label-fonts`, the marked checks in `zero-state-sheet`, `stop-reveal`, `double-tap-hold`, `stop-data-memory`, `ride-reminder`, `scene-paint-clock` and others) reach the raw GL JS map through `view().gl`, then move to the GL backend's own diagnostics. Since step 3.7 `window.__tpbus.adapter` is gone: the GL mechanics flows (`style-rebuild`, `empty-overlay-sources`, `launch-grid`, `camera-settle`, `marker-subpixel`, `ride-off-route`'s drawn ridden bus) and the perf scripts (`scripts/perf-buses.mjs`, `scripts/perf-ride.mjs`, `scripts/measure-session-load.mjs`, `scripts/perf.mjs`) read the GL JS backend through `view().gl` and `diagnostics.gl()`, marked GL-specific. `bus-canvas-sync`, `bus-sources-idle` and `scene-paint-clock` retired with `AppMap` (`launch-grid` too, until the grid came back on gl in `backends/gl-js/launch-grid.ts`) (bus-canvas-sync's guarantee is BusLayer's unit check in `tests/bus-layer.test.ts`; bus-sources-idle's folded into `empty-overlay-sources`).

## What stays in `main.ts`

Nothing but the environment choice: a ~50-line `main.ts` that picks an `AppEnv` and calls `bootstrap`. Everything else above has an owner. Since step 6.4 this holds for `main.ts`; what it held now sits in `src/app/bootstrap.ts`, which is what still has to shrink.
