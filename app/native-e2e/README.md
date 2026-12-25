# Native regression gate

The installed Capacitor app on an **iOS Simulator** and an **Android emulator**, driven through its accessibility tree by
[Maestro](https://maestro.dev), on the bundled fixture data, and for the dataset and OTA flows on a local replay server. It complements the browser flows in `app/e2e/` (GL JS in Chromium) and the
host-side Swift/Kotlin unit tests: this is the only automated check of the real native shell, the native renderer on iOS, the native
location and reminder plugins, OS permission prompts and the app lifecycle.

It is not a substitute for hardware: real GPS and compass, lock-screen alert delivery, battery, thermal and frame timing stay with
the physical-device validation work.

## Run it

```bash
cd app
npm run native-e2e                                      # build both test apps, run every flow on every platform available here
npm run native-e2e -- --platform ios --flows launch     # one platform, some flows
npm run native-e2e -- --skip-build                      # reuse the last test builds in native-e2e/out/build
npm run native-e2e -- --build-only                      # only build the test apps (CI builds before it boots the emulator)
npm run native-e2e -- --list                            # the flows, what each covers, where each runs
npm run native-e2e -- --platform android-native         # Android with the native renderer, built with VITE_ANDROID_NATIVE_RENDERER=1
npm run native-e2e -- --flows dataset-refresh --rerecord # download the replay flows' recorded feeds again
```

On GitHub, `ios-sim` and `android-emu` run by hand (Actions, or `gh api -X POST repos/<owner>/<repo>/actions/workflows/<file>/dispatches
-f ref=<branch> -f 'inputs[flows]=route-camera'`) take `flows` (comma-separated names; empty for the usual set) and, on Android,
`builds` (`fixture`, `replay` or `both`: a flow runs only in its own build).

`--platform` takes targets: `ios` (native renderer), `android` (GL JS, as shipped), `android-native` (the native renderer, switched on
at build time until it ships), or `all` (`ios,android`: the shipped pair). Run `android-native` alongside `android` for any change
to the renderer, the bridge or the map's lifecycle, so both Android backends stay covered until GL JS is retired. Flows get
`${PLATFORM}` (ios or android) and `${RENDERER}` (native or gl) to branch on.

Exit status: 1 when a flow failed; 3 when a requested platform could not run (no toolchain or device) or nothing ran, so a script
never reads "tested nothing" as a pass; 130 on Ctrl-C, which writes no `results.json` or `summary.md` for the interrupted run. The run prints, and writes to `native-e2e/out/<time>-<commit>/` (git-ignored):

- `summary.md` and `results.json`: each flow on each platform as **pass**, **FLAKY** (failed, then passed on the retry; `--retries 0`
  turns retries off), **FAIL**, **known issue** (fails the way an open issue named in `flows.mjs` describes, matched on the failure reason; any other failure of
  that flow is a FAIL, and the run says so if it starts passing),
  **unsupported** (the flow cannot run on that platform, with the reason) or **not run** (the toolchain is
  missing here, with the reason). A flow that did not run is never reported as passed. The commit, whether the tree was dirty, the device,
  OS and tool versions are recorded with the results.
- one folder per platform and flow: Maestro's own output and its screenshots on failure (`maestro/`, or `maestro-<phase>/` for a flow
  in phases), JUnit XML, the app's log for the
  flow (`app.log`: the unified log on iOS, logcat on Android), every `map-*.png` the flow took with its detail score, and `failure.png`.

## Setup

