# Low-power follow mode (省電跟車)

> **Product & renderer direction ([docs/product-north-star.md](../../docs/product-north-star.md), [renderer-contract.md](renderer-contract.md)):** Low Power Mode is app-wide (triggered automatically by OS battery saver or manually in settings) and drops both 3D Smart Follow and native close-up 2.5D buses to 2D/flat via `RenderProfile.power = 'low'`. Spatial uncertainty visuals mentioned below (faded/grey stale buses, dimmed uncertain signal heads) are slated for removal.

Low-power follow now uses the [Smart Follow camera and animation policy](smart-follow-design.md), with a flat map and an 8 Hz overlay animation cap between scene transitions. The original prototype and measurements below describe the earlier 15 Hz chase camera.

Status: implemented 2026-11-28. Extends [bus-follow-view-design.md](bus-follow-view-design.md). Code: `core/ride-power.ts` (the profile,
pure and tested), `backends/gl-js/bus-layer.ts` (flat buses, idle sleep), `backends/gl-js/gl-scene.ts` `setRideProfile` (map side), `backends/gl-js/signal-layer.ts`
(countdowns on the overlay), `features/follow/controller.ts` `applyRideProfile`.

## Current controls and rendering

The **Low-power follow** preference is stored as `Settings.lowPowerRide` and is read when a ride starts. It uses fixed top-down Smart Follow scenes with flat buildings and buses, fewer POI symbols, a 2× map pixel-ratio cap, and at most 8 overlay updates per second between camera moves. Pitched Smart Follow uses a 12 Hz overlay cap. Both profiles keep the same route, ride banner, and timed signal countdowns. The app-wide OS power preference is part of the renderer contract.

## Historical chase prototype

The original measurements below are retained as a record of the 15 Hz chase experiment.

## Why

The follow-a-bus ride (跟車視角) is the most expensive screen in the app: a pitched (52°) chase camera re-rendering the whole pitched map, with 3D
buildings, 3D canvas buses masked by building occluders, at up to 30 camera steps a second on phones. Its own benchmark says map rendering is
about 70% of a moving ride's main thread. A rider following a bus for twenty minutes cares more about the battery and a cool phone than
about extruded buildings.

## What the user sees

- A switch in ⋯ → Settings → 跟車 / Following a bus: **省電模式 / Low power mode** (was 省電跟車 / Low-power follow), off by default, stored as `Settings.lowPowerRide`.
- It applies to the ride only; the stop view and the plain map are unchanged. A ride takes the setting when it starts (⋯ is hidden while
  riding, so it cannot change mid-ride).
- The camera looks straight down (top down, still heading-up and centred on the bus low in the view, instead of a 60° chase camera); buildings are flat footprints; buses are flat footprints on the road (the followed bus
  too), and buses far from the followed one are dots; points of interest, one-way arrows and footpath names are hidden (street names,
  transit and places stay); the map renders at most 2× device pixels; the view steps at 15 fps and only when something visibly moved; nothing
  renders while the bus stands still.
- What the data means does not change: the same buses with the same stale grey, fades and passed-bus look, the same estimated positions,
  the same signal heads and countdowns. Uncertain heads and approximate counts are held dimmed instead of blinking, so the uncertainty still
  shows. The banner, the FAB, look-around and pause behave as in the normal ride.

## The profile

`rideProfile(lowPower)` returns every knob; the normal ride's values are the ones it always had.

