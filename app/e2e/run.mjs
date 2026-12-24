// Browser flow suite (post-submit): starts the Vite dev server, runs each flow in headless Chromium
// against fixture data, and exits non-zero if any flow fails.
//   npm run e2e                 # all flows
//   npm run e2e -- smoke        # flows whose name contains "smoke"
//   npm run e2e -- smoke,bus    # flows whose name contains any of them (postsubmit --flows passes this)
//   npm run e2e -- --shard=2/6  # the second of six balanced parts (e2e/shard.mjs; the public repo's CI runs one per job)
//   npm run e2e -- --retries=1  # a failing flow gets one more attempt; one that then passes is FLAKY, not ok (e2e/flow-report.mjs)
//   npm run e2e -- --renderer=gl # the app on a map backend (src/app/platform.ts: native, gl; the default is the app's own, gl in a
//                                 # browser since step 3.6d): the dev server runs with VITE_MAP_BACKEND, so a flow's own page loads and
//                                 # reloads keep it
//   npm run e2e:coverage        # also record which app lines each flow runs (e2e/coverage-hook.mjs, e2e/coverage-report.mjs);
//                               # `npm run coverage` first adds unit-test coverage to the report. Flows run slower this way.
// Chromium: $CHROME, else Playwright's cached build. Screenshots go to e2e/out/ (gitignored), and so does summary.json: each flow's
// status (pass, partial, flaky, fail, skipped with its reason) and attempt times. Each failed attempt's output is kept in e2e/out/attempts/.
// A flow reports a check it cannot run here with a `not-run: <reason>` line (the flow is PARTIAL), or, when it can run none of them,
// with that line and exit code 77 (SKIPPED); e2e/flow-report.mjs. Neither fails the run, and neither reads as a pass.
// `?fixture` draws no base map (empty tiles); flows that check it add `&tiles` and read tiles.openfreemap.org, and without network
// that map is blank but the flows still run.
// Coverage removed in the 2026-11-25 cleanup (flows that no longer matched the UI) is tracked in the project's earlier coverage issues.
//
// How the flows reach the map (the GL JS retirement closed with step 3.7, which deleted AppMap = MapAdapter and the `gl-legacy` backend):
// - Product flows, renderer-neutral: they read the map only through `window.__tpbus.view` (ui/view-hook.ts), plus `view.gl` (the raw
//   GL JS map) for marked checks of how GL JS draws, by layer id: smart-follow, low-power-ride, ride-off-route,
//   direction-switch, route-branches, label-stability, heading-follow-ease, stop-source-retained. Not yet fully neutral:
//   label-stability (the page's label overlay, view.stopLabels()) and low-power-ride (the bus canvas and its quiet time,
//   view.fleet*/signalBadges) read web-overlay internals through the hook. Also through the hook only: route-fallbacks
//   (view.routeScene, view.camera), map-colours (view.mapThemes), and with marked `view.gl` drawing checks tsdm-signal-heads
//   (view.signalsLoaded, view.jumpTo, view.project) and cjk-label-fonts (the glyphs GL JS loaded).
// - Flows that read the camera through `view` and check GL JS drawing through `view.gl` (layer ids, sources, feature state, MapLibre's
//   tiles): zero-state-sheet, stop-reveal, double-tap-hold, stop-data-memory, stop-open-memory (its heaps over raw CDP), ride-reminder,
//   failed-tile-retry, tile-fallback. map-card-chooser reads only `view`; locate-fab and nearby-journey ask `__tpbus.diagnostics.cameraAnimating()`
//   for AppCamera's own tweens, and tsdm-signal-heads asks `diagnostics.signalFeatures()` and `diagnostics.actions.dropSignalDirections()` for the signal coordinator's heads.
// - GL mechanics flows, GL-specific throughout: they read the GL JS backend's own objects (the MapLibre map, GlScene's stop, side label,
//   bus and signal layers) through `view.gl` and `__tpbus.diagnostics.gl()` (app/gl-diagnostics.ts): style-rebuild,
//   empty-overlay-sources (with bus-sources-idle's empty bus sources folded in), launch-grid, camera-settle (the signal and stop layers acting once
//   per settle), marker-subpixel (the side label pills, which GL keeps as DOM markers), and ride-off-route's one marked check (the bus
//   layer's drawn ridden bus). Retired with MapAdapter in step 3.7 (dispositions approved in the GL JS retirement, 2026-12-04):
//   bus-canvas-sync (its guarantee is BusLayer's unit check, tests/bus-layer.test.ts "draws a camera move with the map paint that
//   shows it"), bus-sources-idle (folded into empty-overlay-sources) and scene-paint-clock (the stop view's stylisation, dropped in 3.6d).
//   launch-grid, retired then too, came back with the grid on gl (backends/gl-js/launch-grid.ts), its checks through `diagnostics.gl()`.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultBrowser } from './default-browser.mjs';
import { failureLine, flowStatus, notRunReasons, NOT_RUN_EXIT, parseRetries, summarize, summaryText } from './flow-report.mjs';
import { forceStopFlow, stopFlow } from './flow-stop.mjs';
import { shardOf } from './shard.mjs';

