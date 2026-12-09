// Inputs for the bare MapLibre Native app (research/native-map-bound, N-alone in docs/native-map-spike.md): the app's base style rewritten
// for the native SDK, the camera script from src/core/perf-scenario.ts with absolute targets, and the home camera. Written to the app's
// git-ignored Generated/ folder before each build; `npm run perf:ios -- --native-bound` calls prepareNativeBound. Pure functions plus that
// one writer. Run on its own to prepare a build by hand:
//   node scripts/perf/native-bound.mjs [--scenarios mapbound] [--build-id ID]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { offsetCenter, scenariosFor, timeline } from '../../src/core/perf-scenario.ts';
import { palOf, themeStyle } from '../../src/core/theme.ts';
import { busColorOf } from '../../src/core/buscolor.ts';
import { busPlan, fleetLines, planMs } from '../../src/core/synthetic-fleet.ts';
import { TRACK_VERSION, planTrack, wirePath } from '../../src/core/bus-track.ts';

/** OpenFreeMap's glyph URL, as `REMOTE_GLYPHS` in src/data/base-style.ts (not importable from Node: its imports carry no extension); a test
 * keeps the two equal. */
export const REMOTE_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const APP = fileURLToPath(new URL('../../', import.meta.url));
export const NATIVE_DIR = join(APP, 'research', 'native-map-bound');
/** The app's process name (CFBundleExecutable), for the host's process accounting. */
export const NATIVE_APP_NAME = 'NativeMapBound';
export const NATIVE_BUNDLE_ID = 'org.hinoka.tpbus.nativemapbound';

/** The perf build's home camera, read from src/app/bootstrap.ts (FIXTURE_VIEW), so the two apps cannot drift apart. */
export function fixtureView(mainTs) {
  const m =
    /const FIXTURE_VIEW: Camera = \{\s*center: \[([-\d.]+),\s*([-\d.]+)\],\s*zoom: ([\d.]+),\s*pitch: ([\d.]+),\s*bearing: ([-\d.]+)\s*\}/.exec(
      mainTs,
    );
  if (!m) throw Error('FIXTURE_VIEW not found in src/app/bootstrap.ts: update fixtureView in scripts/perf/native-bound.mjs');
  const [lon, lat, zoom, pitch, bearing] = m.slice(1).map(Number);
  return { center: [lon, lat], zoom, pitch, bearing };
}

/** Every `['global-state', key]` replaced by the state's default (`state.<key>.default`), and the `state` block dropped. */
export function inlineGlobalState(style) {
  const defaults = Object.fromEntries(Object.entries(style.state ?? {}).map(([k, v]) => [k, v?.default ?? null]));
  const walk = v => {
    if (!Array.isArray(v)) return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
    if (v[0] === 'global-state' && typeof v[1] === 'string' && v.length === 2) {
      if (!(v[1] in defaults)) throw Error(`global-state "${v[1]}" has no default`);
      return defaults[v[1]];
    }
    return v.map(walk);
  };
  const { state: _state, ...rest } = style;
  return walk(rest);
}

/**
 * The style the native app loads: the bundled OpenFreeMap Liberty copy (public/style-liberty.json) with the app's default theme
 * (core/theme themeStyle, as the web map is built with default settings), global state at its map-view defaults (MapLibre Native's support
 * for `global-state` is not something to depend on; the map view draws with the defaults), and the icon sheet from the app bundle (the web
 * app's useBundledIcons: public/map is bundled as `map/`). Label fonts come from OpenFreeMap (REMOTE_GLYPHS): the web app bundles five
 * ranges and fetches every other range from there, and a native glyph URL is one template, so bundling only those five left labels
 * needing other ranges (e.g. 55296-55551) failing to load, and the map never reached idle. Unlike the web app, the label stacks keep their names:
 * the web app adds CJK face names that its glyph protocol strips again; MapLibre Native draws CJK on the device by itself
 * (MLNIdeographicFontFamilyName in the app's Info.plist). Vector tiles still come from tiles.openfreemap.org.
 */
