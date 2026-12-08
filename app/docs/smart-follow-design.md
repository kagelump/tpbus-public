# Smart Follow (智慧跟車)

> **Product & renderer direction ([docs/product-north-star.md](../../docs/product-north-star.md), [renderer-contract.md](renderer-contract.md)):** Smart Follow replaces 3D chase as the sole follow model—defaulting to **3D Smart Follow** (subject to battery/thermal budget) and automatically dropping to **2D** in Low Power Mode, integrated into Hero CUJ #2 (unified `Start` → `Stop` Active Journey). Under [renderer-contract.md](renderer-contract.md), projection-dependent framing moves renderer-local (no `SmartViewport.fov` exposure), manual zoom uses bounded automatic zoom-out with axis-specific ownership, and native draws buses and countdowns in its decoupled native overlay rather than a WebView 2D canvas.

Smart Follow shows a bus moving through a fixed scene. Scenes frame upcoming stops and bends. The camera reframes once the bus has passed half of the visible route. Both power profiles share the scene policy.

## Settings

Smart Follow uses pitched scenes by default. The **Low-power follow** switch in Experiments keeps its stored key and applies the flat profile on the next ride. App copy uses Traditional Chinese and English.

## Scenes and camera ownership

- Use shape distance and ordered stop occurrences from the active ride, plus the same smoothed path used to draw the bus and road ahead. Begin at the bus, or at its most recent stop if that stop is still close. End at the next interesting stop. Group adjacent short legs if the intervening path still fits. Split long legs and hairpins at a bend or the last point that fits. Include the whole sampled leg when framing, with margins for the model and chrome. Never use stop names or geographic proximity to choose an occurrence.
- Fit candidate bearings at a moderately pitched street-level camera in 3D, with the normal building and bus renderer. Use the existing ground projection math, the live viewport margins and the field of view the map draws with (`SmartViewport.fov`, read from the map, so a map with another lens gets scenes fitted for it). Allow a little zoom-out to fit a leg, with a lower bound that retains a street-scale view. Try a different bearing before shortening a curved segment. For 2D, keep the existing flat rendering options.
- Keep each fitted camera fixed. Precompute its successor from the current scene's endpoint. Reframe at 50% of the contiguous route visible around the bus, measured by distance along the route. The new frame starts at the bus and looks toward the next stop or bend, leaving more of the view for the road ahead. The planned endpoint can also trigger an earlier cut. Retain the new scene through ordinary backward GPS corrections. If progress skips a scene, plan from current progress. When the bus or its projected path is approaching the viewport edge, allow a reframe with a wider hysteresis band. Require a material change in view before a recovery reframe. At the terminal, keep the last frame unless recovery is needed.
- **Native map (iOS):** the app picks the leg from route geometry alone (`planSmartLeg`: previous stop or overlap, through the next stop with stops within 90 m grouped, capped at 390 m and cut at the first sharp bend) and the native renderer fits it in one animated command (`FitConstraints.marginPt` keeps the band margin). It never projects in JS. A leg advances at its end; a leg cut at a bend or the cap re-cuts from the bus halfway through what was ahead of it; recovery and the gesture verdict use the renderer's framing watches on the followed bus (28 pt and 16 pt). Bearing alternatives and progressive shortening, which need a projection, are left to the renderer's fit. The GL JS path above is unchanged until the GL JS retirement.
- Preserve the existing controller and its gesture ownership. Use the Smart scene's projected bus position to judge the effect of a gesture, since the bus can be anywhere in the scene. A pan that leaves the bus in view holds the rider's camera for the normal look-around interval. Losing the bus in a gesture pauses. A zoom stays until recenter, and remaps the future scene bounds. Resume and recenter fit a fresh scene. Use a fixed 650 ms eased target for scene changes, or the existing reduced-motion behavior. Hold automatic cuts during gestures, pause or look-around. Do not move the camera on a missing or stale fix. If reliable off-route coordinates move outside the viewport, frame the bus with the nearest stretch of the route, so the muted route stays on screen; when the route is too far for that (over 500 m, or beyond the ride's zoom range), use a fixed local view on the bus. Refit once route progress becomes reliable again.
- Keep route and signal progress updates independent of scene cuts. Throttle road-ahead source changes by distance, while retaining the existing muted state for unknown progress. When context is lost or the map is hidden, defer rendering and plan from fresh state when it returns.

## Canvas and measurements

Keep the separate 2D canvas and the existing solid and flat bus painters. During a stable scene, schedule prediction on a timer and choose the next sample interval from the fastest visible bus's projected CSS pixels and heading change. Target about 1.5 px per draw with a 2–12 Hz range in 3D and a 2–8 Hz range in 2D. Compare each sample with what is on the canvas to skip unchanged draws. Reuse and invalidate projected static geometry on camera, viewport, style or relevant tile changes. A gesture, new feed data, or a countdown can wake the layer. Animate camera transitions independently at a short higher cadence.

Use the existing countdown canvas so countdown ticks do not change the basemap source. Update observed scene state when signal phases and road-ahead geometry change. Keep semantic and time-based updates running when a bus disappears or becomes stationary. Suspend the ride overlay under the opaque ride search panel and refresh on reveal.

Use deterministic scene-policy tests and fixture browser replays for straight and tightly spaced stops, long gaps, bends, skipped and repeated occurrences, corrections, stationary and missing positions, gestures, context recovery, and obscured maps. Compare the stable moving and stopped windows in both Smart Follow profiles. Record basemap renders, app-driven camera renders, and actual overlay draws separately. Local measurements describe the browser run. iPhone Instruments, thermal and video runs are outside this implementation.


## Review and replay

Astra reviewed the design before implementation. The changes from that review include fitting the unobscured map band with side padding, overlapping scenes at cuts, keeping an off-center zoom under the rider's control, and continuing to poll when GPS and countdown badges both disappear.

Run the local comparison with `CHROME=/usr/bin/chromium npm run e2e -- smart-follow` from `app` (`-- smart-follow,low-power-ride` runs both flows). The replay uses the same route, bus motion and phone-sized viewport in each mode. The direct run against a Vite server prints counts for all MapLibre renders, the subset initiated by the app camera, and actual canvas draws. The replay also checks screen visibility and stop-based camera changes. The existing `low-power-ride` flow covers context loss, countdowns and profile restoration.

The iOS harness uses Smart Follow by default. Set `VITE_PERF_FLAGS=lowpowerfollow` for the flat profile. The historical comparison below also includes the retired chase mode.

One local headless Chromium run with SwiftShader used a 390 × 780 CSS-pixel viewport at 2× DPR and live basemap tiles. Each measured window lasted 2.4 seconds. The moving replay used the same bus at 10 m/s. All sampled bus positions and Smart scene route points were inside the usable viewport.

| Ride | Moving map renders | Moving app-camera renders | Moving bus canvas draws | Stopped map renders | Stopped bus canvas draws |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3D chase | 18 | 16 | 18 | 1 | 61 |
| 3D Smart Follow | 7 | 0 | 15 | 0 | 0 |
| 2D Low-power follow | 4 | 0 | 10 | 0 | 0 |

The moving windows included source events. MapLibre may repaint for tile, route and signal work while the Smart camera is fixed. These counts describe the browser replay. Device CPU, energy and thermals require the physical iPhone run.