const FLOWS = [
  ['smoke', 'e2e/smoke.mjs', '/?fixture'], // search -> stop -> sheet detents -> tabs -> route sheet
  ['favourites-flow', 'e2e/favourites-flow.mjs', '/'], // home stop open/save
  ['saved-stop-refresh', 'e2e/saved-stop-refresh.mjs', '/'], // a saved side reopens from 已加星號 with its source clock; ↻ keeps rows while loading, a lasting result state, focus on ↻
  ['zero-state-sheet', 'e2e/zero-state-sheet.mjs', '/'], // launch ranking, carousel pan, search this area, heights, tabs, Back, put away and back (#465)
  ['home-offline', 'e2e/home-offline.mjs', '/'], // no signal: home's times stay and say how old they are; back online it asks at once; a finger resting after a scroll holds it
  ['ota-hold-back', 'e2e/ota-hold-back.mjs', '/'], // Android: an OTA bundle needing a newer binary is never downloaded; the bilingual update note with the Play link, Later, gone after the store update; a compatible one is taken
  ['route-keypad', 'e2e/route-keypad.mjs', '/'], // bus route keypad keys, suffix/⌫, 幹線 picker, Escape order, keyboard switch, side setting, nearby
  ['search-composing', 'e2e/search-composing.mjs', '/'], // search and the planner's search while an input method composes: Latin letters are searched, 注音 and 倉頡 wait for the character, 拼音 settles; the composition and the focus stay
  ['focus-loss', 'e2e/focus-loss.mjs', '/'], // focus survives refresh
  ['keyboard-journey', 'e2e/keyboard-journey.mjs', '/'], // keyboard-only journey via the ⋯ menu, 44 px targets, 320 px / 200% reflow, both languages
  ['a11y-axe', 'e2e/a11y-axe.mjs', '/?fixture'], // #10: axe-core (no serious/critical) on home, search, stop, route, ⋯, favourites, About, reminder in both languages; keyboard walk with focus rings
  ['stop-route-back', 'e2e/stop-route-back.mjs', '/'], // #52: Stop → Route → Stop → Back → Back restores route and stop as left
  ['back-vs-close', 'e2e/back-vs-close.mjs', '/'], // #52: Back keeps history, ✕ / ⋯ 已加星號的站牌 clear it; Search → stop → route → Back lands on the stop; system Back releases at the root
  ['back-escape-parity', 'e2e/back-escape-parity.mjs', '/'], // #639: Escape and system Back close the same layer (route loading, dropdown, ⋯ menu, home sheet, a dropped pin's card); Escape on the free map is a no-op
  ['back-restore', 'e2e/back-restore.mjs', '/'], // #52: camera, detent, card/list scroll and focus restored by Back
  ['stop-cards-held', 'e2e/stop-cards-held.mjs', '/'], // a finger resting on a stop's cards after a drag holds their order through new times; they sort once it lifts, also when its card is gone
  ['route-entry-exit', 'e2e/route-entry-exit.mjs', '/'], // a #/route link with no stop of yours, Back out of it to the root; every route exit clears the route's map chrome
  ['route-detents', 'e2e/route-detents.mjs', '/'], // route sheet detents on phone, compact and landscape in both languages: content, pinned ETA honesty, drags, keys, 44 px targets
  ['route-rows', 'e2e/route-rows.mjs', '/'], // arrival-card entry; row select/expand, map-aware row camera; focus, reveal and scroll restore across detents and re-renders
  ['route-camera', 'e2e/route-camera.mjs', '/'], // padding follows the sheet and rotation; a pan holds the camera until recenter; long-route truncated/partial/whole-route states
  ['route-map-sync', 'e2e/route-map-sync.mjs', '/'], // route overlay matches the list; marker taps select and reveal rows (half, full, peek); off-route stop prompt
  ['stop-bus-feed-recovery', 'e2e/stop-bus-feed-recovery.mjs', '/'], // live bus feed fails, backs off and recovers on an open stop
  ['replay', 'e2e/replay.mjs', '/'], // ?replay=&speed=: the page's clock is the session's at ×5; a stop's ETAs come from the session, labelled simulated, and change when it does
  ['device-clock', 'e2e/device-clock.mjs', '/'], // #263: a fast page clock reads 裝置時間快了約 N 分鐘, not 資料過舊; the trusted clock is asked only when stale, once
  ['data-failures', 'e2e/data-failures.mjs', '/'], // failed poll keeps rows + countdown, reconnect retries at once, late replies dropped, lost reply times out
  ['retry-asks-now', 'e2e/retry-asks-now.mjs', '/'], // downloads blocked while online: 重試 and ↻ ask at once when the line is back, and say so; ten quick presses start one or two downloads
  ['cold-start-no-data', 'e2e/cold-start-no-data.mjs', '/'], // no cache, seed or network: error panel, failed retry, retry loads the seed
  ['first-fetch-retry', 'e2e/first-fetch-retry.mjs', '/'], // a stop's first fetch fails: the 10 s tick moves the retry countdown with no request; one retry at the deadline
  ['cache-upgrade', 'e2e/cache-upgrade.mjs', '/'], // old Chinese-only cache + feeds down → cache-migrated; feeds back → bilingual refresh, ids kept; offline relaunch from cache (feeds served locally)
  ['route-arrivals', 'e2e/route-arrivals.mjs', '/'], // route sheet arrivals
  ['direction-switch', 'e2e/direction-switch.mjs', '/'], // direction switch keeps the matching stop
  ['stop-reveal', 'e2e/stop-reveal.mjs', '/'], // an off-screen stop reveals the map at the stop
  ['double-tap-hold', 'e2e/double-tap-hold.mjs', '/'], // the second touch of a double tap is kept from iOS's gestures
  ['region-beside-stop', 'e2e/region-beside-stop.mjs', '/'], // a county's stops arriving under an open stop: neighbours drawn, sheet unchanged, whole on close
  ['launch-other-city', 'e2e/launch-other-city.mjs', '/'], // opened in another city: the map goes to the real position and its county's stops load; a map in use stays, the sheet follows
  ['stop-data-memory', 'e2e/stop-data-memory.mjs', '/'], // lanes from shard files; a refresh releases the old stop data
  ['stop-open-memory', 'e2e/stop-open-memory.mjs', '/'], // #167: ten stop open/close cycles give back their DOM, listeners, map style and JS heap (page + workers)
  ['ride-off-route', 'e2e/ride-off-route.mjs', '/'], // a followed bus off its route keeps the route (muted) and your stop
  ['smart-follow', 'e2e/smart-follow.mjs', '/'],
  ['stop-events', 'e2e/stop-events.mjs', '/'], // live stop events (A2) on the route view: a bus reporting it left the selected stop stops being the next bus; earlier, older, other-direction and stale-copy events never clear it; ?fixture asks no live feed host
  ['low-power-ride', 'e2e/low-power-ride.mjs', '/'], // low-power follow: flat top-down ride, context loss, pinch, lost GPS, normal ride unchanged
  ['control-names', 'e2e/control-names.mjs', '/?fixture'], // #449: ⋯ and the toggles (keypad switch, ☆, sides, bell) are named by their text in Chromium's accessibility tree, never aria-label (Android's WebView drops it)
  ['ride-reminder', 'e2e/ride-reminder.mjs', '/?fixture'], // journey mode on the simulated runtime (?ridesim): bell, inline problems, bar, End/Undo, tap, variants
  ['ride-reminder-sequence', 'e2e/ride-reminder-sequence.mjs', '/?fixture'], // alert path on the simulated runtime: start, stop sequence, End, Undo, one alert (shared scenario)
  ['journey-replay', 'e2e/journey-replay.mjs', '/'], // ?replay=journey&ridesim: the kernel's Start → alert scenario in the page: two candidate routes, commit, bell, the device track to one alert
  ['route-branches', 'e2e/route-branches.mjs', '/'], // merged-branch tags and dashes; a loop square selects the later visit
  ['route-fares', 'e2e/route-fares.mjs', '/'], // Route info's fare rows: nothing downloaded until it opens; fare type, adult price, each direction's fare zone, both languages
  ['route-timetable', 'e2e/route-timetable.mjs', '/'], // Today's timetable: no download until opened, fixture departures by branch apart from the live list, kept open through a re-render
  ['route-fallbacks', 'e2e/route-fallbacks.mjs', '/'], // route loading, absent route, ETA failure + retry, index refresh removing a direction or the route, offline reopen
  ['label-stability', 'e2e/label-stability.mjs', '/'], // stop-view direction labels hold still through unchanged-scene refreshes
  ['source-scope', 'e2e/source-scope.mjs', '/'], // source scope in search, route, About and nearby, both languages
  ['language-switch', 'e2e/language-switch.mjs', '/'], // language switch from the menu and About, saved across reload, bilingual search, stop and route sheets
  ['focus-ring-touch', 'e2e/focus-ring-touch.mjs', '/'], // after taps (⋯ menu open and close, refocus on return, typing in search) no focus ring; Tab brings rings back
  ['plan-trip', 'e2e/plan-trip.mjs', '/'], // trip planner: picker, plan from your location, ⇅, a ride and Back, Start and ending the trip
  ['plan-doors', 'e2e/plan-doors.mjs', '/'], // the ways into the trip planner: the arrow in the search bar, on a search row and on a stop card, by where the rider is
  ['trip-back', 'e2e/trip-back.mjs', '/'], // Back during a started trip: it goes on, with its pill over the map or a stop as the way back
  ['trip-current', 'e2e/trip-current.mjs', '/'], // a started trip after a phone lock, and as its bus comes and goes with or without the rider
  ['trip-picked', 'e2e/trip-picked.mjs', '/'], // a started trip stays the slower option its rider picked, refresh after refresh
  ['plan-before-index', 'e2e/plan-before-index.mjs', '/'], // the planner opened before the stop index is in says it is planning, then plans by itself
  ['large-text', 'e2e/large-text.mjs', '/'], // text at 1.3 (Android's font size setting) on home, stop, route and plan, both languages: no time is cut
  ['menu-experiments', 'e2e/menu-experiments.mjs', '/'], // ⋯ menu keyboard, Experiments tabs and switches (saved), About version taps and language button
  ['map-colours', 'e2e/map-colours.mjs', '/'], // Map colours presets for the map and the stop view, applied, saved across reload
  ['map-card-chooser', 'e2e/map-card-chooser.mjs', '/'], // overlapping stops open the chooser card; ✕, a bare-map tap and a choice
  ['cjk-label-fonts', 'e2e/cjk-label-fonts.mjs', '/'], // Chinese map labels upright, in Traditional Chinese faces (live tiles)
  ['stop-source-retained', 'e2e/stop-source-retained.mjs', '/'], // stop selection/GPS/language and style recovery leave the stop catalog in place
  ['style-rebuild', 'e2e/style-rebuild.mjs', '/'], // the map keeps its state when MapLibre rebuilds the style (lost WebGL context, restarted workers)
  ['heading-follow-ease', 'e2e/heading-follow-ease.mjs', '/'], // 3D follow: a compass turn is one map movement; a drag takes over
  ['nearby-journey', 'e2e/nearby-journey.mjs', '/'], // ◎ nearby with a fake device: ranking, centring, dot, nearest side, failure hints, launch fix
  ['locate-fab', 'e2e/locate-fab.mjs', '/'], // ◎ cycle free → centred → 3D → 2D with a fix and compass; ◎ in a route moves the map, stays in the route
  ['failed-tile-retry', 'e2e/failed-tile-retry.mjs', '/'], // base tiles that failed to download come back with the network
  ['tile-fallback', 'e2e/tile-fallback.mjs', '/'], // the primary tile host down: the map draws from the fallback host, with few requests
  ['camera-settle', 'e2e/camera-settle.mjs', '/'], // stop labels and signals act once when the app's camera animation settles, not per frame
  ['empty-overlay-sources', 'e2e/empty-overlay-sources.mjs', '/'], // empty overlay and bus sources load no tiles; a stop and a route still draw
  ['tsdm-signal-heads', 'e2e/tsdm-signal-heads.mjs', '/?fixture'], // TSDM heads drawn per approach from z16 (none below), chevrons at z18, realistic at z19, the approach card and its ring, no page errors
  ['launch-grid', 'e2e/launch-grid.mjs', '/'], // a slow launch's grid under the base map, gone when tiles load, on the first move or at the tile cap; never during the splash fade
  ['marker-subpixel', 'e2e/marker-subpixel.mjs', '/'], // drawer movement preserves map framing until release; side pills stay on the map
  ['long-task-guard', 'e2e/long-task-guard.mjs', '/'], // no main-thread task over 600 ms from ready through search, stop, route (bundled seed, no feeds); timing budgets run nightly
];
/**
 * Flows that need data the public app repo leaves out: there they are skipped and named, never counted as passing.
 * Paths are from app/. `public/map` is the full base style's sprite and fonts, which the public repo's stand-in style has none of.
 */
