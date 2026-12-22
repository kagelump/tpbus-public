# Stop view section: the `main.ts` state it owns and the state it only reads

Living. The precondition the modularization plan sets for its step 3 (Stop view), recorded for the stop-view test gate: before the stop view moves out of
`src/main.ts`, write down which top-level state that code owns and which it only reads. The extracted module gets an explicit dependency
interface for what it reads; what it owns moves with it. The ride section's equivalent is
[ride-section-state.md](ride-section-state.md).

**Status (step 6.1): moved.** The stop view is `features/stop/`: `controller.ts` (`StopController`, the session: `place`, `selLoc` and
the arrivals session, shared with the L3 kernel), `view.ts` (`StopSheetView`, the sheet's DOM: tabs, cards, peek hint, the open's slide
and Back's pending focus and scroll), `screen.ts` (`StopScreenController`: the destination, opening a stop, a side, ↻, the two closes and
the unmount) and `model.ts` (pure). main.ts holds no stop session binding; it constructs the three and wires their `Deps`. The tables
below are the measurement the move followed, with each owned row marked where it went.

Measured on `main` at `b400082b` (2026-12-03). The section is `main.ts` lines 1282–3141, from `// ---- stop view` to just before
`// ---- search`. Line numbers drift; the names are what matter. Counts come from a scan of the top-level `let`s (reads and writes inside
the range against the rest of the file), then a read of each write site (several apparent writes outside are local `const`/`let`s that
shadow the name: `result` in nearby/route code, `place` in `routeDirectionContext`, `poller` in the route arrival poll).

`hits`, named in the plan, is no longer a `main.ts` global: the search results moved to `ui/search-controller.ts` (step 1), now `features/search/controller.ts` (step 6.3).