| knob | normal ride | low power | why |
| --- | --- | --- | --- |
| `pitch` | 52° (the renderers' tilted level, `TILTED_PITCH_DEG`) | 0° (top down) | No horizon: the fewest tiles and no overdraw; a flat map drawn flat (owner's call, 2026-11-28) |
| `stepMs` | 33 ms phone / 17 ms desktop | 67 ms | Half (or a quarter) of the camera steps, predictions and canvas draws |
| render hold / settle | 40 ms / 50 ms (unchanged) | 82 ms / 133 ms | Past one step, so a step renders once and the camera never settles between steps |
| `minStep` | 0.35 px / 0.05° | 1 px / 0.2° | A camera step is applied only when the map would visibly move |
| `buildings` | 3D extrusion | flat fill | `building` (already themed, under the ride line) runs on past z15; `building-3d` hidden; no outline antialias pass |
| `buses` | 3D solids | flat ground quads | One projected path per bus instead of ~10 shaded faces |
| `occlusion` | building masks | none | Occluders switch themselves off once `building-3d` is hidden, and drop their index |
| `maxPixelRatio` | device (3× on iPhone) | 2 | 56% of the pixels to fill per render on a 3× phone |
| `farBusM` / `minBusPx` | — | 400 m / 6 px | Level of detail: a far or tiny bus is a dot |
| `aheadStepM` | 20 m | 50 m | Each road-ahead redraw re-tiles the whole remaining route |
| `signalPulse` | blinks at 2 Hz | held dimmed | Each blink was a map render |
| countdowns | `sig-cd` symbol layer | bus canvas | Each tick re-tiled a source and faded in over several renders |
| `timerSteps` / `idleSleep` | rAF every frame | timer per step; 250 ms poll after 1 s quiet | Nothing runs between steps, almost nothing while still |

### Not rendering while nothing moves