const NEEDS = {
  'cache-upgrade': 'tests/fixtures/two-city', // New Taipei rows
  'tsdm-signal-heads': 'public/geo/signal-direction.json',
  'camera-settle': 'public/geo/signal-direction.json',
  'cjk-label-fonts': 'public/map', // only base-map styling: the full style's label font stacks and its bundled glyph files
};
const PORT = Number(process.env.E2E_PORT || 5299);
const args = process.argv.slice(2);
const coverage = args.includes('--coverage');
const filter = args.find(a => !a.startsWith('--'));
const covDir = fileURLToPath(new URL('out/coverage/', import.meta.url));
const outDir = fileURLToPath(new URL('out/', import.meta.url));
const summaryFile = outDir + 'summary.json';
const attemptsDir = outDir + 'attempts/';
// An earlier run's summary or failed-attempt logs must never read as this run's, whichever way this one ends.
fs.rmSync(summaryFile, { force: true });
fs.rmSync(attemptsDir, { recursive: true, force: true });
fs.rmSync(outDir + 'page-errors/', { recursive: true, force: true }); // e2e/error-guard-hook.mjs writes there
const shardSpec = args.find(a => a.startsWith('--shard='))?.slice('--shard='.length);
const renderer = args.find(a => a.startsWith('--renderer='))?.slice('--renderer='.length);
let retries = 0;
/** Writes e2e/out/summary.json (flow-report.mjs), also when this run ends early. */
const writeSummary = (ran, skippedFlows, error) => {
  fs.mkdirSync(outDir, { recursive: true });
  const summary = summarize(ran, skippedFlows, {
    ...(shardSpec ? { shard: shardSpec } : {}),
    ...(renderer ? { renderer } : {}),
    retries,
    ...(error ? { error } : {}),
  });
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n');
  return summary;
};
/** Exits after saying why, with a summary that says the run ended early. */
const endEarly = (message, skippedFlows = []) => {
  console.error(message);
  writeSummary([], skippedFlows, message);
  process.exit(1);
};
try {
  retries = parseRetries(args);
} catch (err) {
  endEarly(err instanceof Error ? err.message : String(err));
}
if (renderer !== undefined && !['gl'].includes(renderer)) endEarly(`--renderer=${renderer}: gl (native runs on a device)`);
// A failed attempt's coverage would count as covered lines.
if (coverage && retries) endEarly('--retries and --coverage do not go together: a failed attempt would add its lines to the report');
const flowEnv = { ...process.env };
const browser = defaultBrowser(); // no $CHROME and no Playwright download: the installed Chrome (macOS)
if (browser) {
  flowEnv.CHROME = browser;
  console.log(`$CHROME is not set: the flows use ${browser}`);
}
const hook = name => ` --import ${JSON.stringify(fileURLToPath(new URL(name, import.meta.url)))}`;
// Every flow fails on an uncaught page error it does not expect (e2e/error-guard-hook.mjs, e2e/page-errors-allowed.mjs).
flowEnv.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''}${hook('error-guard-hook.mjs')}`;
if (coverage) {
  fs.rmSync(covDir + 'raw', { recursive: true, force: true });
  flowEnv.E2E_COV_DIR = covDir + 'raw';
  flowEnv.NODE_OPTIONS += hook('coverage-hook.mjs');
}
const wanted = (filter ?? '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const matched = FLOWS.filter(([name]) => !wanted.length || wanted.some(w => name.includes(w)));
if (!matched.length) {
  // A mistyped filter must not read as a pass ("all 0 flows passed").
  endEarly(`no flow matches "${filter}". Flows:\n${FLOWS.map(([name]) => `  ${name}`).join('\n')}`);
}
const missing = ([name]) => NEEDS[name] && !fs.existsSync(fileURLToPath(new URL(`../${NEEDS[name]}`, import.meta.url)));
const skipReason = ([name]) => `needs app/${NEEDS[name]}, which this checkout does not have`;
let skipped = matched.filter(missing);
const runnable = matched.filter(f => !missing(f));
let flows = runnable;
if (shardSpec !== undefined) {
  try {
    flows = shardOf(runnable, shardSpec);
    // Each skipped flow is reported by one shard, as each flow is run by one.
    skipped = shardOf(skipped, shardSpec);
  } catch (err) {
    endEarly(err instanceof Error ? err.message : String(err));
  }
}
const skippedFlows = skipped.map(f => ({ name: f[0], reason: skipReason(f) }));
for (const { name, reason } of skippedFlows) console.log(`skip ${name}: ${reason}`);
// Nothing ran, which is not a pass.
if (matched.length && !runnable.length) endEarly(`no flow ran: all ${matched.length} need data this checkout does not have`, skippedFlows);
if (shardSpec !== undefined) {
  // An empty shard is not a pass either: fewer runnable flows than shards.
  if (!flows.length) endEarly(`shard ${shardSpec} has no flows: only ${runnable.length} to share`, skippedFlows);
  console.log(`shard ${shardSpec}: ${flows.map(([name]) => name).join(', ')}`);
}

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: 'ignore',
  env: renderer ? { ...process.env, VITE_MAP_BACKEND: renderer } : process.env,
});
if (renderer) console.log(`map backend: ${renderer} (VITE_MAP_BACKEND)`);
const base = `http://127.0.0.1:${PORT}`;
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try {
    up = (await fetch(base)).ok;
  } catch {
    await new Promise(r => setTimeout(r, 500));
  }
}
if (!up) {
  vite.kill();
  endEarly(`dev server did not start on ${base}`, skippedFlows);
}