export function nativeStyle(style) {
  const s = inlineGlobalState(themeStyle(style));
  s.sprite = 'asset://map/sprite/ofm';
  s.glyphs = REMOTE_GLYPHS;
  return s;
}

/**
 * The camera script as the native app plays it: phases with offsets from the run's start, and each action resolved against `home`:
 * `home` (jump), `camera` (animate to an absolute camera over `ms`, with GL JS's default ease), or `skip` (what a bare map cannot do).
 */
export function nativeTimeline(scenarios, home) {
  const act = a => {
    if (a.do === 'home') return { do: 'home' };
    if (a.do === 'camera') {
      const [lon, lat] = offsetCenter(home.center, a.to.east, a.to.north);
      return {
        do: 'camera',
        lon,
        lat,
        zoom: a.to.zoom ?? home.zoom,
        pitch: a.to.pitch ?? home.pitch,
        bearing: a.to.bearing ?? home.bearing,
        ms: a.ms,
      };
    }
    return { do: 'skip', action: a.do };
  };
  return timeline(scenarios).map(p => ({
    scenario: p.scenario,
    pass: p.pass,
    warmup: p.warmup,
    phase: p.phase,
    start: p.start,
    end: p.end,
    actions: p.actions.map(a => ({ at: a.at, ...act(a.action) })),
  }));
}

/** The synthetic fleet of perf scenario builds (src/app/bootstrap.ts perfFleetFor and its BUS_FEEDS.tpe): 40 lines, 3 buses each, default plan. */
export const FLEET = { lines: 40, perLine: 3, cruise: 9, dwellMs: 15_000 };
/** How often the native app hands the overlay a new tracks message (as JS would, a few times a minute), and how far ahead each reaches. */
export const FEED_EVERY_MS = 15_000,
  FEED_AHEAD_MS = 45_000;

/**
 * The static index perf scenario builds load: the bundled fixture feeds through the app's own parser (src/data/taipei-parse.ts, loaded
 * through Vite because its imports carry no extension), as the worker's FixtureProvider does.
 */
export async function perfFleetIndex() {
  const { runnerImport } = await import('vite');
  const { module: tp } = await runnerImport(join(APP, 'src', 'data', 'taipei-parse.ts'), {
    root: APP,
    configFile: false,
    logLevel: 'silent',
  });
  const feed = async n => JSON.parse(await readFile(join(APP, 'fixtures', `${n}.json`), 'utf8'));
  return tp.parseStatic(await feed('GetStopLocation'), await feed('GetStop'), await feed('GetRoute'));
}

/**
 * The perf fleet as the native bus overlay receives it (src/core/bus-track.ts): one `paths` message, then a `tracks` message every
 * `everyMs` from the fleet's start until `runMs`, each reaching `aheadMs` ahead. Message times (`at`) count from the fleet's start, which the
 * app sets to its launch. Buses move as fleetRows drives them (the same plan, spacing and restarts), but exactly: the web app draws the
 * predictor's estimate from lagged 10 s reports, the overlay the plan itself. Colours: the operator livery, else the palette's first
 * colour (bus-layer.ts colour(), no stop selected).
 */
export function fleetMessages(lines, { routes, colors, runMs, everyMs = FEED_EVERY_MS, aheadMs = FEED_AHEAD_MS, perLine = FLEET.perLine }) {
  const paths = lines.map(l => wirePath(`${l.routeId}:${l.dir}`, l.path));
  const plans = lines.map(l => {
    const plan = busPlan({ startS: 0, endS: l.path.cum.at(-1), stops: l.stopS, cruise: FLEET.cruise, dwellMs: FLEET.dwellMs });
    return { plan, loopMs: planMs(plan) + FLEET.dwellMs };
  });
  const colour = l => busColorOf(colors, routes[l.routeId]?.operator, routes[l.routeId]?.name)?.[0] ?? palOf(0).c;
  const messages = [];
  for (let at = 0; at <= runMs; at += everyMs)
    messages.push({
      v: TRACK_VERSION,
      kind: 'tracks',
      at,
      buses: lines.flatMap((l, li) =>
        Array.from({ length: perLine }, (_, b) => {
          const { plan, loopMs } = plans[li];
          const tr = planTrack(plan, {
            startMs: 0,
            at,
            fromMs: at - 1000,
            toMs: at + aheadMs,
            loopMs,
            offsetMs: Math.round((b * loopMs) / perLine),
          });
          return { id: `tpe:PERF-${li}-${b}`, path: paths[li].id, colour: colour(l), fixT: at - 3000, ...tr };
        }),
      ),
    });
  return { paths: { v: TRACK_VERSION, kind: 'paths', paths }, everyMs, messages };
}

