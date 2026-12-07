// Browser flow suite (post-submit): starts the Vite dev server, runs each flow in headless Chromium
// against fixture data, and exits non-zero if any flow fails.
//   npm run e2e                 # all flows
//   npm run e2e -- smoke        # flows whose name contains "smoke"
//   npm run e2e -- smoke,bus    # flows whose name contains any of them (postsubmit --flows passes this)
//   npm run e2e -- --shard=2/6  # the second of six balanced parts (e2e/shard.mjs; the public repo's CI runs one per job)
//   npm run e2e:coverage        # also record which app lines each flow runs (e2e/coverage-hook.mjs, e2e/coverage-report.mjs);
//                               # `npm run coverage` first adds unit-test coverage to the report. Flows run slower this way.
// Chromium: $CHROME, else Playwright's cached build. Screenshots go to e2e/out/ (gitignored).
// `?fixture` draws no base map (empty tiles); flows that check it add `&tiles` and read tiles.openfreemap.org, and without network
// that map is blank but the flows still run.
// Coverage removed in the 2026-11-25 cleanup (flows that no longer matched the UI) is tracked in #136-#140.
//
// How the flows reach the map (#391, now closed; the remaining work is in #241, which retires AppMap = ui/map-adapter.ts):
// - Product flows, renderer-neutral: they read the map only through `window.__tpbus.view` (ui/view-hook.ts), plus `view.gl` (the raw
//   GL JS map) for marked checks of how GL JS draws, by layer id: smart-follow, low-power-ride, issue186-ride-off-route,
//   issue47-direction-switch, issue49-route-branches, issue107-label-stability, heading-follow-ease, stop-source-retained.
//   smart-follow also counts the renders AppMap's own renderNow forces, only while AppMap is there. Not yet fully neutral:
//   issue107-label-stability (the page's label overlay, view.stopLabels()) and low-power-ride (the bus canvas and its quiet time,
//   view.fleet*/signalBadges) read web-overlay internals through the hook; they need a neutral equivalent before #241. Also through the
//   hook only: issue50-route-fallbacks (view.routeScene, view.camera), map-colours (view.mapThemes), and with marked `view.gl` drawing
//   checks tsdm-signal-heads (view.signalsLoaded, view.jumpTo, view.project) and cjk-label-fonts (the glyphs GL JS loaded).
// - Raw MapLibre flows (`window.__tpbus.adapter.map` = the GL JS map, layer ids): zero-state-sheet, issue139-stop-reveal,
//   issue135-double-tap-hold, issue167-memory, ride-reminder, scene-paint-clock, failed-tile-retry, map-card-chooser. They survive
//   while a GL JS backend keeps the map and its layer ids; moving them to `view.gl` is mechanical.
// - GL mechanics flows that test AppMap's own objects (dispositions approved in #241, 2026-12-04: retire bus-canvas-sync, bus-sources-idle
//   and marker-subpixel (port it if GlJsRenderer keeps DOM labels) with AppMap, keeping their behaviour and performance guarantees as
//   GlJsRenderer checks; port the rest):
//   bus-canvas-sync, bus-sources-idle, style-rebuild, empty-overlay-sources, and camera-settle (AppMap's signal and stop layers acting
//   once per settle: appCamera, signals, stops), launch-grid (its tile loading: tileSummary, isSourceLoaded) and marker-subpixel (its DOM
//   label markers: labels.items). No product flow reads AppMap's own objects any more (#391).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultBrowser } from './default-browser.mjs';
import { forceStopFlow, stopFlow } from './flow-stop.mjs';
import { shardOf } from './shard.mjs';