// A flow that hangs (a frozen headless page never answers page.evaluate, which has no timeout of its own) fails after this long
// instead of stalling the run. The slowest flow (style-rebuild) takes about 3.5 minutes. E2E_FLOW_TIMEOUT_S overrides it.
const timeoutS = Number(process.env.E2E_FLOW_TIMEOUT_S);
const FLOW_TIMEOUT_MS = (Number.isFinite(timeoutS) && timeoutS > 0 ? timeoutS : 600) * 1000;
let current = null;
let aborting = false;
const ran = [];
/** Flows finished, run or skipped at run time. */
let done = 0;
/** The flow being run and its attempts so far, for a summary written on an interrupt. */
let inProgress = null;
// Ctrl-C, or CI cancelling the job: stop the running flow and its browser (flows run detached, so the signal does not reach them by
// itself), then the dev server, then exit as the signal would.
for (const [sig, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
])
  process.on(sig, async () => {
    if (aborting) {
      // A second Ctrl-C: do not wait for the browser to close.
      if (current) forceStopFlow(current.child);
      vite.kill();
      process.exit(code);
    }
    aborting = true; // the loop below starts no further flow
    if (current) await current.stop();
    vite.kill();
    const cut = inProgress ? [{ ...inProgress, interrupted: true }] : [];
    writeSummary([...ran, ...cut], skippedFlows, `interrupted (${sig}) after ${done} of ${flows.length} flows`);
    process.exit(code);
  });
