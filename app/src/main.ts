import './perf-clock'; // first: perf scenario builds pin the clock before anything reads it
import { bootstrap, type AppEnv } from './app/bootstrap';
import { Capacitor } from '@capacitor/core';
import { asset } from './data/asset';
import { isNativeApp } from './data/location';
import { deviceOta } from './ota';
import { NATIVE_E2E_REPLAY } from './config';
import { devOta } from './app/dev-ota';
import { iconStyleFor } from './ui/platform-look';
import { watchTextSize } from './ui/text-size';

// The environment choice (refactor step 6.4): which data, which OTA runtime and which scripted build this page runs, from the build's
// flags and the page's query. Everything else is the root's (src/app/bootstrap.ts).

// The icon and colour language (ui/platform-look): set before anything draws, so the map's you-are-here layers and ◎ start right.
document.documentElement.dataset.icons = iconStyleFor(Capacitor.getPlatform(), navigator.userAgent);
watchTextSize(); // before the root's own resize listener, which lays out by it
if (import.meta.env.DEV) void import('./ui/devlog'); // dev builds forward console output to the vite terminal
if (import.meta.env.DEV) void import('./ui/dev-reload'); // on a phone, a Refresh button instead of Vite's automatic reloads
if (import.meta.env.DEV) void import('./ui/dev-lifecycle'); // on a phone, log when this page replaced one that never unloaded
const Q = new URLSearchParams(location.search);
/**
 * `?fixture` (dev and test builds only, `__FIXTURES__`) is hermetic: besides the fixture static data and ETAs, the bus GPS and stop
 * events come from the bundled empty feeds (app/fixtures/blobbus, ntpcbus) and the map draws the bundled style with empty base tiles,
 * so the page asks no host but its own. A flow that wants buses still routes `/GetBusData.gz` or injects them. `?fixture&tiles` keeps
 * the live base map (tile loader and glyphs) for the flows that test it.
 */
const FIXTURE_OFFLINE = __FIXTURES__ && Q.has('fixture');
const FIXTURE_MAP_OFFLINE = FIXTURE_OFFLINE && !Q.has('tiles');
/**
 * `?replay=<name>&speed=<n>` and `?record` (dev and test builds only, `__FIXTURES__`; src/app/dev-data.ts, step 4.7): the data core runs
 * in the page on a recorded session, or on the live feeds with every download recorded, and the bus GPS and stop events read the same
 * feeds. Loaded lazily, so no other build has it. A bad parameter or a session that cannot be read fails the data load (the Retry panel).
 */
const devData =
  __FIXTURES__ && !Q.has('fixture') && (Q.has('replay') || Q.has('record'))
    ? import('./app/dev-data').then(m => {
        const mode = m.devDataMode(Q);
        if (!mode) throw new Error('no replay or record mode');
        return m.startDevData(mode, new URL(asset('/fixtures/sessions/'), location.href).href);
      })
    : null;
/**
 * Where the OTA check runs (src/ota.ts): this device's updater plugin, or with `?ota-native=…&ota-key=…` (dev and test builds only,
 * `__FIXTURES__`, never on a device; app/dev-ota.ts) a stand-in device; null on the web. The root passes how a held-back bundle is
 * reported and calls this where it built the runtime before.
 */
const ota: AppEnv['ota'] = reportOta =>
  (__FIXTURES__ && !isNativeApp() ? devOta(Q, reportOta) : null) ?? deviceOta(isNativeApp(), Capacitor.getPlatform(), reportOta);
/**
 * Perf scenario builds (`VITE_PERF_SCENARIO=general,route`, see scripts/perf-ios.mjs): fixture data, a synthetic bus fleet, a pinned clock,
 * no device location and a clean store each launch, then the scripted scenarios play by themselves. Empty in every other build.
 */
const PERF_SCENARIO: string = import.meta.env.VITE_PERF_SCENARIO || '';
/**
 * Native regression builds (`VITE_NATIVE_E2E=1`, built by native-e2e/run.mjs): the installed app on the bundled fixture data, so a
 * simulator or emulator journey is deterministic. Nothing else changes: no debug hook, no scripted actions. Empty in every other build.
 * The gate's replay builds (also `VITE_NATIVE_E2E_REPLAY`, config.ts) take the live data path instead, from the runner's replay server.
 */
const NATIVE_E2E = import.meta.env.VITE_NATIVE_E2E === '1' && !NATIVE_E2E_REPLAY;

bootstrap({
  query: Q,
  fixtureOffline: FIXTURE_OFFLINE,
  fixtureMapOffline: FIXTURE_MAP_OFFLINE,
  devData,
  ota,
  perfScenario: PERF_SCENARIO,
  nativeE2e: NATIVE_E2E,
});

// Place-search bench builds (`VITE_PLACES_BENCH=1`, see app/places-bench.ts): time the all-Taiwan place data after launch.
if (import.meta.env.VITE_PLACES_BENCH === '1') void import('./app/places-bench').then(m => m.runPlacesBench());