const FLOWS = [
  ['smoke', 'e2e/smoke.mjs', '/?fixture'], // search -> stop -> sheet detents -> tabs -> route sheet
  ['issue4-flow', 'e2e/issue4-flow.mjs', '/'], // home stop open/save
  ['zero-state-sheet', 'e2e/zero-state-sheet.mjs', '/'], // #328: launch ranking, carousel pan, search this area, heights, tabs, Back
  ['route-keypad', 'e2e/route-keypad.mjs', '/'], // #329: bus route keypad keys, suffix/⌫, 幹線 picker, Escape order, keyboard switch, side setting, nearby
  ['issue10-focus-loss', 'e2e/issue10-focus-loss.mjs', '/'], // focus survives refresh
  ['issue10-flow', 'e2e/issue10-flow.mjs', '/'], // #138/#385: keyboard-only journey via the ⋯ menu, 44 px targets, 320 px / 200% reflow, both languages
  ['issue43-stop-route-back', 'e2e/issue43-stop-route-back.mjs', '/'], // #52: Stop → Route → Stop → Back → Back restores route and stop as left
  ['issue43-back-vs-close', 'e2e/issue43-back-vs-close.mjs', '/'], // #52: Back keeps history, ✕ / ⋯ 收藏站牌 clear it; system Back releases at the root
  ['issue43-back-restore', 'e2e/issue43-back-restore.mjs', '/'], // #52: camera, detent, card/list scroll and focus restored by Back
  ['issue43-route-entry-exit', 'e2e/issue43-route-entry-exit.mjs', '/'], // #136: a #/route link with no stop of yours, Back out of it to the root; every route exit clears the route's map chrome
  ['issue44-route-detents', 'e2e/issue44-route-detents.mjs', '/'], // #136: route sheet detents on phone, compact and landscape in both languages: content, pinned ETA honesty, drags, keys, 44 px targets
  ['issue44-route-rows', 'e2e/issue44-route-rows.mjs', '/'], // #136: arrival-card entry; row select/expand, map-aware row camera; focus, reveal and scroll restore across detents and re-renders
  ['issue45-route-camera', 'e2e/issue45-route-camera.mjs', '/'], // #137: padding follows the sheet and rotation; a pan holds the camera until recenter; long-route truncated/partial/whole-route states
  ['issue46-route-map-sync', 'e2e/issue46-route-map-sync.mjs', '/'], // #137: route overlay matches the list; marker taps select and reveal rows (half, full, peek); off-route stop prompt
  ['stop-bus-feed-recovery', 'e2e/stop-bus-feed-recovery.mjs', '/'], // #385: live bus feed fails, backs off and recovers on an open stop
  ['issue35-data-failures', 'e2e/issue35-data-failures.mjs', '/'], // failed poll keeps rows + countdown, reconnect retries at once, late replies dropped, lost reply times out
  ['issue262-cold-start-no-data', 'e2e/issue262-cold-start-no-data.mjs', '/'], // no cache, seed or network: error panel, failed retry, retry loads the seed
  ['issue9-upgrade', 'e2e/issue9-upgrade.mjs', '/'], // #140: old Chinese-only cache + feeds down → cache-migrated; feeds back → bilingual refresh, ids kept; offline relaunch from cache (feeds served locally)
  ['issue48-route-arrivals', 'e2e/issue48-route-arrivals.mjs', '/'], // route sheet arrivals
  ['issue47-direction-switch', 'e2e/issue47-direction-switch.mjs', '/'], // direction switch keeps the matching stop
  ['issue139-stop-reveal', 'e2e/issue139-stop-reveal.mjs', '/'], // an off-screen stop reveals the map at the stop
  ['issue135-double-tap-hold', 'e2e/issue135-double-tap-hold.mjs', '/'], // the second touch of a double tap is kept from iOS's gestures
  ['issue167-memory', 'e2e/issue167-memory.mjs', '/'], // lanes from shard files; a refresh releases the old stop data
  ['issue186-ride-off-route', 'e2e/issue186-ride-off-route.mjs', '/'], // a followed bus off its route keeps the route (muted) and your stop
  ['smart-follow', 'e2e/smart-follow.mjs', '/'],
  ['low-power-ride', 'e2e/low-power-ride.mjs', '/'], // low-power follow: flat top-down ride, context loss, pinch, lost GPS, normal ride unchanged
  ['ride-reminder', 'e2e/ride-reminder.mjs', '/?fixture'],
  ['ride-reminder-sequence', 'e2e/ride-reminder-sequence.mjs', '/?fixture'], // #390: alert path on the simulated runtime: start, stop sequence, End, Undo, one alert (shared scenario)
  ['issue49-route-branches', 'e2e/issue49-route-branches.mjs', '/'], // merged-branch tags and dashes; a loop square selects the later visit
  ['issue50-route-fallbacks', 'e2e/issue50-route-fallbacks.mjs', '/'], // #137: route loading, absent route, ETA failure + retry, index refresh removing a direction or the route, offline reopen
  ['issue107-label-stability', 'e2e/issue107-label-stability.mjs', '/'], // stop-view direction labels hold still through unchanged-scene refreshes
  ['issue11-source-scope', 'e2e/issue11-source-scope.mjs', '/'], // source scope in search, route, About and nearby, both languages
  ['issue9-flow', 'e2e/issue9-flow.mjs', '/'], // #138: language switch from the menu and About, saved across reload, bilingual search, stop and route sheets
  ['menu-experiments', 'e2e/menu-experiments.mjs', '/'], // #386: ⋯ menu keyboard, Experiments tabs and switches (saved), About version taps and language button
  ['map-colours', 'e2e/map-colours.mjs', '/'], // #386: Map colours presets for the map and the stop view, applied, saved across reload
  ['map-card-chooser', 'e2e/map-card-chooser.mjs', '/'], // #386: overlapping stops open the chooser card; ✕, a bare-map tap and a choice
  ['launch-grid', 'e2e/launch-grid.mjs', '/'], // slow and warm launches, capped grid, and no grid after a camera move
  ['cjk-label-fonts', 'e2e/cjk-label-fonts.mjs', '/'], // Chinese map labels upright, in Traditional Chinese faces (live tiles)
  ['stop-source-retained', 'e2e/stop-source-retained.mjs', '/'], // stop selection/GPS/language and style recovery leave the stop catalog in place
  ['style-rebuild', 'e2e/style-rebuild.mjs', '/'], // the map keeps its state when MapLibre rebuilds the style (lost WebGL context, restarted workers)
  ['bus-canvas-sync', 'e2e/bus-canvas-sync.mjs', '/'], // the bus canvas is drawn with the map's camera through a drag, a flick and a touch pan
  ['bus-sources-idle', 'e2e/bus-sources-idle.mjs', '/'], // with the bus canvas on, the bus map sources load no tiles and get no data
  ['scene-paint-clock', 'e2e/scene-paint-clock.mjs', '/'], // stop open/close: scene-driven paint is drawn on the frame the app sets it
  ['heading-follow-ease', 'e2e/heading-follow-ease.mjs', '/'], // 3D follow: a compass turn is one map movement; a drag takes over
  ['nearby-journey', 'e2e/nearby-journey.mjs', '/'], // #387: ◎ nearby with a fake device: ranking, centring, dot, nearest side, failure hints, launch fix
  ['locate-fab', 'e2e/locate-fab.mjs', '/'], // #387: ◎ cycle free → centred → 3D → 2D with a fix and compass; ◎ in a route moves the map, stays in the route
  ['failed-tile-retry', 'e2e/failed-tile-retry.mjs', '/'], // base tiles that failed to download come back with the network
  ['camera-settle', 'e2e/camera-settle.mjs', '/'], // stop labels and signals act once when the app's camera animation settles, not per frame
  ['empty-overlay-sources', 'e2e/empty-overlay-sources.mjs', '/'], // empty overlay sources load no tiles; a stop and a route still draw
  ['tsdm-signal-heads', 'e2e/tsdm-signal-heads.mjs', '/?fixture'], // #376: TSDM heads drawn per approach at z18/z19, approach and junction cards, no page errors
  ['marker-subpixel', 'e2e/marker-subpixel.mjs', '/'], // drawer movement preserves map framing until release
];
/**
 * Flows that need data the public app repo leaves out (#543): there they are skipped and named, never counted as passing.
 * Paths are from app/. `public/map` is the full base style's sprite and fonts, which the public repo's stand-in style has none of.
 */