/** One attempt at a flow: whether it passed, its time, why it failed and the end of its output. */
async function attempt(file, path) {
  const t0 = Date.now();
  // Its own process group, so a timeout reaches the flow and anything it spawned.
  const child = spawn(process.execPath, [file, base + path], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: flowEnv,
    detached: process.platform !== 'win32',
  });
  let out = '';
  child.stdout.on('data', d => (out += d));
  child.stderr.on('data', d => (out += d));
  let timedOut = false;
  let stopping;
  let stopFinished;
  const stopped = new Promise(resolve => (stopFinished = resolve));
  const stop = () =>
    (stopping ??= stopFlow(child).then(confirmed => {
      stopFinished({ code: null });
      return confirmed;
    }));
  current = { child, stop };
  const exited = once(child, 'exit').then(([code]) => ({ code }));
  const timer = setTimeout(() => {
    timedOut = true;
    void stop();
  }, FLOW_TIMEOUT_MS);
  const { code } = await Promise.race([exited, stopped]);
  clearTimeout(timer);
  if (aborting) await new Promise(() => {}); // the signal handler ends the run
  const cleanup = (await stopping) !== false;
  if (!cleanup) {
    // If the OS did not close it, don't let the child or its pipes stall the run.
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
  current = null;
  const seconds = (Date.now() - t0) / 1000;
  const notRun = code === NOT_RUN_EXIT && !timedOut;
  const ok = (code === 0 || notRun) && !timedOut;
  const why = ok ? undefined : timedOut ? `timed out after ${FLOW_TIMEOUT_MS / 1000}s` : (failureLine(out) ?? `exit ${code}`);
  const detail = [
    timedOut ? `timed out after ${FLOW_TIMEOUT_MS / 1000}s (E2E_FLOW_TIMEOUT_S)` : '',
    cleanup ? '' : 'process tree cleanup could not be confirmed',
    out.split('\n').slice(-25).join('\n'),
  ]
    .filter(Boolean)
    .join('\n');
  return { ok, seconds, why, timedOut, detail, out, notRun };
}