/** A fixed dense Taipei Main Station sample from the actual boarding-side fixture. */
export function addProbeStops(style, locations) {
  const center = [121.5171, 25.0478];
  const rows = Object.values(locations)
    .filter(stop => Math.abs(stop.lon - center[0]) < 0.005 && Math.abs(stop.lat - center[1]) < 0.003)
    .sort((a, b) => a.id.localeCompare(b.id));
  style.sources['probe-stops'] = {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: rows.map((stop, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [stop.lon, stop.lat] },
        properties: { id: stop.id, name: stop.name, priority: i },
      })),
    },
  };
  style.layers.push(
    {
      id: 'probe-stop-dot',
      type: 'circle',
      source: 'probe-stops',
      paint: { 'circle-radius': 4, 'circle-color': '#26598f', 'circle-stroke-width': 1, 'circle-stroke-color': '#fff' },
    },
    {
      id: 'probe-stop-label',
      type: 'symbol',
      source: 'probe-stops',
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 13,
        'text-padding': 3,
        'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
        'text-radial-offset': 0.6,
        'symbol-sort-key': ['get', 'priority'],
      },
      paint: { 'text-color': '#263946', 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
    },
  );
  return rows.length;
}

/** Writes Generated/{style,run,buses}.json for a build of the native app. */
export async function prepareNativeBound({ scenarios = 'mapbound', buildId = 'manual', rendererProbe = false } = {}) {
  const home = fixtureView(await readFile(join(APP, 'src', 'app', 'bootstrap.ts'), 'utf8'));
  const style = nativeStyle(JSON.parse(await readFile(join(APP, 'public', 'style-liberty.json'), 'utf8')));
  const list = scenariosFor(scenarios);
  const phases = nativeTimeline(list, home);
  const out = join(NATIVE_DIR, 'Generated');
  await mkdir(out, { recursive: true });
  const index = await perfFleetIndex();
  if (rendererProbe) addProbeStops(style, index.locations);
  await writeFile(join(out, 'style.json'), JSON.stringify(style));
  await writeFile(join(out, 'run.json'), JSON.stringify({ buildId, scenarios: list.map(s => s.name).join(','), home, phases }, null, 1));
  // The buses for `-buses 1`: the run plus the start wait (at most 13 s) and a minute's slack.
  const lines = fleetLines(index, { max: FLEET.lines });
  const colors = JSON.parse(await readFile(join(APP, 'public', 'geo', 'bus-colors.json'), 'utf8'));
  const runMs = (phases.at(-1)?.end ?? 0) + 75_000;
  await writeFile(join(out, 'buses.json'), JSON.stringify(fleetMessages(lines, { routes: index.routes, colors, runMs })));
  return { dir: out, home, phases: phases.length, lines: lines.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({
    options: {
      scenarios: { type: 'string', default: 'mapbound' },
      'build-id': { type: 'string' },
      'renderer-probe': { type: 'boolean', default: false },
    },
  });
  const r = await prepareNativeBound({
    scenarios: values.scenarios,
    buildId: values['build-id'] ?? 'manual',
    rendererProbe: values['renderer-probe'],
  });
  console.log(`wrote ${r.dir} (${r.phases} phases, home ${JSON.stringify(r.home)})`);
}
