# Design: follow-a-bus 3D view (跟車視角)

> **Superseded (2026-11-29):** The 60° 3D chase camera, building occlusion, and standing uncertainty-caption rules in this document are **slated for removal** under [docs/product-north-star.md](../../docs/product-north-star.md) and [renderer-contract.md](renderer-contract.md). Bus following standardizes on [Smart Follow](smart-follow-design.md) as part of the unified `Start` → `Stop` Active Journey CUJ. This doc remains while the legacy chase code is still in `app/src/`.

A variant of route mode in which the camera rides behind one live bus, tilted like a car navigation screen, with the road and stops ahead of it. Status: **draft design, 2026-11-26, revised after review** (see [Review](#review)). **A prototype of slice 1 is on branch `feat/bus-follow-view`** (see [Prototype](#prototype)). It depends on live buses, which are still an experiment (⋯ → Settings), so the whole view ships behind that switch.

## What it is for

Route mode answers "where are this route's buses and stops?" from above. This view answers questions about one bus: "where is my bus, and how far is it from my stop?" A rider waiting at a stop, or on board, sees the bus travel along the street towards the stops ahead, at street scale, without panning.

It is not turn-by-turn navigation, does not track the user's own location, and adds no arrival prediction beyond what the app already shows.

**What the data can support.** The drawn bus is about 10.5 s behind the real one, with a drawn-versus-real error of 57 m median and 169 m at p90 (`core/prediction/policy.ts`, the `LIVE_VIEW` table). At street scale that is a visible distance, so the view never claims more precision than that: distances are rounded coarsely, "at the stop" is not inferred from position, the bus is always labelled as an estimate, and the view does not try to answer "is it moving right now?".

## Decisions

| question           | decision                                                                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| where it lives     | a **state of the route frame** (`RouteFrame.ride`), not a new screen. Sheet, route line, stops, Back and Close behave as in route mode.                                                                                                                                                                                   |
| entry 1            | route mode, with a stop selected and its next bus highlighted: a **follow FAB** toggles the view. No selected stop or no highlighted bus, no FAB.                                                                                                                                                                         |
| entry 2            | map view: **tap a bus** → bus card at the bottom (the existing `#mapcard`) → **跟車 / Follow**. A second button, **路線 / Route**, opens route mode with that bus highlighted.                                                                                                                                            |
| callout form       | the **bottom map card**, plus a ring on the tapped bus, not a bubble anchored to the bus: the bus moves every frame, and an anchored bubble would chase it and collide with the stop labels. Signal taps already use the bottom card.                                                                                     |
| camera             | a **chase camera**: pitch 60°, zoom 17.5, bearing along the route ahead of the bus, the bus at about 72% of the map's height. See [Camera](#camera).                                                                                                                                                                      |
| the followed bus   | always drawn as a **3D bus**, whatever the 3D-bus setting is, and left out of the building occlusion mask (the buildings are low and 60% opaque, so no outline is needed).                                                                                                                                                |
| banner             | the **next stop** and a coarse distance, worded with the same rules as the route view's next-bus chip (`core/next-bus.ts`). A time appears only for the selected stop, only when the city's ETA there belongs to this bus (see [Times](#times)).                                                                          |
| honesty            | a permanent caption, "位置為推估 · GPS 8 秒前" / "Estimated position · GPS 8 s ago". Uncertain and stale states say so in the banner. No times are derived from positions.                                                                                                                                                |
| gestures           | pinch and wheel zoom around the bus and keep following; a short drag looks around and the view returns on its own; a drag that pushes the bus off screen pauses (see "Looking around and zooming" below). Rotation is disabled while riding; tilt is already off in route mode. `#route-recenter` is hidden while riding. |
| Back               | from the FAB entry, Back exits the ride. From a bus card, **one Back returns to the map**: the user never chose the route view. Close goes to the free map, as in route mode.                                                                                                                                             |
| direction switch   | exits the ride and switches direction, as in route mode (a different direction means a different bus).                                                                                                                                                                                                                    |
| locate FAB 3D mode | it belongs to the map view; entering a ride sets the map mode to free first. The two pitched follow modes are never on together.                                                                                                                                                                                          |

## Entry flows

### 1. From route mode (FAB)

Route mode already highlights one bus: the next bus to the selected stop (`refreshRouteBusHighlight` → `BusLayer.focusVehicle`, `main.ts`). When that bus exists, is route-matched (`quality` is neither `offRoute` nor `unresolved`) and live buses are on, the floating buttons gain a **follow FAB**: a bus seen from behind, with the direction colour as its accent.

- Tap: the camera flies (about 900 ms; a cut under reduced motion) from the top-down route camera to the chase camera, and the sheet drops to peek.
- Tap again, or Back: the camera returns to `RouteFrame.camera`, which riding does not write to (see [Route mode changes](#route-mode-changes)), and the sheet to its previous detent.

Toggling mutates the current route frame, like a direction switch: it adds no history entry.

### 2. From the map (bus tap)

Buses are drawn on a canvas, so the map has no hit test for them today. `BusLayer` keeps the last drawn buses (`lastBuses`); a new `busesNear(x, y)` re-projects them with `map.project` (cheap: one projection per drawn bus, only on a tap).

- **Where the tap is decided.** In the adapter's `tapAside` (`map-adapter.ts`), after an exact stop hit and a label hit, before signals. A pure helper in `core/maptap.ts` picks among buses: the nearest whose drawn body plus 10 px holds the tap; two within 6 px open the map card's chooser (route name and destination). Buses with `fade < 0.5` are not tappable.
- **Only from `busMidZoom` up.** Further out the buses are 2.5 px dots refreshed on a slow cadence, too small to tap on purpose.

The **bus card** (`MapCard.showBus`; `MapCard.kind` gains `'bus'`, and `onClose`/`onExpire`, today wired for signals in `ensureMapCard`, are made per-kind):

```
┌──────────────────────────────────────────┐
│ ● 307  往 板橋前站                    ✕ │
│ 下一站 捷運忠孝敦化站 · 約 400 公尺         │
│ 位置為推估 · GPS 8 秒前                   │
│ ┌──────────────┐  ┌──────────────┐       │
│ │   🚌 跟車     │  │    路線      │       │
│ └──────────────┘  └──────────────┘       │
└──────────────────────────────────────────┘
```

- The dot is the livery colour (`core/buscolor`). Route name and destination come from the index by the bus's `pattern`. A bus without a pattern (`unresolved`, `offRoute`) shows its route name only and has no Follow button: there is no route to ride along.
- The card refreshes on each predictor revision, not on a timer. When the bus leaves the View's scope the card says it is no longer reporting and disables Follow.
- **跟車 / Follow** pushes a route frame for the bus's route and direction with `ride` set and `origin` = the map frame. **路線 / Route** pushes the same frame without `ride`, with the bus highlighted.

**The handover.** Following changes the bus View's scope from the map's bounding box to the route, and `main.ts` re-attaches the layer with a new View when the scope key changes, so the tapped bus would fade out and back in, and `displayPosition` would be null for a moment. The handover is therefore part of the design:

1. The ride keeps the tapped bus's last `DrawnBus` as a **ghost** and starts the camera flight towards it.
2. The route-scope View is attached at the start of the flight.
3. The followed bus is **exempt from the fade-in**: it is drawn at full size from the first frame the new View yields it, and the ghost is dropped then. If the new View has not yielded it by the end of the flight, the ghost is drawn in grey and the banner shows the uncertain state.

## Screen

```
┌────────────────────────────────┐
│ ‹  下一站 捷運忠孝敦化站          │  banner (replaces the route bar)
│    約 400 公尺 · 你的站還有 3 站   │
├────────────────────────────────┤
│        ╲   ▓▓   ●站名          │
│   ▓▓    ╲      ╱               │  3D buildings, as in the stop view
│          ╲  ╱                  │  route ahead: thick, direction colour
│      ●    ║          ▓▓        │  stops ahead: dots with name pills
│           ║                    │
│           ║                    │
│          ▄█▄                   │  the followed bus, 3D, ~72% down
│  位置為推估 · GPS 8 秒前  [◉跟車] │  caption, FAB (filled = following)
├────────────────────────────────┤
│ 307 往 板橋前站                  │  sheet at peek
└────────────────────────────────┘
```

- **Banner.** The next stop by name, and a distance along the route shape from the drawn position (`displayS`) to that stop's `stopS`, rounded to 100 m and prefixed 約 / "about"; under 200 m it reads "即將到站" / "Approaching". "進站中" / "Arriving" appears only when the route view's next-bus logic says so (`stopsAway === 0`), never from position alone. With a stop selected and still ahead, the second line counts stops to it. The wording reuses `nextBusText` so the banner and the route view's chip never disagree.
- **Map.** The route ahead of the bus (to about 1.5 km) thick in the direction colour, the route behind thin and faded. Stops ahead keep the route view's dots and pills; passed stops dim; the selected stop keeps its ring. Route mode already shows only this route's buses. Lane chevrons and signal heads (when on) are unchanged.
- **Sheet.** At peek: route chip and destination. Dragged up: the normal route list, auto-scrolled to the bus, with a "bus is here" marker between the last passed and the next stop.

## Camera

A pure function in `core/ride.ts`, unit tested:

```ts
rideCamera(input: {
  bus: { lon: number; lat: number; s: number | null; heading: number };
  shape: RouteShape | null;   // the pattern's road shape
  prev: Camera | null;        // last step's camera, for smoothing
  dtMs: number;
  viewport: { w: number; h: number; top: number; bottom: number };  // map area between banner and sheet
  zoomOffset: number;
}): Camera
```

- **Bearing.** From the bus to the point 80 m ahead along the shape (`s + 80`), not the bus's own heading, so the view turns into a corner as the bus reaches it. Off the shape (`s === null`) it falls back to `displayHeading`. Turn rate limited to 60°/s; changes under 3° ignored, so wobble between fixes does not rock the map.
- **Pitch.** 60°, the stop view's pitch. The occluder geometry assumes it, and the map's `maxPitch` is 70. More road ahead comes from placing the bus low (72% of the map height), not from more pitch.
- **Zoom.** 17.5 plus the user's pinch offset, clamped to 14–19 (15.5 in the first design; widened so a zoom-out shows the neighbourhood).
- **Centre.** The point ahead of the bus along the bearing that puts the bus at 72% of the map area's height (`top` to `bottom`), so the banner and sheet never cover it; short landscape (sheet at the side) uses the same computation.

### One frame, one position

If the camera and the bus come from different ticks, the bus shakes on the screen. Today the overlay draws at 12 fps (`OVERLAY_MS`) in its own animation frame and re-projects `lastBuses` between ticks, and `View.frame()` is stateful (time-based easing and fades). So while riding:

1. The ride is the **only caller** of `View.frame()`. Each camera step it calls it, takes the followed bus, computes `rideCamera`, applies the camera, and hands the frame's buses to `BusLayer`.
2. `BusLayer` draws in the map's **`render` event** (as `chevron-overlay.ts` does), so the canvas and the WebGL map show the same camera. This is a bus-layer refactor, not a bypass, and slice 1 includes it.
3. The camera step rate follows the bus's **screen speed**, the `dotInterval` idea in `bus-bands.ts`: a stopped bus needs no camera steps at all; a moving one up to 30 fps on phones. The cost to measure is the pitched repaint with 3D buildings; a `npm run perf:ride` scenario comes with slice 1.

### Side effects of a moving camera

Each applied camera fires `movestart`/`moveend`, which today invalidates the bus scope and pre-empts the poller (`bus-layer.ts`), re-solves the route focus pills (`map-adapter.ts`), schedules stop labels and signal heads, and re-indexes the occluders (`occluders.ts`). At 30 fps these likely cost more than the repaint. While riding they are throttled to a few times a second (labels, pills, occluders) or skipped (scope invalidation: the route scope does not depend on the camera). Measure before and after with `perf:ride`.

## Route mode changes

Route mode is top-down by rule (DESIGN.md) and enforces it: `handleRouteMove` (`main.ts`) re-asserts the route camera when a non-user move leaves the frame's pitch, and a user move writes the live camera into the frame through `routeSync(… 'map-move')`. Riding needs both changed:

- Ride cameras are applied through the adapter's `applying` path, and `handleRouteMove` ignores moves while `ride` is set and not paused.
- A user drag while riding pauses the ride and does **not** write the pitched camera into `RouteFrame.camera`; the frame keeps its top-down camera for when the ride ends.
- DESIGN.md's "Route mode is always top-down" becomes "always top-down, except while riding a bus".

## States

Thresholds as they are in the code today: the ride banner treats the bus as quiet once its newest report is over 60 s old (`RIDE_STALE_S`, from `rideBannerQuietMs` in `core/freshness.ts`), the predictor marks it `stale` at 90 s, and a matched bus goes `held` once it is past the 40 s guess-ahead horizon (`LIVE_VIEW.guessAheadMs`). The bus is never greyed. Other buses are hidden once silent past their hide limit (90–150 s, renderer contract §7), but the ride pins its bus (`FleetView.pin`), so the ridden bus is never hidden for its silence. Past its limit it stays drawn but counts as gone (`rideStep`): the banner says it stopped reporting at once, the road-ahead line is muted and the camera holds. Such a bus is never picked as the next bus (the predictors' route query leaves it out), and the ride never switches to another vehicle for it: the banner only uses a next-bus pick that names the ridden bus, and the route view keeps the ridden bus focused. The device GPS dot stays shown as throughout a ride. Because the View fades a dropped bus out, the ride keeps its own copy of the followed bus's last `DrawnBus`.

| state          | when                                                                                                                                                     | what the view does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| live           | `interpolated` or `extrapolated`                                                                                                                         | as above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| uncertain      | `held`, or quiet (report over 60 s old)                                                                                                                  | the bus stops where it is drawn, never greyed; the title keeps the next stop while the bus has progress along the route, and otherwise reads 路線上的位置不明 / "Position on the route unknown" (未依路線行駛 if the ride last saw it off route); once the report is over 60 s old the second line reads "GPS 75 秒未更新" / "No GPS for 75 s"; the camera holds                                                                                                                                                                         |
| gone           | silent past its hide limit (still drawn: pinned), or left the feed/route                                                                                 | the ride's copy stays; banner "這班車已停止回報" / "This bus stopped reporting"; the sheet offers **back to route**                                                                                                                                                                                                                                                                                                                                                                                                                      |
| not yet placed | `unresolved` (its GPS fits more than one place on the route)                                                                                             | drawn like off route (no along-route position: the route whole and muted, the selected stop by name), but titled 路線上的位置不明 / "Position on the route unknown", unless the ride last saw the bus off route                                                                                                                                                                                                                                                                                                                          |
| off route      | `offRoute` (a detour)                                                                                                                                    | the camera follows `displayHeading`; the route stays, drawn whole and muted; the banner says 未依路線行駛 / "Off its usual route" and keeps the selected stop by name, with no next stop, count or time (there is no along-route position). As built: see [Off its route](#prototype), revised 2026-11-26                                                                                                                                                                                                                                |
| earlier leg    | the bus is still on the other direction's pattern (the follow button is offered for a bus finishing its previous trip, to turn back into this direction) | no progress along this direction (its `s` is along its own pattern): drawn where it is, the route whole and muted, the camera on the bus; the banner says 還在跑前一趟，折返後開往這個方向 / "Finishing its previous trip, then coming this way" and keeps the selected stop by name. Once on this direction's pattern the ride goes on as live. Before this, its `s` was taken along this direction: the line, banner and camera went where the bus was not, and on iOS (which draws the bus on its own pattern) the bus was off screen |
| end of trip    | the bus passes the last stop, or, once seen on this direction, switches to another pattern                                                               | banner "已到終點" / "Reached the last stop"; the camera holds; the sheet offers **back to route**. The view never switches to another bus by itself.                                                                                                                                                                                                                                                                                                                                                                                     |

**Corrections.** A correction under 300 m (`LIVE_VIEW.snapM`) glides, at up to the bus's speed plus 12 m/s, and never reverses; so the followed bus will sometimes visibly hurry or wait for reasons that are not traffic. The permanent "estimated" caption is the honest answer to that. A larger correction zeroes `fade`; the followed bus is exempt from fading, so the camera cuts with the bus instead of showing an empty road.

## Times

The city publishes an ETA per stop, not per bus, and the app never infers a position from an ETA (DESIGN.md). The reverse holds here: the view does not turn a predicted position into a time.

- A time appears only for the **selected stop** (`currentNextBus` needs `selectedOccurrence`), and only when the next bus it names is **this vehicle**. It then follows the arrival cards' freshness and shifting rules. The banner's next stop, when it is not the selected stop, gets a distance and never a time.
- The predictor's `Approach.etaFromPositionS` (`core/prediction/types.ts`) is a position-derived time; it must not be shown in this view.

## Navigation

`RouteFrame` gains:

```ts
ride?: { vehicle: VehicleKey; zoomOffset: number; paused: boolean };
```

- **FAB** sets or clears `ride` on the current frame (no history entry). Back with `ride` set clears it and restores `RouteFrame.camera`.
- **Bus card → Follow** pushes a route frame with `ride` set. Back pops it: straight to the map camera the user left.
- **Close** while riding goes to the free map, eased to top-down at the current position.
- **Opening a stop** from a pill or row while riding pushes the stop frame as in route mode; Back returns to the ride, resumed.
- **Duplicate suppression.** `frameKey` is `route:<routeId>`, so following a bus of a route already on the stack hits the duplicate rule. A follow push replaces the duplicate rather than being dropped; tested.
- **Background and foreground.** On resume the ride continues if the vehicle is still in the feed, otherwise it shows the gone state. A ride is not persisted across launches and has no deep link: vehicles are transient.

`tests/navigation.test.ts` gains: the FAB toggle adds no history; Back exits the ride before leaving route mode; a bus-card entry returns to the original map camera in one Back; stop-from-ride then Back resumes the ride; Follow on an already-stacked route.

## Accessibility

- FAB: `aria-pressed`, label "跟車視角" / "Follow this bus". The bus card's buttons are 44 px targets.
- `aria-live="polite"` announces the next stop when it changes (not the distance), and the uncertain, gone and end-of-trip states once each.
- Reduced motion: camera flights become cuts; turn-rate smoothing stays.
- The route list (sheet dragged up) still answers everything the map shows, including where the bus is.

## Build slices

**Prototype slice 1 on a phone before committing to 2 and 3.** The camera, the sync and the cost of a pitched, moving map are the risks; the rest is ordinary UI.

1. **Ride camera from the FAB.** `core/ride.ts` (+ tests); `RouteFrame.ride` (+ navigation tests); the route-mode guards; the FAB; the bus layer drawing in `render` with the ride as the only `View.frame()` caller; the followed bus solid and unoccluded with the route-ahead path (a new ride branch in `drawOverlay`, since the route scope today draws only flat rectangles, which are wrong at 60° pitch); throttled move side effects; the banner and caption; `perf:ride`. A `?fixture` e2e flow: open a route, select a stop, tap the FAB, check the pitch and that the bus stays inside the middle band of the map for 10 s, Back to top-down.
2. **Bus tap and card.** `busesNear`, the tap helper (+ tests: exact stop beats bus, bus beats a near stop, chooser, below `busMidZoom` no bus taps), `MapCard.showBus` renderer (+ test), the handover, the pushed frame.
3. **States.** Uncertain, gone, off-route and end-of-trip, with i18n strings for everything above.

Docs on landing: README (feature list), DESIGN.md (route mode: the ride state, the top-down exception and the Back rule), this file's status line.

**Cut from v1** (proposed in the first draft, removed after review): speed-based zoom; a ±sigma band along the road; offering to follow the next bus at end of trip; fading other routes (route mode already shows only this route); a three-stop strip in the sheet; building outlines over the followed bus; a once-a-second card refresh; a FAB for routes with no selected stop.

## Open questions

1. **Taking live buses out of Experiments.** Entry 2 exists only for people who turned live buses on. Decide after slice 1 shows the cost of the view on a phone.
2. **Idle cost.** With the camera rate following bus screen speed, a stopped bus costs nothing. If `perf:ride` still shows a moving ride is heavy, consider dropping to 15 fps after a couple of minutes without interaction.

## Review

Reviewed 2026-11-26 by Fable 5.2 against the code (read-only). It agreed with the shape (a state of the route frame, the bottom card, the Times rule, Back semantics) and found the first draft underestimated the technical work. The changes made from it:

- Route mode enforces top-down: added [Route mode changes](#route-mode-changes).
- The route scope draws flat rectangles and has no solid-bus path: slice 1 adds a ride branch.
- Overlay cadence is 12 fps, `View.frame()` is stateful, and the layer draws in its own animation frame: rewrote the sync as [One frame, one position](#one-frame-one-position).
- Per-frame camera moves trigger a `moveend` cascade: added [Side effects](#side-effects-of-a-moving-camera).
- Drawn position is about 10.5 s late and 57 m off at the median: coarser distances, no "at the stop" from position, a permanent "estimated" caption, and the "is it moving?" goal dropped.
- The states table cited thresholds the predictor does not have: rewritten from `STALE_S`, `predictor.ts` and `LIVE_VIEW`, with the ride keeping its own copy of the bus.
- The map-to-route scope change disposes the View: designed the handover.
- Bus hit testing had no hook: `busesNear` re-projects `lastBuses`, placed in `tapAside`, from `busMidZoom` up.
- Pinch carries rotation and tilt is already disabled in route mode: pinch is zoom-only while riding; the FAB alone resumes.
- Open questions on Back (one Back to the map) and pitch (60°, bus placed low) were settled as the reviewer recommended.

## Prototype

Slice 1, built 2026-11-26 on branch `feat/bus-follow-view` (not merged). It is thinner than the slice above, on purpose: it tests the camera, the jitter and the cost.

**What it does.** In route mode with a stop selected, a follow FAB appears above the recenter button while a bus is highlighted. Tapping it flies to a 60° chase camera behind that bus. The banner shows the next stop with a coarse distance and the selected stop's `nextBusText`. The caption reads "Estimated position · GPS n s ago", or "Position uncertain" once the bus is `held`, `stale` or over 60 s old. A drag that pushes the bus off screen pauses the ride (the FAB shows dashed); tapping it resumes at the ride's zoom. A shorter drag looks around and returns on its own, and a pinch keeps following (revised below). Back, Escape, a direction switch, another route or leaving route mode end the ride; Back eases back to the frame's top-down camera and the sheet's detent.

**How it differs from the design above.**

- **State.** The ride lives in a module-level `ride` in `main.ts`, not in `RouteFrame.ride`, because the FAB adds no history. The bus-card entry, which pushes a frame, will need the frame field.
- **Sync.** `BusLayer.frame()` calls `onRideFrame(bus)` after `view.frame()` and before drawing. The ride applies the camera synchronously (`SceneController.showRideCamera`, the scene-frame path with `applying` set), then calls `adapter.renderNow()`: a synchronous `map.redraw()` that drops MapLibre's pending frame, and holds the follow-up frame MapLibre asks for after a camera move (symbol fades, placement passes) for 40 ms. The next ride step's render does that work; a stopped bus gets the frame when the hold ends. Without the hold the map rendered about twice per ride step. The canvas then projects with the same camera, so the WebGL map and the canvas show the same step. Without the redraw the map would render the previous step's camera under the canvas: harmless for the bus itself (a fixed screen point), but through a turn (2° a step at 60°/s and 30 fps) the other canvas buses and the approach path would slide about 10 px off the road 300 px away. `BusLayer` stays the only `View.frame()` caller. While riding, the layer steps at 60 fps on desktop and 30 fps on coarse pointers, instead of 12.
- **Bearing.** A plain 3° deadband stair-stepped on gentle curves (held 16.0° for 4 s, then jumped 3° at a time). The prototype adds hysteresis and smoothing: at rest it starts turning past 3°, it closes the gap with a 0.6 s time constant (capped at 60°/s), and it rests again under 0.5°. On a steady curve the smoothed lag keeps it turning, so the bearing changes in small continuous steps (unit tested).
- **Placing the bus.** The bus is the camera centre, and `SceneController.ride.top` raises the top padding (`ridePaddingTop` in `core/ride.ts`), so the padded centre sits at 72% of the map band.
- **Route mode guards.** `easeCamera` (a route fit) is ignored while riding. `arrivalCameraActive`, `reframeRouteCamera` and `recenterRoute` return early. `handleRouteMove` marks a user move for `rideGestureEnd` to judge (follow, look around or pause; revised below) and never writes the pitched camera into the frame. The bus layer skips `invalidateScope` on camera moves. Rotation is disabled while riding. Stop labels and the signal refresh wait for the scene camera to settle (`presentation/app-camera.ts`), so they no longer run per ride step (labels still re-place to keep clear of moving buses through `requestPlace`, at most once a second). The other per-move work (route focus pills, the occluder re-index) is **not** throttled yet; the measured step time below includes the synchronous `moveend` handlers but not the work they defer.
- **Drawing.** While riding, this direction's buses ahead of the selected stop and the followed bus are drawn by `drawSolid` (3D) instead of flat rectangles. The followed bus skips the building mask. The approach path is unchanged, and the canvas distance chip is hidden.

**Measured** (dev build, desktop Chromium in the app's browser pane, live feeds, route 307):

- The bus held its screen point to within 1 px (y 460-461 of a 768 px canvas) over 10 s.
- Pitch was 60; the bearing turned in small limited steps.
- A ride step (predict, camera, banner) took 1.1 ms p50 and 1.7 ms p95, measured before the synchronous `redraw` was added; the map render now lands inside the step. The 3D bus drawing averaged 0.23 ms.
- With the bus stopped, the map rendered only 5 times in 8 s, because an unchanged camera is not re-applied. A moving map rendered in 9.7 ms p50.
- The pane was hidden during the measurements, so frame pacing was throttled to about 15 fps. **No phone has been measured.** The phone cost of a pitched, moving map is still the gating question.

**Profiled in Chrome** (2026-11-26; dev build, Apple M3, DPR 2.2, window 1336×704 and 454×704, live feeds, route 307). Timings come from wrappers around `map._render`, `BusLayer.frame`, `View.frame`, the ride step and the map's event dispatch. GPU time comes from `EXT_disjoint_timer_query_webgl2` around each map render. Long Animation Frame entries and rAF deltas give frame pacing.

| scenario                                   | fps | main thread busy          | map renders/s | map render (JS) p50 / p95 | GPU per render p50 / p95 |
| ------------------------------------------ | --- | ------------------------- | ------------- | ------------------------- | ------------------------ |
| flat route view, idle                      | 60  | ~2%                       | 0             | –                         | –                        |
| riding, first prototype                    | 60  | ~27% (23% at phone width) | 60            | 3.1 / 6.0 ms              | 0.83 / 4.6 ms            |
| riding, after the two fixes, bus at ~5 m/s | 60  | ~12%                      | 43            | 2.2 / 6.3 ms              | 0.84 / 6.3 ms            |
| riding, after the fixes, bus stopped       | 60  | ~8%                       | 0             | –                         | –                        |

No long animation frames and no frames over 34 ms in any run. Findings and fixes:

1. **Map render is the cost.** The ride's own work is small: camera 0.2 ms, overlay 0.2 ms, 3D buses 0.1-0.2 ms, map move handlers 0.1 ms. The first prototype rendered the whole pitched map every display frame, though a bus at 5 m/s moves about 6 px a second at zoom 17.5, so most renders moved the map by a tenth of a pixel. **Fix:** `rideCameraMoved` (`core/ride.ts`, tested) skips a step until the camera would move 0.35 px or turn 0.05°. The render rate now follows the bus's screen speed: none for a stopped bus, about 44 a second for one at 18 m/s. MapLibre adds about 15 renders a second of its own (label fades) while the view moves.
2. **The banner cost more than the camera.** It was recomputed every step, next-bus lookup included (1.2 ms). **Fix:** it now updates 4 times a second, and at once when the bus is gone.
3. **Predicting the whole route scope** (54 buses, both directions) costs 0.5-0.9 ms per step at 60 steps a second. That is not fixed. Options: predict only this direction while riding, or step at 30 fps on desktop too.
4. **GPU p95 of 4.6-6.3 ms** comes from occasional frames, probably tiles arriving at the horizon at 60° pitch. That is about a tenth of a 60 fps frame on the M3.

**Benchmark** (`npm run perf:ride`, 2026-11-26; production build, Apple M3 GPU, emulated phone at 390×844, DPR 3, coarse pointer so 30 ride steps a second). Route 307 along Linsen S. Rd. toward 捷運松江南京站, with three signal heads and their countdowns in view and about 50 other buses drawn, replayed offline with a pinned clock; see `scripts/perf/README.md`. Main-thread busy ms per second, medians of 4 alternating runs per build:

| phase                             | before | after | map renders/s before → after |
| --------------------------------- | ------ | ----- | ---------------------------- |
| following, bus moving             | 214    | 207   | 57 → 30                      |
| following, bus standing at a stop | 174    | 148   | 33 → 22                      |
| zoom 14                           | 157    | 152   | 18 → 15                      |
| look around                       | 213    | 197   | 43 → 27                      |

What the profile found, and the fixes:

1. **A standing ride still rendered 20-30 times a second.** The signal pulse was a global-state toggle read by the heads' data-driven opacity, so MapLibre re-laid out every tile of the head and countdown sources twice a second (about 50 tile reloads a second). The pulse is now feature-state, and those sources are tiled to z15.
2. **A moving ride rendered twice per step:** the step's synchronous redraw, then MapLibre's own follow-up frame for symbol fades. `renderNow` holds that frame for the next step. Turning fades off instead (`fadeDuration` 0) made it worse: MapLibre then runs a full symbol placement every frame.
3. **The predictor re-hashed a pattern's stop list on every dwell lookup,** per bus per frame (45% of a prediction). The lookup is now cached per stop list. `RouteShape.project` (the next-bus lookup projects a bus onto the whole route) no longer allocates per segment.

What is left, by profile share while moving: map rendering (about 70%), predicting every drawn bus at each ride step (about 15%), and the canvas overlay. Options not taken: predict the other buses at 12 fps and only the followed one per step; draw countdowns on the canvas instead of a symbol layer (a new badge number each second still re-tiles `sig-cd` and fades in).

**What this means for a phone.** Not measured. The extension has no CPU or GPU throttling, so nothing here simulates a phone. A phone's JS is several times slower than an M3, so a 2-6 ms render becomes roughly 7-25 ms, and its GPU is slower too. At the 30 fps coarse-pointer cap, a moving ride may well use a third of a phone's main thread and drop frames on tile-heavy steps. Measuring it on a real device (Safari Web Inspector on iOS, `chrome://inspect` on Android) is still the gate.

**Revised after the first phone run (2026-11-26).** From a screenshot on an iPhone (民權幹線 toward 南港):

- **No standing notes.** The owner decided the ride view carries no notes: the "estimated position · GPS n s ago" caption, the route caption ("some segments are approximate") and the sheet's approximation/scope footnote are all hidden while riding. This departs from the design's honesty row above and from the AGENTS.md rule to keep inferred data labelled. What remains is a state cue: when the bus's GPS has been quiet for over 60 s (or the predictor marks it stale), the banner's second line says "No GPS for n s", or "This bus stopped reporting" when it is gone, so a frozen bus never reads as live.
- **Route ahead.** The whole route ahead of the bus is highlighted, to the end of the trip, as a map line layer **under the 3D buildings** (the canvas path was drawn over them). It starts 15 m behind the bus and is redrawn after every 20 m. The route overlay's own lines are hidden while riding.
- **A cleaner line on the road.** The bus followed the GPS-learned route shape, which weaves across the lanes. Running down the middle is right for 民權幹線, whose stretch of 民權東路 has median bus lanes. The ride now draws a smoothed copy of the shape (`SmoothPath`: 5 m samples averaged over 40 m; a right-angle corner is cut by under 10 m) and pins the followed bus to it, so the bus, the camera and the highlighted road agree. Display only: the predictor and every other bus are unchanged.
- **Stoplights where the bus sees them.** While riding, the signal layer shows only the heads for the approaches this route uses, drawn as the full Taiwan-style head at 1.5×. Revised after a second phone screenshot (route 12 at 圓環) and a review: lights behind the bus stayed on screen, a turning route's light stood across the junction on the road the bus was leaving, and the post stood about 9 m from the light's real spot.
  - **Placed along the route.** The signals are matched to the same smoothed path the bus is pinned to (`routePasses` over a `RouteAnchor`, `src/core/route-anchor.ts`). Every pass counts, so a route through a junction twice gets both, and the inbound and outbound bearings come from the route's own legs 10-40 m either side, not from chords to a rounded corner. Each light stands 25 m past the pass on the road the bus leaves by, 9 m right of the route's heading there (`exitPlace`). For a turn this is the road the bus turns into, which is clearer than where a driver's real far-side head hangs. The spot is stylised, not a surveyed pole.
  - **Only what is ahead.** The next three signals the bus has not reached the middle of (`passesAhead`). A light drops off as the bus reaches its junction. The heads follow the bus's progress (`SignalLayer.setRideProgress`), not the camera, so the source is rewritten only when the bus reaches a junction or a light changes.
  - **The post on the spot.** A ride head stands on a post at its left edge (`-k` image keys), and that post is anchored on the kerb point, so the head extends away from the highlighted road instead of over it.
  - **Countdowns.** Each light carries a badge with the seconds until the route's own movement next changes (see `signal-heads-design.md`, Ride countdown). No number when the app is not confident: amber, flashing, unknown, or a plan no bus has confirmed.
  - **Known limits.** Junction size is a fixed 25 m, so a light can still land inside a very wide junction; bounding junctions with the shipped crossings data is the next step. Two signals close together (圓環 and 天水街 on route 12, 56 m apart) show two lights near one corner; they are separate controllers and are not merged.
- **A clear top row.** The search bar, ⋯ and the compass are hidden while riding. The banner takes the bar's place at the top, beside a single 🔍 button. The bus is placed in the map band below a two-line banner, so a banner that grows a line never moves it. Settings (⋯) are reached after the ride.
- **Searching while riding** (designed by a UX agent from a phone screenshot in which the bar sat over the banner, the keyboard hid the bus and the map moved behind the input). 🔍 opens search as an opaque full-screen panel: the search box, a 取消 / Cancel button where 🔍 was, and the results bounded to the visual viewport (iOS overlays the keyboard without resizing the layout). The map and sheet are inert behind it, and the banner, 🔍 and the follow FAB hide. The ride goes on underneath, paused or not, so a cancel restores nothing. Cancel, Escape, system Back, or Done with an empty box closes the panel and returns to the ride. Each is consumed by the panel first and never ends the ride. Done with text drops the keyboard and keeps the results; dragging the results does the same. Picking any result ends the ride, and Back from it returns to the route seen from above. Next-stop announcements are held while the panel is open.
- **Smaller fixes.** The follow FAB stacks above the ◎ button, as the recenter button does; it overlapped ◎ before. The banner's distance uses the app's next-bus style ("約 300 m"). A paused ride says so in the banner.

**Off its route (2026-11-26).** A followed bus the predictor marks `offRoute` or `unresolved` has no position along the route (`rideProgressS` is null), so the ride had no road ahead, no next stop, no stoplight progress and no route overlay: a bus on an empty map. Seen on route 965 on Highway 62, where the off-route verdict itself came from a bad road shape.

- **The route, muted.** While the bus is off its route the ride's own line (`ride-ahead`) is the whole route, thin and faint (about 55% opacity, narrower, white casing at 70%), instead of the road ahead. It is the same smoothed path the bus is pinned to on the route, in the same layers under the 3D buildings, so going off route and back is one `setData` on one source and never leaves a frame without a line. The whole route is drawn, not "from the nearest point": where the bus will rejoin is not known. The route overlay's own lines stay hidden (they carry the top-down view's per-direction and approximate-segment styling and sit above the buildings). The faint line is where the bus is meant to go, not a claim that it is on that road; the banner title says it is not.
- **The banner** (`core/ride-banner.ts`, `rideBanner`) keeps 未依路線行駛 / "Off its usual route" and keeps the selected stop on the second line by name alone, 你的站 X / "Your stop X", with no stop count or time. Only a stop known to be still ahead is named: from the next stop when the progress was last known, or, for a ride that starts off route, from the stop the ride started for (the follow button is offered only for the bus the next-bus logic places before the selected stop). The quiet-GPS, stopped-reporting and paused cues still take the second line first.
- **The verdict sticks.** An off-route bus that goes quiet turns `stale` after 90 s (an unmatched one `held` or `interpolated`), still with no position along the route. The ride keeps its off-route verdict (`rideOffRouteVerdict`) until the bus has a position along the route again, so the title does not go blank. A bus with no position along the route that was not last seen off it reads 路線上的位置不明 / "Position on the route unknown", with the same muted line and stop line: one never matched, a ride with no shape, or an `unresolved` bus, whose GPS fits more than one place on the route (so it is on the route, not off it; revised 2026-11-27).
- **Stoplights** stay as last placed (their junctions are along the route); with no progress none are added or dropped. The camera still follows the bus's own heading.
- Back on the route, the road ahead returns at full strength from the next ride step. Covered by `tests/ride-banner.test.ts` and the e2e flow `e2e/ride-off-route.mjs`.

**Not in the prototype:** bus tap and card, the gone and end-of-trip states (a gone bus only freezes the camera and changes the caption), the handover, `RouteFrame.ride` with navigation tests, `perf:ride`, a full ride e2e flow (`e2e/ride-off-route.mjs` covers entering a ride, the off-route state and leaving, not the pitch and band checks planned above), and the times rule beyond reusing `nextBusText`. The exit snaps the padding back before easing, so the view jumps slightly when a ride ends. Stop names are read at ride start, so switching language mid-ride keeps the old language in the banner until the next ride.

**Looking around and zooming (2026-11-26).** Designed by a Fable 5.2 interaction review at the owner's request ("a bit of move and zooming the camera"); before this, any gesture paused the ride. Three states: following, looking, paused.

- **Pinch and wheel** zoom live around the bus (`around: 'center'`, so the bus keeps its place) and the view keeps following. The user's zoom stays, through look-arounds too, until the follow button is pressed (owner, 2026-11-26): the button then reads "Back to the bus", with a steady ring around it, and returns to the ride's own zoom without ending the ride; Resume also returns to it. Range 14–19 (out to a neighbourhood overview; on desktop Chrome a ride at 14 ran at 60 fps with no long frames, like 17.5). A new ride starts at the ride's zoom.
- **A drag (with its inertia)** is judged when it ends, by where it left the bus (`rideGestureOutcome`, `RIDE.look`): within 16 px of its place it is ignored; still on screen (the map band less 32 px) the view **looks around**: it holds for 2.5 s after the gesture, then flies back in 450 ms (snaps with reduced motion), or at once if the bus drifts off screen; pushed off screen, the ride **pauses** as before. Double-tap zooms at the tap and is judged the same way.
- **The follow FAB while looking** keeps its "on" look with a ring that drains over the hold, and reads "Back to the bus"; a tap returns at once (also mid-flick, and to the ride's zoom) and never ends the ride. Only at the ride's own zoom, not looking, does a tap end the ride. Paused is unchanged: dashed, "Resume following".
- Tilt and rotation stay off; the banner does not change while looking, and nothing is announced.
- **Code.** `rideGestureOutcome`, `rideZoomOffset` and `flightEase(…, ms)` in `core/ride.ts`; in `main.ts` `handleRouteMove` marks the ride touched, `rideGestureEnd` (from the user-initiated `moveend` and the pointer release) judges it, `rideStep` holds while a gesture is active or the view is looking, and `returnToRideBus` backs the FAB. At a gesture's end the user's camera is handed to the scene controller (`showRideCamera`), which otherwise re-applied the last ride camera on release and snapped a look (or a pause) back.