const annotate = process.env.GITHUB_ACTIONS === 'true'; // flaky flows also get a warning on the CI run's page
for (const [name, file, path] of flows) {
  const attempts = [];
  inProgress = { name, attempts };
  let last;
  for (let i = 0; i <= retries; i++) {
    const a = (last = await attempt(file, path));
    attempts.push({ ok: a.ok, seconds: a.seconds, ...(a.why ? { why: a.why } : {}) });
    if (a.ok) break;
    // A failed attempt is always shown, and its whole output kept (a retry overwrites the flow's screenshots), also when a retry
    // then passes. A hang is not retried: a second one would take the job's time to report it (E2E_FLOW_TIMEOUT_S).
    fs.mkdirSync(attemptsDir, { recursive: true });
    fs.writeFileSync(`${attemptsDir}${name}-attempt${i + 1}.log`, a.out);
    const retry = i < retries && !a.timedOut;
    const label = retry ? `RETRY ${name}: attempt ${i + 1}/${retries + 1} failed` : `FAIL ${name}`;
    console.log(`${label} (${a.seconds.toFixed(1)}s)\n${a.detail}`);
    if (!retry) break;
  }
  inProgress = null;
  const s = attempts.reduce((t, a) => t + a.seconds, 0).toFixed(1);
  const reasons = last.ok ? notRunReasons(last.out) : [];
  done++;
  if (last.notRun && attempts.length === 1) {
    // none of its checks could run here: skipped, never a pass (after a failed attempt it is flaky, with the reason, below)
    const reason = reasons.join('; ') || `exit ${NOT_RUN_EXIT} (none of its checks could run here)`;
    skippedFlows.push({ name, reason });
    console.log(`skip ${name}: ${reason} (${s}s)`);
    continue;
  }
  ran.push({ name, attempts, notRun: reasons });
  const status = flowStatus(attempts);
  if (status === 'pass' && reasons.length) console.log(`PARTIAL ${name}: passed, but did not run: ${reasons.join('; ')} (${s}s)`);
  else if (status === 'pass') console.log(`ok   ${name} (${s}s)`);
  else if (status === 'flaky') {
    const message = `${name} failed ${attempts.length - 1} time(s), then passed on attempt ${attempts.length}/${retries + 1}`;
    console.log(`FLAKY ${message} (${s}s)`);
    if (annotate) console.log(`::warning title=Flaky browser flow::${message}`);
  }
}
vite.kill();
let reportFailed = false;
if (coverage) {
  const [code] = await once(spawn(process.execPath, ['e2e/coverage-report.mjs', covDir + 'raw', covDir], { stdio: 'inherit' }), 'exit');
  if (code !== 0) reportFailed = true;
}
const summary = writeSummary(ran, skippedFlows);
console.log(`\n${summaryText(summary)}`);
if (reportFailed) console.log('the coverage report failed');
process.exit(summary.counts.fail || reportFailed ? 1 : 0);