const NEEDS = {
  'issue9-upgrade': 'tests/fixtures/two-city', // New Taipei rows
  'tsdm-signal-heads': 'public/geo/signal-state.json',
  'camera-settle': 'public/geo/signal-state.json',
  'cjk-label-fonts': 'public/map', // only base-map styling: the full style's label font stacks and its bundled glyph files
};
const PORT = Number(process.env.E2E_PORT || 5299);
const args = process.argv.slice(2);
const coverage = args.includes('--coverage');
const filter = args.find(a => !a.startsWith('--'));
const covDir = fileURLToPath(new URL('out/coverage/', import.meta.url));
const flowEnv = { ...process.env };
const browser = defaultBrowser(); // no $CHROME and no Playwright download: the installed Chrome (macOS)
if (browser) {
  flowEnv.CHROME = browser;
  console.log(`$CHROME is not set: the flows use ${browser}`);
}
if (coverage) {
  fs.rmSync(covDir + 'raw', { recursive: true, force: true });
  flowEnv.E2E_COV_DIR = covDir + 'raw';
  flowEnv.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import ${JSON.stringify(fileURLToPath(new URL('coverage-hook.mjs', import.meta.url)))}`;
}
const wanted = (filter ?? '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const matched = FLOWS.filter(([name]) => !wanted.length || wanted.some(w => name.includes(w)));
const missing = ([name]) => NEEDS[name] && !fs.existsSync(fileURLToPath(new URL(`../${NEEDS[name]}`, import.meta.url)));
const skipped = matched.filter(missing);
const runnable = matched.filter(f => !missing(f));
for (const [name] of skipped) console.log(`skip ${name}: needs app/${NEEDS[name]}, which this checkout does not have`);
if (matched.length && !runnable.length) {
  // Nothing ran, which is not a pass.
  console.error(`no flow ran: all ${skipped.length} need data this checkout does not have`);
  process.exit(1);
}
const shardSpec = args.find(a => a.startsWith('--shard='))?.slice('--shard='.length);
let flows = runnable;
if (shardSpec !== undefined) {
  try {
    flows = shardOf(runnable, shardSpec);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  if (!flows.length) {
    // An empty shard is not a pass either: fewer runnable flows than shards.
    console.error(`shard ${shardSpec} has no flows: only ${runnable.length} to share`);
    process.exit(1);
  }
  console.log(`shard ${shardSpec}: ${flows.map(([name]) => name).join(', ')}`);
}
if (!matched.length) {
  // A mistyped filter must not read as a pass ("all 0 flows passed").
  console.error(`no flow matches "${filter}". Flows:\n${FLOWS.map(([name]) => `  ${name}`).join('\n')}`);
  process.exit(1);
}

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: 'ignore',
});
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
  console.error(`dev server did not start on ${base}`);
  process.exit(1);
}

// A flow that hangs (a frozen headless page never answers page.evaluate, which has no timeout of its own) fails after this long
// instead of stalling the run. The slowest flow (style-rebuild) takes about 3.5 minutes. E2E_FLOW_TIMEOUT_S overrides it.
const timeoutS = Number(process.env.E2E_FLOW_TIMEOUT_S);
const FLOW_TIMEOUT_MS = (Number.isFinite(timeoutS) && timeoutS > 0 ? timeoutS : 600) * 1000;
let current = null;
let aborting = false;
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
    process.exit(code);
  });
const failed = [];
for (const [name, file, path] of flows) {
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
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  if (code === 0 && !timedOut) console.log(`ok   ${name} (${s}s)`);
  else {
    failed.push(name);
    const why = timedOut ? `timed out after ${FLOW_TIMEOUT_MS / 1000}s (E2E_FLOW_TIMEOUT_S)\n` : '';
    const warning = cleanup ? '' : 'process tree cleanup could not be confirmed\n';
    console.log(`FAIL ${name} (${s}s)\n${why}${warning}${out.split('\n').slice(-25).join('\n')}`);
  }
}
vite.kill();
let reportFailed = false;
if (coverage) {
  const [code] = await once(spawn(process.execPath, ['e2e/coverage-report.mjs', covDir + 'raw', covDir], { stdio: 'inherit' }), 'exit');
  if (code !== 0) reportFailed = true;
}
const skipNote = skipped.length ? ` (${skipped.length} skipped: ${skipped.map(([n]) => n).join(', ')})` : '';
console.log(
  failed.length
    ? `\n${failed.length}/${flows.length} flows failed: ${failed.join(', ')}${skipNote}`
    : `\nall ${flows.length} flows passed${skipNote}`,
);
if (reportFailed) console.log('the coverage report failed');
process.exit(failed.length || reportFailed ? 1 : 0);
