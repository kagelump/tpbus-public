# BusOverlay (native buses over MapLibre Native)

> **Target evolution (2026-11-29):** Under the approved **[renderer contract](../../docs/renderer-contract.md)** (issue #230), `BusOverlay` serves as the baseline for the private native `TransitOverlay` (close-up 2.5D/flat vehicles + 1-Hz countdown badges, generation-scoped path validation/rejection, bounded retention with pinning, and off-route point tracks). The 30 Hz chase `follow(_:apply:)` hook below is slated for removal with 3D chase.

Originally built as stage 5 of [the native map spike](../../docs/native-map-spike.md) (N2) and merged onto `main` for iOS 1.1+ (#227): the live buses drawn natively over an `MLNMapView` instead of on the WebView's bus canvas. It is a local Swift package with no dependencies, so the research app (`research/native-map-bound`) and the Capacitor `NativeMap` plugin both compile it. In the app it is linked by `ios/App/App/NativeMap/NativeBuses.swift` and fed by the app's predictor (`src/ui/native-map/native-buses.ts`).

## What it does

- **JS sends motion, not positions.** A few times a minute, JS sends each bus's path and a motion track along it. (On iOS a path on a road shape now crosses as a reference to the renderer's own road shapes, `RouteShapeStore.path`; [contract §17](../../docs/renderer-contract.md#17-the-renderer-owns-the-stop-catalog-and-road-shapes-2026-11-30-270).) The overlay works out where every bus is on each frame by itself. Nothing crosses the bridge per frame.
- **One Core Animation layer per bus.** Only this renderer was built and measured. It cost about 1.4 points in pan, close to the pass-to-pass spread (Cost, below), so no alternative was built. That cost lands in the render server, which the simulator understates. If a phone shows it to matter, measure one shape layer per colour, or a single Metal layer, next.
  Each bus is a `CALayer` (background colour, corner radius, white border) in a transparent view stacked over the map. A frame only sets the positions and anything that changed (size on zoom, colour, opacity), inside one `CATransaction` with actions disabled. No map source is updated, so the map never re-tiles or repaints because a bus moved (see `docs/archive/bus-overlay-performance.md`).
- **The web layer's look and cadences** (`src/backends/gl-js/bus-layer.ts`, `src/backends/gl-js/bus-bands.ts`):
  - Dot radius by zoom (`dotRadius`).
  - Livery colour, grey once the newest report is over 60 s old.
  - The View's 600 ms fade in and out.
  - Hidden below zoom 12.
  - Moving at 12 Hz from zoom 15.5, at the zoom-dependent `dotInterval` (250 to 1000 ms) below it, and at about 30 Hz while following a bus.
  - `maxHz` caps that cadence. The app sets it from the ride profile (`bhz`): 12 Hz in Smart Follow and 8 Hz in Low-power follow, the caps the web canvas uses.
- **Display smoothing** as the predictor's `View` does it for a live bus (`src/core/prediction/view.ts`, delay 0):
  - Steady motion is carried forward.
  - A new track's correction is eased out at a bounded speed (12 m/s on top of the bus's own) and never moves a bus backwards.
  - A correction over 150 m, or a break in the track, re-places the bus with a fade.
- **Follow a bus** (`follow(_:apply:)`). On each step, about 30 Hz, the overlay moves the bus, then calls `apply`, which must move the camera synchronously. It then places every bus with that camera. The camera and the bus come from the same step ([bus-follow-view-design.md](../../docs/bus-follow-view-design.md), "One frame, one position").

## API

```swift
let overlay = BusOverlay(map: mapView)            // mapView: BusOverlayMap (an MLNMapView extension; see below)
overlay.view.frame = mapView.frame                // add above the map, below anything that covers the buses
container.insertSubview(overlay.view, aboveSubview: mapView)
try overlay.setPaths(json: pathsData)             // once, and when a path changes
try overlay.setTracks(json: tracksData)           // a few times a minute; a bus missing from it fades out
overlay.cameraDidChange()                         // from the map's camera callback (Anchoring, below)
overlay.isEnabled = false                         // hide, and stop the display link
overlay.maxHz = 8                                 // cap the motion steps per second (the app's ride profiles); nil: no cap
overlay.follow("tpe:409-FY") { fix in mapView.setCenter(.init(latitude: fix.lat, longitude: fix.lon), animated: false) }
overlay.follow(nil)
let s = overlay.takeStats()                       // steps, layouts, buses on screen, main-thread ms since the last call
```

The host adapts its map in about five lines, so the package does not link MapLibre:

```swift
extension MLNMapView: BusOverlayMap {
  public func busOverlayPoint(lon: Double, lat: Double) -> CGPoint {
    convert(CLLocationCoordinate2D(latitude: lat, longitude: lon), toPointTo: self)
  }
  public var busOverlayZoom: Double { zoomLevel }
  public var busOverlayCenterLat: Double { centerCoordinate.latitude }
}
```

## Payload

The TypeScript reference is [`src/core/bus-track.ts`](../../src/core/bus-track.ts): the types, `trackAt` (the evaluator this package ports), `sampleTrack` (knots from any position function, such as the predictor's `predict()`), and `planTrack` (exact knots for the synthetic fleet). Both sides test the same golden track.

```jsonc
// once: paths, as polylines with cumulative metres
{ "v": 1, "kind": "paths", "paths": [
  { "id": "tpe:R10282:0", "lon": [121.5431, 121.5440], "lat": [25.0412, 25.0398], "cum": [0, 175.3] } ] }

// every ~15 s: each bus's motion; times are ms after `at`, on the device clock (Date.now())
{ "v": 1, "kind": "tracks", "at": 1795849017059, "bands": { "min": 12, "mid": 15.5 },
  "buses": [
    { "id": "tpe:PERF-0-0", "path": "tpe:R10282:0", "colour": "#ee7d22", "fixT": 1795849014059,
      "t": [-9712, 5288, 14288, 15256, 24256, 39256, 48256],   // knot times
      "s": [236.59, 236.59, 277.09, 285.81, 326.31, 326.31, 366.81], // metres along the path
      "v": [0, 0, 9, 9, 0, 0, 9] },                          // m/s at each knot (the Hermite tangents)
    { "id": "tpe:A", "path": "tpe:R10282:0", "colour": "#2f73d1", "fixT": 1795849001000,
      "role": "next", "off": [1.5, -0.8], "t": [0, 1000, 1000], "s": [90, 100, 20], "v": [10, 10, 10], "brk": [2] } ] }
```

- **Track.** Knots `(t, s, v)` are joined by cubic Hermite curves.
  - Before the first knot and after the last, the bus holds. After the last, that is the predictor's `held`: JS sends knots only as far as it is willing to guess.
  - A `brk` index means "re-place here": the bus holds at the previous knot until then, then jumps there with a fade.
  - A quadratic speed-up or slow-down and a straight cruise are exact as Hermite segments, so the synthetic fleet takes about 4 knots per stop-to-stop leg. Sampling the real predictor every 1 to 2 s is plenty.
- **Clock.** Times are on the device clock. JS converts from the feed's source clock (`sourceAtDevice`) before sending, so native code needs no clock sync.
- **`fixT`** is the newest GPS report's time. The overlay greys the bus once it is over 60 s old, without waiting for the next message.
- **`role`**:
  - `next` is the next bus for the open stop: 1.4× the dot size, in the approach colour, drawn on top. This is a stand-in: the web layer's stop view draws rectangles, which are not ported.
  - `passed` is a bus already past the stop: 0.8× and half opacity, as the web layer draws it.
- **`off`** is the predictor's sideways offset, in metres east and north.
- **Size.** For the perf fleet, a message with 120 buses and 45 s of knots (5 knots a bus on average) is about 21 kB of JSON. The paths for its 40 route directions (stops only, about 20 km each) are 54 kB, sent once.

## Anchoring: drawing with the camera the map draws

A bus has to be placed with the same camera as the map frame it appears over. If not, it swims during a pan or a fling.

**How it is done:**
- The host calls `cameraDidChange()` from `MLNMapViewDelegate.mapViewRegionIsChanging(_:)` and `mapView(_:regionDidChangeAnimated:)`.
- MapLibre calls these on the main thread whenever the camera changes, before it draws with that camera:
  - for animated transitions, while stepping the transition inside its frame;
  - for `setCenter(_:animated: false)` (tested), and expected for gestures, synchronously with the change. **Real touch gestures (a drag, a fling's deceleration) are untested.** The anchoring check has a 15 s window for them, but injecting simulator touches was not available in this session.
- `cameraDidChange()` re-projects the positions the buses already have (`convert(_:toPointTo:)`) and commits the layer moves in the same main-thread turn. It does not step the motion, as the web layer redraws from the map's `render` event.
- Motion steps run on the overlay's own `CADisplayLink`, at the cadence above. When the map is still, that link is the only thing that runs.

**Checked in the research app** (`-anchorTest 1`; see its README):
- **Same camera.** At the start of each map frame (`mapViewWillStartRenderingFrame`), the check compares where the overlay last put a probe with where the map projects that point now.
  - **With the region hook: 0 of about 1,200 frames differed**, in each of 4 runs. `-busHook render` (`mapViewWillStartRenderingFrame`) gave the same result in 1 run. That covers a scripted pan, a gesture stand-in, a pitched and rotating move, and following a bus.
  - With no hook (motion steps only): 232 of 242 frames differed, by up to 52 to 71 pt.
- **Presented pixels.** Screenshots compare red dots drawn by the map (a static circle layer, never updated) with black rings drawn by the overlay at the same coordinates. There were 3 runs, with about 7 screenshots taken during moves in each.
  - At rest they are concentric (≤ 1 pt).
  - **While the camera moves on the simulator, a screenshot shows the rings either on the dots (≤ 0.1 pt) or about one frame ahead of them (1.5 to 3.5 pt at these speeds, in the direction of motion).** It is about half and half, and it varies between screenshots of the same move.
  - Holding every layer move back by one map frame (tried, then removed) did not remove the offset. It only changed which screenshots showed it. So this is not a steady one-frame lead.
  - The likely cause is timing jitter between MapLibre's Metal drawable (presented with `presentsWithTransaction = false`) and Core Animation's commit, as the simulator composites both through the Mac.
  - Setting `presentsWithTransaction = true` on the map's `CAMetalLayer` is **not** a fix. MapLibre does not present inside a transaction, and the map stopped updating on screen.
- **On a phone this is unmeasured.** It needs a slow-motion capture of the same check (`-anchorTest 1`), because a screenshot cannot show a frame's timing. The decision criterion in the spike is that the anchored overlay swims at most one frame. The simulator is within that.
- **Following a bus.**
  - The numeric check is close to circular here: the camera is set to the bus, and the bus is then projected. On 557 to 587 rendered frames over 10 s, the followed bus sat 0.00 pt from the map's centre while the camera travelled 56 to 81 m.
  - The real evidence is the screenshots: the bus stays fixed at the centre and the map moves under it.
  - To verify: while following, the map rendered about 58 frames a second although the camera stepped at 30 Hz. That matters for matched frame rates in a ride comparison.

## Cost (simulator, 2026-11-28)

The research app on the `mapbound` scenario, with the fleet on and off. The figures are `withRender` in % of one core, as medians of the measured passes.
- The device was an iPhone 16e simulator on iOS 18.3: a second simulator of the same type, because another session was using the first.
- Every run was started only when no other perf run was active.
- On and off are the same binary.

| Build | Runs (passes) | Map at rest | Pan, zoom, tilt | Pan: app / backboardd |
| --- | --- | --- | --- | --- |
| Buses off | 3 (6) | 0.8 | 24.8 (22.7–25.3) | 18.2 / 6.7 |
| Buses on, 120 buses (7–11 on screen) | 2 (4) | 1.25 | 26.2 (25.2–26.6) | 17.2 / 8.9 |
| Buses on, ×10 (1,200 buses, about 100 on screen) | 1 (2) | 1.8 | 26.7 (26.5–26.8) | 17.7 / 9.0 |

- **What the buses cost:**
  - About **+1.4 points in pan** and **+0.5 at rest** with the perf fleet. With about 100 buses on screen, about +1.9 in pan and +1.0 at rest.
  - The pan cost is in the render server: backboardd is +2.2, compositing the layers. The app process does not rise beyond its pass-to-pass spread.
  - The overlay's own main-thread wall time, which is not CPU time, was 0.5% of a core in pan with the perf fleet (about 150 ms per 30 s phase: 210 motion steps, 1,890 layouts), and 3.2% with about 100 buses on screen.
  - The map's renders per phase are unchanged (0 at rest, about 1,150 in pan). The overlay never makes the map draw.
- **The web bus canvas, for comparison:** 18.3 points in pan and 2.4 at rest, on the same simulator type with the same fleet (the spike doc, "What the map-off pan cost is made of"). Most of that is the WebKit GPU process re-uploading the canvas each frame, which has no native counterpart. The web layer also draws route labels, GPS report dots and trails from zoom 15.5, which this overlay does not.
- **Caveats.** The simulator understates the render server (about 0.32× the phone), and the render server is where the native cost lands. On a phone, expect the native buses' backboardd share to be a few times larger. Only a phone run settles the number.