**The range is not only the stop view.** About a third of it is navigation and route-mode plumbing that sits here for history:
`syncCurrentFrame`, `applyNavigationFrame`, `applyMapFrame`, `applySearchFrame`, `goBack`, `reopenSearchOverlay`, the sheet height
helpers for routes (`routePeekPx` … `routeFullPx`), the route list reveal/restore helpers (`revealPendingRouteEntry`,
`restorePendingRouteAtExpand`, `scrollRouteOccurrenceIntoView`, …), `updateRouteRecenter` / `updateRouteCaption`, and the live bus feeds
(`startBuses`, `stopBuses`, `startBusPoller`, `syncJourneyFeed`, `BUS_FEEDS`). Navigation stays in `main.ts`; the route helpers
belong with the ride/route extraction (see the ride page's table); the bus feeds are a section of their own (below).

## Owned: moves with the stop view

Written only inside the section, or written outside it only through calls the module would export.

| State | What it is | Writes outside the section today | To do before the move |
| --- | --- | --- | --- |
| `place`, `selLoc` | The open stop and its selected boarding side | none (`closePlaceNow` and `closePlace` clear them; `applyStopFrame`, `selectLocation` set them). Read in ~15 other places (language, favourites, zero-state sheet, boot's index refresh, ◎, the floating buttons, the route sheet's context stop, the debug hook) | **Moved (step 6.1)** to `features/stop/controller.ts`'s `StopController` (`stopSession.place`, `.selLoc`, read-only getters); every write is `enter`, `selectSide`, `leave` or `release`, called by `StopScreenController` (and the kernel's headless stop screen) |
| `result`, `lastError` | The open stop's last arrivals and its last poll error | none | **Moved (step 4.8)** to `features/stop/arrivals.ts`'s `StopArrivalsController` (`stopSession.arrivals.result`, `.lastError` since step 6.1); readers outside (the debug hook, the ◎ cycle's `stopState`) read its getters |
| `poller`, `pollerPlaceId` | The stop's ETA poller (`startStopPoller`) and the place it polls for | `connectionChanged` (now `src/app/connectivity.ts`) calls `stopArrivals.retryNow()` on reconnect | **Moved (step 4.8)**: `stopArrivals.start(place)`, `stop()`, `clear()`, `release()`, `setPaused`, `manualRefresh` (↻), `retryNow` |
| `stopRefresh`, `stopUnchanged` | The ↻ button's phase / backoff and "nothing changed" state | none | **Moved (step 4.8)**: `stopArrivals.refresh`, `.unchanged` |
| `pendingStopFocus`, `pendingStopScroll` | Back's saved card focus and card scroll, applied once arrivals render (#52) | none | **Moved (step 6.1)** as is to `features/stop/view.ts`'s `StopSheetView` (`StopScreenController.apply` sets them, `.release` drops them) |
| `pendingClose` | The 300 ms close-to-map in flight (`closePlace` → `finish`) | none; read by `sheetLeaving()` (favourites/zero-state) and `flushPendingClose()` callers in search, menus and ride | The router's (`router.deferClose`, `closing`, `flushClose`, step 1.5); `StopScreenController.closePlace` defers its `finish` there |
| `departures` | Inferred recently departed buses at the open stop (#39), reset per place | none | **Moved (step 4.8)**: `stopArrivals.departures` |
| `sheetSlide`, `lastHandleExtra` | The stop sheet's slide between sides and the handle's last extra height | none (`lastHandleExtra` is declared beside the resize handler; the safe top it reads is `layoutModel.safeTopPx`, shell/layout since step 1.7a) | `sheetSlide` **moved (step 6.1)** as is to `StopSheetView` (`prepareSheetSlide`, `startSheetSlide`, `endSheetSlide`, `slideHeight`); `lastHandleExtra` is shell/layout's (`handleExtraChange`) |
| `router.settle()` (was `applyPending`, `pendingIndex`) | A refreshed index waiting until no stop is open (ids must not change under the sheet) | Held by `StaticCatalog.latest` and adopted by the gate in `src/app/catalog-adoption.ts` (step 4.4); `closePlace*` and the destinations call `router.settle()` | Owned by the catalog and the router, not the stop view: the stop view only says it closed |

## Read only: becomes the module's dependency interface

| State | Read for | Notes |
| --- | --- | --- |
| `nav`, `screen` | Which destination is current; the stop frame's camera, detent, scroll and focus key | **Navigation stays in `main.ts`**. The section writes both today (`nav` 12 times through `pushFrame` / `replaceCurrent` / `closeToMap` / `back`, `screen` in `applyStopFrame` / `applyMapFrame` / `applySearchFrame` / `closePlaceNow`): `selectPlace`, `closePlace`, `goBack` become callbacks into navigation (`navigate(frame)`, `closeToMap(camera)`, `back()`), not shared writes |
| `route` | Whether a route is over the stop; clearing it when a stop frame applies | A projection of `nav.current` owned by route mode. `applyStopFrame` sets `route = null`: becomes the navigation callback's job |
| `routeEpoch` | Stale-callback guard shared by stop, route and ride transitions | Written in the section (`applyStopFrame` / `applyMapFrame`) and by route entry (~5169). One epoch per navigation transition: owned by navigation, passed in |
| `index`, `places`, `placeById`, `locToPlace` | Stop names, sides, routes per side | Owned by `StaticCatalog` (step 4.4); a refreshed index reaches the stop view only when no stop is open (the adoption gate, `router.idle()`); a region that loads under an open scheduled stop is used around it, with that stop's place, sides and departures unchanged (`core/catalog-beside.ts`) |
| `currentLang` | Every string | Pass `language()` |
| `ride` | `selectPlace` stops a ride first; Back leaves the ride first | Owned by the ride section: pass `riding()` and `stopRide()` |
| `mapMode` | Close leaves 3D/centred follow for the free map | Owned by the locate FAB cycle: pass `setMapMode('free')` |
| `mapCard` | Opening or closing a stop closes the map card | Owned by the map card (⋯ menu range): pass `closeMapCard()` |
| `predictor` | Bus highlights on the open side | Owned by the live bus feeds (below) |
| `pendingCardRoute`, `cardRouteMotionEpoch`, `pendingRouteEntry` | Card → route entry in flight (cancelled when the stop changes) | Owned by route mode / the ride section; pass `cancelCardRouteEntry()` |
| `routeCameraDetent`, `pendingMarkerReveal`, `pendingRouteEntryReveal`, `pendingRouteRestoreAtExpand`, `pendingRouteFocus`, `suppressRouteEnsureOnce`, `routeFrameTruncated`, `routeFramePartial`, `markerScrollList`, `routeRevealTicks`, `routeRestoreTicks` | Route list / camera restore bookkeeping | Not stop-view state: written here only because the route helpers and `applyMapFrame` / `applySearchFrame` live in this range. They move with route mode (ride page); the frame-apply functions call its `leaveRoute()` |

## A separate section: live bus feeds (lines ~1716–2070)

`startBuses` / `stopBuses`, `BUS_FEEDS`, `perfFleetFor`, `startBusPoller`, `primeRouteFeed`, `syncJourneyFeed`, `stopEventFeed` and their
state (`busPollers`, `busViewKey`, `busView`, `busUnsub`, `busesPending`, `predictor`, `roadShapeSet`, `routeRoadBundle`,
`routeRoadShapesPending`, `busColors`, `journeyFeed`, `stopEvents`, `perfFleet`) serve the stop view, route mode, the ride and the
Experiments switch alike. Only `ride`-section code writes `busViewKey` from outside (~5203). Extract them as one bus-feed module with
`start(scope)` / `stop()` and a predictor getter, before or with the stop view; do not split them between the stop and ride modules.

## Tests that pin this section (the stop-view gate)

- Keyboard: `e2e/keyboard-journey.mjs` (search → side → arrivals → route → stop → ☆ → ✕ → ⋯ 收藏站牌 → ⋯ menu / About / language → ◎ hint,
  44 px targets, 320 px and 200% reflow, both languages), `e2e/focus-loss.mjs`.
- Back / Close (#52): `e2e/stop-route-back.mjs`, `e2e/back-vs-close.mjs`, `e2e/back-restore.mjs`.
- Live feeds: `e2e/stop-bus-feed-recovery.mjs` (bus positions fail and recover on an open stop), `e2e/data-failures.mjs` (ETA
  failures), `tests/bus-view.test.ts` (`BusFeedPoller` backoff).
- The rest of the gate: `favourites-flow`, `direction-switch`, `stop-reveal`, `label-stability`,
  `stop-source-retained`, `zero-state-sheet`.

`reopenSearchOverlay` is reachable: a route at peek leaves the search bar on screen, and a route chosen from that search comes Back to
the first route with the overlay and its query restored (DESIGN.md, Back from a route chosen from Search). `back-vs-close` runs
it. Not yet run by any flow: the stale-stop camera reassert (`reassertRouteCameraAfterStaleStop`).
