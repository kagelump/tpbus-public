# Android native renderer candidate

#242 Phase B targets [renderer API v1](renderer-contract.md), shared with iOS. The current Android app still selects GL JS unless the bundle explicitly enables the candidate and the installed binary exposes `TPBusRenderer`. #241 owns the shipping GL JS consumer migration.

`RendererMapHost` and `ScenePresenter` own app intent and generation replay. The Kotlin plugin owns validation and sends only scene acknowledgements, readiness, and semantic interactions. `RendererCamera` uses MapLibre's native camera and projection. `TransitStyle` installs private GeoJSON layers with built-in symbol collision. `TransitOverlay` draws moving buses, callouts, signal heads and the rider without changing those layers. `RendererSurface` owns touch routing and hosts the compositor; the bridge exposes neither. Android loads the bundled stop catalog and the base and learned road shape bundles off the main thread before reporting `stopCatalog`, `routeShapes` and wire support for `compactMotion`. The base stop source stays in place across selections and language changes; the page sends only active sides and route stop occurrences. Route lines and road-matched bus paths use references, with inline geometry for fallback shapes or an unmatched bundle token. See #274, #312, and [contract §17–§18](renderer-contract.md#18-north-star-the-renderer-owns-static-transit-data-2026-11-30).

## Composition

The overlay and basemap reach the screen in **one buffer**, following the Phase A frame-synchronisation result: a separate overlay view reading MapLibre's live projection trailed the map by 4–9 dp p95 even with an exact camera stamp, because Android can present the two surfaces in different frames.

- MapLibre (`android-sdk-opengl`, pinned; the default artifact is Vulkan) renders into a private `SurfaceTexture` instead of presenting its own `TextureView`.
- A no-draw custom layer (`app/native/frame-stamp`, built against the headers the AAR ships as a prefab module) tags each EGL buffer with a unique presentation timestamp and records the camera matrix it was rendered with. `FrameStamp.read` returns that camera only for an exact timestamp match.
- `Compositor` latches the newest map buffer on its own EGL thread and asks the UI thread to draw `TransitOverlay` with exactly that camera (`StampedCamera`) into a second, hardware-Canvas `SurfaceTexture`. It then draws both into one output `TextureView` buffer and swaps once. `CompositionGate` keeps at most one overlay draw outstanding and holds new map buffers until it is composited, so a composite never mixes cameras.
- Bus, signal and countdown ticks redraw only the overlay against the retained map texture; MapLibre does not render for them. Hidden or backgrounded, the compositor stops accepting work before `MapView` stops.
- An unstamped buffer leaves the last complete composite on screen. 90 consecutive unstamped buffers while the stamp layer is installed, or a posted overlay buffer that never arrives, mark the renderer failed; `RendererMapHost` then recovers, and after its recovery budget reloads onto GL JS. There is no sibling-overlay fallback.

The surface handoff relies on MapLibre 13.8.0's GLES `TextureView` thread reading the `SurfaceTexture` from its view. Re-verify it, the custom-layer ABI and `eglPresentationTimeANDROID` on any SDK upgrade. `getDiagnostics()` adds an Android-only `composition` object (`mapLatches`, `stampMisses`, `composites`, `overlayOnlyComposites`) outside the v1 snapshot type.

Emulator evidence (API 35 x86_64, SwiftShader, 2026-11-30; mechanism only, not device performance): every latched map buffer matched its stamp (zero misses across launch, stop opening, swipes, background and resume). At rest, the stamped projection equals `MapLibreMap.projection` to 0.000 dp flat and at 55° tilt with bearing and asymmetric insets, while during camera animation the UI thread's `cameraPosition` trailed the rendered camera by up to ~150 dp, which is what the old sibling overlay drew with. With the camera idle, 86–94% of composites were overlay-only and fleet/signal ticks produced no basemap frames; the remaining basemap frames followed scene updates and tile loads. Zero map frames, overlay draws or composites while backgrounded.

## Offline and lifecycle

