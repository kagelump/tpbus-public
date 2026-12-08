# Ride section: the `main.ts` state it owns and the state it only reads

Living. The precondition the modularization plan sets for its step 2 (Ride), recorded for the ride test gate: before the follow-a-bus view, search while riding
and the route-sheet code after them move out of `src/main.ts`, write down which top-level state that code owns and which it only reads. The
extracted module gets an explicit dependency interface for what it reads; what it owns moves with it.

**Moved (step 2.4b).** The follow-a-bus view and search while riding are now `features/follow` (`FollowController` in
`controller.ts`, `RideSearchPanel` in `search-panel.ts`), with the bodies unchanged and main.ts's reads passed in `FollowDeps` /
`RideSearchDeps`. The owned state moved with them: `ride` is `FollowController.ride`, `rideFabVehicle` is `fabVehicle` (the perf hook
still fills it), and the suspend memo (`followSuspend`, step 2.4a) is `suspended`, which the route screen reads and writes through its
Deps. The two outside writes became calls: `noteMove(userInitiated)` (was `ride.touched` in `handleRouteMove`) and `layoutChanged()`
(was `ride.bandTop` in `layout()`); other sections read `follow.riding` / `follow.ride`. The route view's bus highlight
(`refreshRouteBusHighlight`, which decides a suspended ride's resume) moved too, as `highlight()`; `currentNextBus`, the caption, the
recenter button and `clearRouteMapChrome` stay route code in main.ts and come in as callbacks. The GL JS ride line's MapLibre layers
(`rideAheadSource`) stayed in main.ts, as a callback, until step 3.6b drew them from the ride-ahead channel (backends/gl-js/gl-scene.ts). The route rows below were moved by steps 2.5a–2.5e. The tables record what was
measured before the moves.

Measured on `main` at `0ccfc207` (2026-12-03). The section is `main.ts` lines 3587–5902, from `// ---- follow-a-bus view` to just before
`// ---- ⋯ menu`. Line numbers drift; the names are what matter. Counts come from a scan of the top-level `let`s (reads and writes inside
the range against the rest of the file), then a read of each write site.

**Not agreed yet:** the location boundary (the last table) is the location owner's to settle. This page says what the code does today; it does not
decide who owns rider location after the refactor.

## Owned: moves with the section

Written only inside the section, or written outside it only through calls the module would export.

| State | What it is | Writes outside the section today | To do before the move |
| --- | --- | --- | --- |
| `ride` (`RideState \| null`) | The follow-a-bus ride: `startRide` / `stopRide`, the per-frame step, gestures, low-power profile, the native ride step | `handleRouteMove` in `boot` sets `ride.touched` on a user gesture; `layout()` sets `ride.bandTop` | Turn both into calls (`rideGesture()`, `rideLayoutChanged(bandTop)`). Other sections read `ride` about 29 times, nearly all as `!!ride` / `ride?.…`: export `riding()` and the few fields they need |
| `rideFabVehicle` | The bus the follow FAB would ride behind | The perf scenario hook's `startRide` fills it (`rideFabVehicle ??= perfRideCandidate()`) | Keep as a module setter for the perf hook |
| `routeArrivalPoll` | The route sheet's own ETA poller, phase and retry deadline (#48) | none | Moves as is. `connectionChanged` (online/offline) lives in the section already |
| `routeListIdleTimer`, `routeArrivalsRepaintPending`, `routeListProgrammaticScrollUntil` | The route list's scroll-idle window that defers ETA repaints (PR 91) | none | Moves as is |
| `routePlacePrompt`, `routePlacePromptTimer` | The "open this stop?" prompt from a route marker | none | Moves as is |
| `pendingRouteEntry`, `pendingCardRoute` | A route asked for before the index arrived; a card → route entry waiting for its motion | none (read by `boot` and the language switch) | Export `renderRouteLoading` / a `routeEntryPending()` read |
| `pendingJourneyOpen` | A get-off reminder tap waiting for its route | `boot` clears it once the index is in | A call (`journeyIndexReady()`) |
| `arrivalFit`, `arrivalFitTimer`, `arrivalLayoutPending`, `shownNextBusText` | The arrival-bus camera fit on the route map | `clearRouteMapChrome` (stop-view range, line ~2839) resets them | That function is route code living in the stop-view range: move it with this section |
| `routeFrameTruncated`, `routeFramePartial` | Whether the whole-route frame dropped far stops / cannot fit every stop | Written from boot (map resize), `setRouteFramePartial` / `updateRouteCaption` (~2773–2788) and `clearRouteMapChrome` (~2839) | Same: move those helpers with the section, then these are owned |
| `routeCameraDetent`, `pendingMarkerReveal`, `routeRestoreStopCameras`, `routeRestoreGuardUntil`, `pendingRouteEntryReveal`, `pendingRouteRestoreAtExpand`, `routeEntryRevealTicks`, `suppressRouteEnsureOnce`, `cardRouteMotionEpoch` | Route camera/list restore bookkeeping | Written by the route sync and frame code in the stop-view range (~1490–1590, ~2170–2340, ~2841, ~3021, ~3053) and by `applyStopFrame` / `applyMapFrame` / `applySearchFrame` when they leave a route | Move the route-sync callbacks with the section; the frame-apply functions call a `leaveRoute()` the module exports instead of clearing its fields |
| `mapReminderDestination` | The get-off stop drawn on the route overlay | The `JourneyRuntime`'s `changed` callback (wired at the bottom of `main.ts`) | Wire the reminder host inside the module |

## Read only: becomes the module's dependency interface

| State | Read for | Notes |
| --- | --- | --- |
| `nav`, `screen` | Which frame is current; the route frame's camera, detent, selection and scroll | **Navigation stays in `main.ts`**. The section also *writes* both today (`nav` 16 times through `updateCurrent` / `navigate`, `screen = 'route'` in `applyRouteFrame`): those become callbacks into navigation (`updateRouteFrame(fn)`, `showRoute(frame)`), not shared writes |
| `route` (`RouteFrame \| null`) | The open route (id, direction, selection, follow lock) | Not owned: it is a projection of `nav.current`, reset by `syncCurrentFrame` and by the stop/map/search frame-apply functions. The section reads it about 225 times; each of its 13 assignments is `route = nav.current` (or kept) right after a `nav` update. Pass it as `currentRoute()` and route writes through the navigation callback |
| `index`, `places`, `placeById`, `locToPlace` | Route detail, stop names, the place a route stop opens | Owned by `boot` / `applyIndex`. A refreshed index reaches the section through `refreshOpenRoute` (already exported) |
| `currentLang` | Every string | Pass `language()`, as `JourneyHost` already does |
| `place`, `selLoc`, `poller` | The stop a route is opened from (card → route entry, the context stop); `connectionChanged` also retries the stop poller on reconnect | Stop-view state, read only. (The `place`, `result` and `poller` inside the range that look like writes are local `const`s.) Pass `currentStop()` and a `retryStopPoll()` callback |
| `routeEpoch` | Stale-callback guard shared with the stop view | Written only by the frame-apply functions; read-only here |
| `predictor`, `busModels`, `busViewKey`, `routeRoadBundle`, `routeRoadShapesPending`, `routeEntryReady` | Predicted buses for the ride and the route map; road shapes | Owned by the bus/boot code; the section resets `busViewKey` once on route entry (make it a call) |
| `rideReminder`, `journey` | The get-off reminder (`features/journey/reminder-ui.ts`) over the journey's runtime (`services/journey.ts`, which holds `services/reminder-session.ts`; step 5.3) | Created at the bottom of `main.ts`; the section calls `route()` on the UI and `destination()` on the runtime |
| `settings` (`lowPowerRide`, `showBuses`, `map3d`) | Ride profile, buses on the route map | Settings store; read-only here except the locate FAB below |
| `adapter`, `ctl`, `nativeHost`, `data`, `routeMap` | Map, scene controller, native renderer, data client, the route camera fit | Services; already objects with their own interfaces |

## Location: the boundary to agree

> Agreed 2026-12-04 for the ride work: the interface is in [active-journey.md](architecture/active-journey.md#location-the-boundary). This section records the state it was agreed from.

The section does not acquire location. Today:

- `userFix` is read once, by the arrival camera fit (`userFixUsable(userFix, …)` frames the rider with the next bus). It is written only by the
  location section (`startLocation` / the tracker callback).
- The get-off reminder gets the rider's fixes through `rideReminder.riderSample(userFix)` (location section) and `JourneyHost.riderFix`
  (wired at the bottom of `main.ts`).
- The follow-a-bus camera follows the **bus**, not the rider. The 3D heading follow (`followHeading`, `heading-follow-ease`) lives in the
  locate-FAB section, not here.
- The `#locate` click handler and `mapMode` reads at the end of the range (~5884–5901) are the locate-FAB cycle, not ride code; they belong
  with "location and locate FAB" (step 5).

Proposal for the location owner to accept or change: the ride module takes a read-only `riderFix(): UserFix | null` (and the reminder's `riderSample`
stream) from the location owner, and never starts, stops or fuses location itself.

## How the gate is covered

- Browser flows: `smart-follow`, `low-power-ride`, `ride-reminder`, `ride-off-route`, `heading-follow-ease`,
  `route-arrivals`, `route-branches`, `route-fallbacks` (restored earlier: first-fetch failure then retry, the open
  direction or the whole route removed by a refreshed index, offline reopen).
- Unit: `tests/ride-reminder-ui.test.ts` drives `RideReminderUi` through `JourneyHost` and a fake bridge (problem reasons, interrupted
  tracking, End/Undo, preflight with live/cache/bundle evidence, service selection).
- Not covered here: the native-map-host ride paths (`setRide`, ride frames and timers) and `nativeRideStep`, which only run on iOS; those are
  `tests/native-map-host.test.ts`'s.