1. The camera step is skipped unless it would move the map by a pixel (`rideCameraMoved` with the profile's `minStep`).
2. The bus canvas compares each drawn bus and badge (screen x/y, on-screen angle, fade, grey, passed) with the last drawing
   (`screenMoved`) and keeps the last drawing when nothing moved half a pixel.
3. The bus layer waits for its next step on a timer instead of taking every animation frame, and after a second with no visible change it
   polls every 250 ms. Each poll still runs the ride step, so a gone bus or quiet GPS shows in the banner on time. A gesture, the end of one
   (`FollowController.gestureEnd`), Resume, back-to-the-bus and a countdown tick wake it at once.
4. MapLibre's own follow-up frame after a camera step is held until past the next step (`rideRenderHoldMs`), and the app camera's settle
   time is raised to two steps (`rideSettleMs`, `AppCamera.settleMs`): with the stock 40 ms hold and 50 ms settle, a 67 ms step would render
   twice and re-place the stop labels on every step.

### Flat buses

`busFootprint` (core/bus-box.ts) is the bus outline (12 × 2.55 m, at the 3D model's `BUS_SCALE`) and a windscreen band at the front, as
ground corners; projected with the map's own matrix (`altProjector`) it lies on the road at any pitch. Drawn passed buses first, then the
buses ahead, the followed bus last with a heavier outline.

### Countdowns on the canvas

While a bus is followed (any ride profile; GlSceneFeed `setFollowing`) `SignalLayer.setCountdownsOnCanvas(true)` hides `sig-cd` and hands the badges (position, image key, tall, approximate) to the
bus layer, which draws the same badge images at the same anchor and offset as the symbol layer. A tick redraws the 2D canvas only. The badge
itself is no longer a tap target in this mode; its head still is.

## Leaving low power

`FollowController.stop` calls `applyRideProfile(null)`: `building-3d` visible and the flat layer back to its zoom range, POI labels, tile LOD defaults,
the device pixel ratio, the blinking pulse, the `sig-cd` layer, the 3D bus path and the stock settle time.

**Context loss.** The map side lives in `backends/gl-js/ride-map-profile.ts`, which keeps the wanted profile apart from what the map holds, and reads
the values to put back from the stylesheet once, never from the live map. That matters because MapLibre rebuilds a lost style from a
snapshot that keeps runtime layout, paint and zoom-range changes (`backends/gl-js/map-rebuild.ts`): read back mid-ride, the flat layer's "original"
maxzoom would be the low-power 24. After any rebuild the wanted state is written in full, so a ride that ended (or started) while the
style was gone comes back right.

**Redrawing.** The canvas's no-change test (`rideOverlaySig`) includes the camera's zoom and pitch, since a footprint changes size around
a standing bus when the rider pinches; it is reset whenever the canvas is cleared or hidden. With no bus to draw (all GPS lost) the
canvas still draws the countdowns and keeps stepping.

## Tests

`tests/ride-power.test.ts` (the profile, timings, the camera threshold, the no-change test), `tests/ride-map-profile.test.ts` (apply and
restore, a rebuild mid-ride, a ride ended or started while the style is gone), `tests/bus-box.test.ts` (`busFootprint`),
`tests/app-camera.test.ts` (the raised settle time), and the browser flow `e2e/low-power-ride.mjs`: entering (top down, flat, 2×,
countdowns on the canvas), a pinch on a standing bus, a cleared canvas, all GPS lost with a countdown on screen, a context loss mid-ride,
the ride ended during a context loss, and the normal ride unchanged afterwards.

## Review (Fable 5.2, 2026-11-28, read-only against the code)

Adopted: reuse the themed flat `building` layer rather than a new one (a new layer above `ride-ahead` would cover the route line); the
render-hold and settle-time fixes (without them 15 fps does not halve renders); timer-driven steps; wake on gesture end and resume; set the
pixel ratio before the entry flight; a lower pitch rather than a fully top-down view (since overruled by the owner: top down); hide one-way arrows and footpath names too; flat-fill antialias off; a 1× bus canvas (later back to 1.5×: the countdown digits drawn on it were soft); road-ahead redraw
every 50 m; pulse held steady rather than dropped (honesty); countdowns on the canvas rather than slowed (a slower tick would misstate the
count); toggling mid-ride dropped (⋯ is hidden while riding).

Noted, not done:

- **Tile LOD.** The design first proposed 45° with MapLibre's tile LOD thinned towards the horizon. The review found it would be small
  anyway (the base tiles stop at z14, the ride is at z17.5); top down it does nothing, so `tileLod` stays null. Distance LOD is the
  canvas's: far buses as dots.
- **Predict only the followed bus per step** and the rest at 2-4 Hz (`view.frame()` predicts every bus, about 15% of a moving ride). Needs a
  per-vehicle path in the predictor's View.
- **Pause rendering under the ride search panel** (it covers the map); needs an obscured flag separate from the controller's.

## Measurements

A quick headless check, not a phone: Chromium with SwiftShader (software GL, so GPU work shows up as CPU), 390×780 at DPR 3, coarse
pointer, `?fixture` data with one synthetic bus on 敦化幹線 (the live feeds are not reachable from the sandbox, so `perf:ride` could not
run). 15 s following the bus at 8 m/s, then 10 s with it stopped. Medians of 3 runs. "All processes" is user+sys CPU of every Chromium
process (browser, renderer, GPU) as a percentage of one core.

| build | moving: all processes | moving: renderer main thread | moving: map renders/s | standing: all processes | standing: main thread | standing: renders/s |
| --- | --- | --- | --- | --- | --- | --- |
| before (main) | 325% | 999 ms/s (saturated) | 8.9 | 120% | 363 ms/s | 3.0 |
| after, switch off | 324% | 999 ms/s | 9.0 | 149% | 456 ms/s | 3.8 |
| after, low power at 45° (first draft) | 230% (−29%) | 707 ms/s | 14.8 | 6.4% (−95%) | 26 ms/s | 0 |
| after, low power top down (shipped) | 178% (−45%) | 658 ms/s | 11.6 | 9.6% (−92%) | 40 ms/s | 0 |

With the switch off the ride is unchanged (the standing numbers are within the spread of the runs: 113-149% before). With low power and
the bus standing, the map does not render at all; what is left is the predictor, the banner and the 1 Hz countdown on the 2D canvas. One of
the three top-down runs overlapped a stray benchmark process (its standing figure was 42%); the medians are of all three.

The moving ride is limited by software rendering here: the old build managed only ~10 map renders a second, so the new one's lower cost
partly shows up as more renders delivered rather than less CPU. On a phone GPU the step cap (15 a second) bounds it. Measuring on a real
device (Safari Web Inspector, `npm run perf:ios`) is still the gate.