| Need                                                                                                                                              | For     | Tested with                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------- |
| Maestro CLI (`curl -fsSL https://get.maestro.mobile.dev \| bash`, installs to `~/.maestro/bin`)                                                   | both    | 2.5.1                                               |
| Xcode with an iOS Simulator runtime, CocoaPods (`npx cap sync ios` once)                                                                          | iOS     | Xcode 26.3, iOS 26.3                                |
| Android SDK with the emulator and one AVD, JDK 21 (as for presubmit: `$TPBUS_JAVA_HOME`, `$JAVA_HOME`, `java_home -v 21` or Android Studio's JBR) | Android | emulator 36.5, Android 17 (API 37) arm64 Play image |

The runner finds or creates its own simulator, **`tpbus-e2e iPhone 16`**, on the newest iOS runtime, so it never disturbs a simulator
you are using. On Android it uses a running emulator, else boots `--avd NAME` (default: the first AVD) headless. It never picks a
physical device. An emulator the runner booted itself is shut down at the end; `--avd NAME` picks that AVD's emulator if it is running.

## What the test build is

`run.mjs` builds the shipped web bundle with one flag, `VITE_NATIVE_E2E=1`, which only switches the app to the bundled fixture data
(`src/main.ts`, as `?fixture` does in a browser): no debug hook, no `window.__tpbus`, no scripted actions. It copies that bundle into
each native project, builds a Debug app (and the replay build, below, when a selected flow needs it) (`xcodebuild` for the simulator, `gradlew assembleDebug`) into `native-e2e/out/build/`, then
puts the plain web build back in `dist/` and the native projects (also on Ctrl-C). `VITE_DEBUG`, `VITE_PERF*`, `VITE_DEMO` and
renderer switches in your shell are left out of both builds. The runner installs only its own builds, so `--skip-build` cannot pick
up an ordinary Debug build on live data, and every flow that opens a stop asserts the fixture banner ("Simulated data, not live
arrival times").

Before each flow the runner uninstalls and reinstalls the app (clean storage, no saved journey, permissions not yet asked), sets
permissions and the simulated position, and starts the app log. Maestro's `launchApp` sets the permissions each flow declares.
Positions are simulated (`simctl location`, `adb emu geo fix`, Maestro's `setLocation` and `travel`); the fixture data covers Xinyi &
Dunhua, so flows start there. No fixed sleeps: steps wait for what they need with timeouts.

**The replay build** (the dataset, OTA and regional-stops flows). Fixture data bypasses both the static dataset download and the OTA
check, so these flows run a second test build: `VITE_NATIVE_E2E=1` plus `VITE_NATIVE_E2E_REPLAY=http://127.0.0.1:47380` and
`VITE_NATIVE_E2E_OTA_KEY`. `src/config.ts` then points the bus-data blob host and the OTA host at the runner's replay server
(`lib/replay.mjs`) and trusts that key instead of the release key; the app takes its ordinary live data path (bundled seed, refresh,
cache) and its ordinary OTA check. Both flags are read only in a `VITE_NATIVE_E2E=1` build, so a store build folds them away (no
replay origin or key in its bundle). The key is an Ed25519 pair the runner makes once and keeps in `out/build/replay-key.json`, beside
the builds that compile its public half in; no key is in the repo. The OTA bundle the server offers is the same replay build one patch
version newer (`VITE_NATIVE_E2E_APP_VERSION`, `vite.config.ts`), zipped as `scripts/ota-publish.mjs` zips `dist/`.

The server listens on loopback only; the Simulator shares the Mac's, and `adb reverse` gives the emulator the same `127.0.0.1:47380`.
It serves the five static feeds a refresh downloads, recorded once from the live blob host into `out/replay-feeds/` and reused after
(`--rerecord` downloads them again; a run on another machine records that day's live data, so the replay is deterministic per
recording, not across machines), and 404 for everything else (ETAs and bus GPS: the flows never read them). Per flow phase the
runner sets the scenario: dataset `newer` (the recording with the stop nearest the simulated position renamed "Dabala Replay Stop", so
a flow can see which dataset the app is on), `corrupt` (each file cut in half, sent whole), `interrupted` (headers for the whole file,
half the body, then the connection drops) or `down` (503); OTA `none`, `incompatible` (a newer bundle whose `minNativeVersion` is
999.0.0) or `newer`. Every request is logged (`replay.json` beside each flow's artifacts), and runner phases wait on or check the
log (`waitFor`, `check` in `flows.mjs`; a `check` first lets held requests arrive, as below).

Two things the replay needs beyond the web bundle, both in the test build only:

- **The updater's transport.** `@capgo/capacitor-updater` refuses plain-http downloads (`httpsOnly`, default on). For the replay build
  the runner sets `httpsOnly: false` in the copy of the Capacitor config that `cap copy` puts in each native project (git-ignored), as
  the updater documents for a loopback server; the next `cap copy` (the runner's restore) puts the repo's config back.
  `capacitor.config.json`, the native projects and store builds keep the default.
- **Network between Maestro phases on Android.** `adb reverse` carries the emulator's connections to the Mac, and it stalls new
  connections in two cases seen while building this: while a Maestro session is connected (requests from the first ~40 s reached the
  server the moment the phase ended; the OTA check's 10 s timeout had expired), and for ~18 s after launch when the tunnel was set up
  before the app was reinstalled. Held connections are not lost: they reach the server later, after the app gave up on them (even the
  previous app's, when the tunnel is set again). So the runner drops and sets the tunnel again after every install and only then
  clears the request log, the replay flows start the app from the runner (`{ launch: true }`) and wait in the runner for the requests
  that matter before handing over to Maestro. A wait counts only requests that arrive after it starts, and before switching a
  scenario the runner lets held requests arrive (`TUNNEL_FLUSH_MS`) and answers them in the old one, so the new scenario answers only
  the app's next attempt. The runner's lines in `maestro.out` carry UTC times to line up with `replay.json`. On
  iOS the Simulator shares the Mac's loopback.

The origin is `127.0.0.1`, not `localhost`: Capacitor's Android WebView treats requests to `localhost` (its own app host) as its own.
An OTA bundle is applied when the app goes to the background (the updater's own rule), so `ota-applied` presses Home before Maestro's
restart, which on its own is a force-stop.

**Blank map.** The map's drawing is not in the accessibility tree (iOS exposes MapLibre Native's view as "Map", Android's GL JS canvas
not at all), so every screenshot a flow names `map-*` must show detail in the map area: the share of 24 px tiles whose luminance varies
(`lib/png.mjs`, threshold `MAP_DRAWN_MIN_DETAIL` = 0.35). Calibrated on this machine: drawn maps score 0.6–1.0 (a route sheet over half
the map 0.6), the loading screen 0.12, a white page 0.

Before each `map-*` screenshot a flow runs `common/map-drawn.yaml`: it asks the runner (over local http, `MAP_WAIT`) until the map area
passes that same test, for at most about 48 s, then waits for the screen to stop changing, then
asks once more (a map that moves to the rider's place can look drawn first and go blank after). Basemap tiles come from the network and
`waitForAnimationToEnd` alone returns while they are still downloading (a loading map does not change on screen); on a CI emulator
they took longer than a flow's own steps. A map that never draws still fails the screenshot check. `maestro.out` notes each wait
(`map wait: detail … after … s`). Run by hand without the runner, the flow skips the ask.

## What runs where

| Flow                   | Covers                                                                                                                                                                               | iOS (native renderer)                                                                     | Android (GL JS)                                                           | Android native renderer (`android-native`)                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `launch`               | cold launch, map drawn, nearby from the simulated position                                                                                                                           | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `stop-journey`         | search, stop, side switch, arrivals, route detail, Back, Close                                                                                                                       | ✓ (side tab)                                                                              | ✓ (side callout on the map: a real map tap)                               | ✓ (side button, by name)                                                                           |
| `map-tap`              | a real tap on a stop symbol opens that stop (the renderer's own hit testing), then Close                                                                                             | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `trip-map`             | a trip planned from your location, the map drawn with its stops and pin (pictures for a person), then Close                                                                          | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `trip-names`           | the names of a planned trip's stops, whole on the map: five trips in two languages, a drag, the sheet up and back (pictures for a person)                                            | ✓ (by name only)                                                                          | not there: `npm run e2e -- plan-trip` covers the web map                  | not there                                                                                          |
| `trip-back`            | Android's own Back during a started trip: the trip goes on behind the map, its pill leads back to it                                                                                 | – (no Back button)                                                                        | ✓                                                                         | ✓                                                                                                  |
| `trip-alert`           | a started trip sets the native get-off alert at the boarding stop; a simulated ride to "Get off next stop"; ending the trip clears it                                                | ✓ (by name only; the alert notification is not checked)                                   | ✓ and the alert notification                                              | ✓                                                                                                  |
| `menu-back`            | Android's Back with the ⋯ menu open closes the menu and stays in the app: the button, and the swipe from either side                                                                 | – (no Back button)                                                                        | ✓                                                                         | ✓                                                                                                  |
| `metro-station`        | three MRT stations opened from search: the card, and the map with the ring, the name and the exits (pictures for a person)                                                           | ✓                                                                                         | ✓                                                                         | unsupported: no MRT layer                                                                          |
| `route-camera`         | a route from search framed whole; a detent change reframes it and back; ◎ on the route moves the map to you; the recenter button moves it again (camera checks below)                | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `route-stop-back`      | a route stop selected, opened as a stop (the camera goes to it), Back: the route's camera as it was left (camera checks below)                                                       | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `location-denied`      | location denied: map with no location-off note, ◎ says "Location not allowed", the way back                                                                                          | ✓ ◎ → "Open Settings"                                                                     | ✓ slashed ◎                                                               | ✓                                                                                                  |
| `location-approximate` | only an approximate location allowed: ◎ shows the area, "Precise Location is off. Turn it on in Settings.", Open Settings                                                            | ✓ a copy of the app that asks for an approximate location (Info.plist)                    | ✓                                                                         | ✓                                                                                                  |
| `location-stale`       | fixes stop arriving: the "you" dot turns from blue to grey 30 s after the last one (a colour check on two screenshots)                                                               | ✓                                                                                         | not run: the emulator repeats its last fix                                | not run                                                                                            |
| `reminder`             | native reminder from the route list, a simulated ride, the native alert, Dismiss                                                                                                     | ✓                                                                                         | ✓ and the notification, gone after Dismiss                                | ✓ and the notification, gone after Dismiss                                                         |
| `reminder-passed`      | the get-off alert unanswered and the bus gone on past the stop: a second alert names the next stop and repeats, then the service ends                                                | – (no list of notifications)                                                              | ✓                                                                         | ✓                                                                                                  |
| `reminder-restart`     | the app process restarted with the reminder on                                                                                                                                       | ✓ journey restored, End works                                                             | ✓ "Tracking stopped" (see below)                                          | ✓ "Tracking stopped"                                                                               |
| `reminder-killed`      | reminder on, the app's process killed in the background: a notification says no alert will come; Dismiss clears it                                                                   | – (no such restart)                                                                       | ✓                                                                         | ✓                                                                                                  |
| `reminder-ended-quiet` | reminder on, the rider stops the app from Android's list of active apps: the back-up alarm starts it, and no notification comes                                                      | – (no such list)                                                                          | ✓                                                                         | ✓                                                                                                  |
| `background-resume`    | background and resume with a stop, then a route open                                                                                                                                 | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `menus`                | Settings: map colours (style rebuild; the map must change colour) and language to Chinese (with a picture) and back; About with the version                                          | ✓ (recoloured in place)                                                                   | ✓                                                                         | ✓                                                                                                  |
| `webview-reset`        | reminder on, the WebView's process killed (as under memory pressure): page back, map drawn, journey reattached, alert still comes                                                    | ✓                                                                                         | ✓ (activity recreated)                                                    | ✓                                                                                                  |
| `portrait`             | a phone turned on its side: the app stays upright, home as it was                                                                                                                    | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `display-settings`     | font size, display size, a turn and a fold while a stop, a route and a plan are open: the app does not start again, the sheet stays, no time is cut; it turns only on a large screen | unsupported: the page does not follow the iPhone text size, and the Simulator has no fold | ✓                                                                         | unsupported: at a new display size this renderer builds itself afresh, which starts the page again |
| `offline-restart`      | warm restart in airplane mode                                                                                                                                                        | unsupported: the Simulator shares the Mac's network                                       | ✓                                                                         | ✓                                                                                                  |
| `regional-stops`       | replay build with a test region laid (`lib/region.mjs`): in Taichung, the region's stops drawn with nothing open; a tap on one opens it                                              | ✓                                                                                         | unsupported: the page draws the stops (browser flow `region-beside-stop`) | unsupported                                                                                        |
| `dataset-refresh`      | replay build: cold launch on the bundled (stale) dataset, refreshed from the host; the newer dataset kept across a restart with the host down                                        | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `dataset-recover`      | replay build: a corrupt download keeps the last good (bundled) dataset in use; the next attempt (1–4 min later) takes the newer one                                                  | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `dataset-interrupted`  | replay build: a download cut off mid-file keeps the last good dataset, and the home sheet says the stop data could not be updated                                                    | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `ota-rejected`         | replay build: a newer OTA bundle that needs a newer native binary is never downloaded, the version is kept; the app-update note, Later                                               | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |
| `ota-applied`          | replay build: a newer OTA bundle is downloaded, runs after a restart, and still running after one past the 30 s `appReadyTimeout` (not rolled back)                                  | ✓                                                                                         | ✓                                                                         | ✓                                                                                                  |

**The simulated ride.** The native matcher takes a fix only within about 12 m of the route's shape and with a realistic accuracy, so
the `reminder` flow rides route 22's own shape (`ROUTE_22_TO_HSNU` in `flows.mjs`), driven by the runner between two Maestro phases:
`simctl location start` on iOS (the Simulator's route playback: a fix a second with speed, course and accuracy) and one `adb emu geo fix`
a second on Android. Maestro's own `travel` command does not work here: on iOS its fixes leave the matcher at "Position uncertain".
The alert is checked in the app (the bar's alerted state: "Get off next", or "Nearly there? Check the stop name" when qualified) and,
on Android, in the notifications the app posted (`dumpsys notification`): there with the alert, gone after Dismiss. Android's event log also says how often the alert sounded or vibrated: three times. iOS has no command-line view of delivered notifications.

**Map tap.** Stop symbols are not in the accessibility tree on any renderer, so `map-tap` taps a screen point: where the launch camera,
at the simulated position, puts the Daan Junior High School stop (its northbound side). The point is calibrated per renderer on the gate's devices (iPhone 16,
the 1080×2400 emulator); on another screen shape, recalibrate from that flow's `map-launch` screenshot. The flow then asserts that
exact stop opened, so a tap that lands elsewhere fails rather than passes.

**Camera checks.** The route camera is not in the accessibility tree either, so `route-camera` and `route-stop-back` compare their own
`map-*` screenshots (`cameraChecks` in `flows.mjs`): over the map between the search bar and the sheet at its middle detent, clear of the
floating buttons (`CAMERA_REGION` in `lib/png.mjs`), the share of 24 px tiles whose mean luminance changed by more than 12 levels. A step that moves the camera
(a route opened, a detent change, ◎, the recenter button, a stop opened) must change at least a third of it; a step that returns to a
frame (the detent back, Back to the route) at most a quarter, which leaves room for a moving bus and labels placed a little
differently. The recenter button is "Recenter on the next bus": with a live bus on route 22 (the fixture build reads live GPS) it follows
the bus rather than framing the route, so it is checked only for moving the map. Every share is written to `camera-checks.txt` beside the flow's screenshots. The checks say the camera moved or came back,
not where to: what a frame holds is asserted in the browser flows (`e2e/route-camera.mjs`, `route-detents.mjs`, `stop-route-back.mjs`),
through `window.__tpbus`, which this build does not have.

**WebView reset.** Under memory pressure the OS kills a WebView's content process while the app lives on. The runner does the same
between phases: on iOS it kills the app's WebContent process (a host process under the device's `launchd_sim`); on Android, where the
Play emulator image has no root, it sends `Page.crash` through the Debug build's DevTools socket.

**Display settings.** `display-settings` changes the emulator's settings between phases, as Settings, a turn or a fold does (`settings put
system font_scale`, `wm density`, `wm size`), then asks the page itself, through the Debug build's DevTools socket, whether it is still
the page it was (a marker on `window`), with the sheet open, larger text and no time cut (`e2e/large-text-lib.mjs`, shared with the
browser flow `large-text`, which can only imitate Android's text size). The runner puts the display back after every attempt.

**Restart on Android.** Maestro stops an Android app with a force-stop, which also ends the foreground service that tracks the ride, so
the flow asserts the honest outcome ("Tracking stopped", Dismiss). A process the OS kills while the service runs is not reproduced.

**Findings from building this gate** (left for their own issues):

- Fixed: on iOS, Map colours did not change the native map; the page now sends the theme's colours and the renderer sets them on its style.
- Fixed: on Android a WebView renderer crash took the whole app down. Capacitor's `Bridge.Builder` replaced the listener list a
  plugin added from `load()`, so `onRenderProcessGone` reached no handler; the renderer plugin now adds its listener after the bridge is
  built, destroys the crashed WebView and recreates the activity. On iOS the page reloads and reattaches to the journey.
- Fixed in the markup: on Android's WebView a button with `aria-pressed` (the boarding-side buttons, the route list's bell) or the
  ⋯ menu button lost its `aria-label` in the accessibility tree (UIAutomator saw an unnamed ToggleButton). The name is now visually hidden
  text in the button, which Android keeps, and the flows select all three by name on both platforms. The other toggles (the search
  box's keypad switch, the stop sheet's ☆, the follow button) are named the same way (`src/ui/button-name.ts`), and the browser flow
  `control-names` checks in Chromium's accessibility tree that each takes its name from its text, never an aria-label. Whether
  TalkBack reads them as expected still needs a check on a device.
- On `android-native`, stops are drawn as small dots, not the bus pictograms iOS and GL JS draw.
- On the iOS 26.3 Simulator, the ⋯, ◎ and ✕ button glyphs drew as the missing-glyph box: they are SVG icons now (`src/ui/icons.ts`).
- The iOS app log (`app.log`) is the unified log: native lines, not the WebView console, which Capacitor prints to stdout. On the CI
  simulator its `log stream` once went silent about a second in, for every flow of a run (#85); the runner restarts a stream that ends
  or writes nothing for 30 s, and notes each restart in the log.

Not covered here, and where it is covered instead:

- **Notification delivery on the lock screen, Live Activity, real background location over minutes:** real device.
- **Live ETAs and bus GPS:** the fixture build simulates them and the replay build does not serve them.
- **Following a bus (the follow camera):** it needs a next bus on the route, from bus GPS that agrees with the ETAs. The fixture build
  reads the live bus GPS (only `?fixture` in a browser has the bundled empty feeds), so whether a bus is there depends on the time of
  day, and the replay build serves no GPS or ETAs; the app takes no URL parameters here, so `?replay` sessions do not reach it. The
  browser flows cover it (`smart-follow`, `ride-off-route`).
- **A stored dataset turning a day old (the 24 h refresh), and a rejected (too small or shifted) dataset:** the Simulator shares the
  Mac's clock and the Play emulator image has no root to set its own, and the gate adds no clock hook to the app; the refresh timing and
  validation are unit-tested (`tests/` on `src/data/cache.ts`). The dataset flows start from a clean install, whose bundled seed always
  refreshes.
- **Why an OTA bundle was not taken.** `ota-rejected` sees the app-update note, which only a signed manifest refused for its native
  version shows (`otaVerdict` `needs-native`), so it tells that from "manifest not accepted"; `ota-applied` stays its positive control. A manifest naming the version already running (no download) is unit-tested (`tests/ota.test.ts`), not replayed.
- **OTA from the real host, a real signed release, rollback of a bundle that fails to start, and channels:** the replay offers a bundle
  signed with the run's own key; `scripts/ota-publish.mjs` and `src/ota.ts` decisions are unit-tested.
- **The basemap settling on a slow network:** a basemap that takes longer than the map wait (about 48 s, "Blank map") fails the
  `map-*` check, and the retry usually passes (reported as FLAKY, never as a pass). The failure names the basemap requests the app
  logged as failed (on the CI simulator, the tile host timing out for a minute or more).
- **A tap soon after launch that does not take** on the slow CI devices (the search box on iOS, the ⋯ menu on both; #84): the flows
  tap again until the next screen shows: the search box until search is engaged (`common/search.yaml`), the ⋯ button until the
  item shows, only while it does not (`common/menu.yaml`; a tap on an open menu would close it), ◎ until the
  system's prompt or the card shows (`location-approximate.yaml`), and the alert's ✕ until the bar is gone (`reminder-dismiss.yaml`: a press held up on the iPhone simulator was no click to the page).
- **Gestures and typing on the slow Android emulator** (#86): a swipe that did not raise the route sheet (`common/start-reminder.yaml`
  now swipes from the sheet's handle and tries again until the journey bar shows), and a query retyped key by key that came out
  mangled (`common/retype.yaml` now empties the box with its ✕ first). Text typed before the box has the focus is lost, and the
  focus came up to 2.4 s after typing began in the runs looked at ("ongshan" for "Longshan"): `common/search.yaml` waits for the focus,
  then checks the box holds the whole query. The planner's field (`trip-map`, `trip-back`) is still typed in without that wait.
- First-attempt failures seen while building the replay flows: the newer dataset not yet in Android's search
  when the flow looked (`dataset-refresh`, `dataset-recover`, once each), and on iOS a Simulator SpringBoard crash and an app that was
  not running right after a restart (once each; both passed on the retry and in two more runs without retries).
- **The iPhone's home screen where the app should be, between two Maestro files of a flow** (`webview-reset`, `reminder`), always as
  one Maestro session ends. Once a crash report showed the simulator's SpringBoard crashing in `XCTAutomationSupport`, the library XCTest
  loads into every process, and the app lived on. Twice the app's own log stopped at that moment, so its process seems to have ended, with
  no crash report kept: the cause is open. A failed iPhone attempt now keeps the simulator's crash reports (`*.ips`) beside its log,
  names them in its reason, and says when the app was not running.

## Adding a flow

Write `flows/<name>.yaml` (plain Maestro; branch on `platform:` with `runFlow: when:`; shared steps are in `flows/common/`), add it to
`FLOWS` in `flows.mjs` with what it covers, its platforms (and why not the others), its starting permissions and position, and any
`phases` (Maestro files with runner steps between them) or `after` check, and add a row above. A flow that needs the live data path
or the OTA check declares `replay` (its starting scenarios) and runs on the replay build; see "The replay build" for why its phases
launch the app from the runner. Select elements by their
accessible name (the name the app already gives screen readers; on a toggle or ⋯ it is visually hidden text, since Android's WebView
drops those buttons' `aria-label`), not by position. iOS does not carry DOM ids; Android's
WebView does (as the resource id), so an Android-only branch may use `id:` where Android drops the name. Take a `map-*` screenshot wherever the map should be drawn, after `runFlow: common/map-drawn.yaml` so the tiles are in.
Never run two Maestro sessions against the same device at once.