MapLibre uses a 150 MiB persistent ambient cache, a bundled style and sprite, and device CJK fonts. The renderer reports usable only after basemap tile and render evidence. A cold miss leaves the transit and ETA UI available; reconnect retry is bounded. Style/token failures use the last known good artifacts or bundled defaults. Backgrounding and obscuring stop both surfaces; native replacement replays the current desired scene and restores a compatible camera checkpoint. The map has its own location lease; stopping it does not release the rider's foreground location watch or the native reminder's foreground service.

## Build

Build and run the candidate after `npm run setup`, using an emulator or a test install:

```sh
cd app
VITE_ANDROID_NATIVE_RENDERER=1 VITE_DEBUG=1 npm run build
npx cap sync android
cd android
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

The app's native build (NDK 27.2, CMake 3.22.1, entry point `app/native/CMakeLists.txt`) now also builds `libtpbus_frame_stamp.so` (about 11 KB per ABI). The first build needs network access for Gradle's prefab tool.

For deterministic Taipei data, add `VITE_PERF_SCENARIO=general` to the build. The TypeScript v1 wire suite runs in presubmit against both native clients; Android's JVM tests consume the same motion goldens as Swift and TypeScript. Use a native debug build to inspect `window.__tpbus.adapter.tpbusRenderer.getDiagnostics()` from WebView DevTools. The Android-only fields `stopCatalogSides`, `roadShapePatterns` and `transitSourceWrites` report local dataset sizes and writes to each transit source. For bridge measurements, use [the paired trace](../scripts/perf/README.md#the-renderer-bridge-in-a-dev-build-bridge-native-window-mapdraw) with `VITE_PERF=1 VITE_PERF_SCENARIO=sweep VITE_PERF_FLAGS=bridgelog`.


An API 35 emulator sweep (two passes, the same fixture and web bundle before and after) measured bridge payloads before Android attaches basemap style JSON. Boot went from 465 to 15 kB, the two stop phases from 2,107 to 88 kB, and the two route phases from 761 to 113 kB. The candidate loaded 11,609 stop sides and 1,898 road patterns locally, with no shape rejections during the sweep. This measures wire volume, not physical-device latency or energy.

## Device validation and rollout

Before enabling the store candidate, validate on the agreed low-end Android reference and a current Pixel. Phase A proposed the Galaxy A14 LTE (4 GB) and describes the capture method. Use production data for Taipei and New Taipei in Traditional Chinese and English, beyond the deterministic fixtures:

- Compare pan, pinch, rotate, double tap, single transit taps, sheet drags, camera cancellation, and flat/tilted fit with asymmetric insets. Verify padding throughout the animated move, stop priority when a bus passes it, and dense bilingual stop labels and callouts.
- Compare a cold offline start, a warm offline process restart on previously visited streets, and reconnect. Exercise malformed config and generation replacement. Confirm the latest scene and the right camera return, and a running get-off reminder continues to get device fixes and deliver notifications.
- Exercise Battery Saver and disabled animations independently. Capture native and GL JS under the same five workloads in contract §10, including a 30-minute Smart Follow soak. Check zero basemap frames from stationary fleet/countdown changes and zero draws when backgrounded or fully obscured. Verify presented-frame alignment after the composition follow-up, including the worst gesture phases.
- Record CPU/GPU, memory, energy, thermal state, frame timing, and input latency. The composite adds a full-screen GPU pass and a buffer queue per presented frame: Phase A's emulator FrameTimeline put its median frame interval at 26–33 ms, so check presented-frame pacing on the reference devices first and keep the fallback in the Phase A report (render MapLibre into a retained target inside the backend and merge before one swap) ready. Get PM/TL sign-off on the device budgets, 2.5D vehicle quality, label quality, and warm offline usability before rollout.

The cutoff needs a new Play Store binary and the compatible bundled web build because the native fingerprint changes. Use [the release procedure](../../docs/release.md) to bump the required native version and OTA minimum; do not change generated version fields by hand. Keep the current Android GL JS bundle for old binaries and the web/dev targets. For rollout rollback, disable `VITE_ANDROID_NATIVE_RENDERER` in a compatible web build and use the existing release procedure for that same binary line. A failed candidate also makes one session-local reload with GL JS after initialization fails or native recovery is exhausted. Remove the temporary rollout flag only after the Android store path is validated and stable.
