import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FLEET,
  REMOTE_GLYPHS,
  fixtureView,
  fleetMessages,
  inlineGlobalState,
  nativeStyle,
  nativeTimeline,
  perfFleetIndex,
} from './native-bound.mjs';
import { runPlan } from './ios-options.mjs';
import { offsetCenter, scenariosFor } from '../../src/core/perf-scenario.ts';
import { busAt, busPlan, fleetLines, planMs } from '../../src/core/synthetic-fleet.ts';
import { trackAt } from '../../src/core/bus-track.ts';

test("reads the perf build's home camera from src/app/bootstrap.ts", () => {
  const main = readFileSync(new URL('../../src/app/bootstrap.ts', import.meta.url), 'utf8');
  assert.deepEqual(fixtureView(main), { center: [121.5487, 25.0335], zoom: 15, pitch: 0, bearing: 0 });
  assert.throws(() => fixtureView('const X = 1;'), /FIXTURE_VIEW not found/);
});

test('global state becomes its default value, everywhere, and the state block goes', () => {
  const s = inlineGlobalState({
    state: { stylized: { default: 0 }, ctxOn: { default: false } },
    layers: [{ paint: { o: ['*', 0.75, ['global-state', 'stylized']] }, filter: ['global-state', 'ctxOn'] }],
  });
  assert.deepEqual(s, { layers: [{ paint: { o: ['*', 0.75, 0] }, filter: false }] });
  assert.throws(() => inlineGlobalState({ layers: [['global-state', 'nope']] }), /no default/);
});

test('the native style: themed, no global state, icons and fonts from the app bundle, label stacks as they are', () => {
  const raw = JSON.parse(readFileSync(new URL('../../public/style-liberty.json', import.meta.url), 'utf8'));
  const s = nativeStyle(structuredClone(raw));
  assert.equal(s.sprite, 'asset://map/sprite/ofm');
  assert.equal(s.glyphs, REMOTE_GLYPHS);
  assert.equal(s.state, undefined);
  assert.ok(!JSON.stringify(s).includes('global-state'));
  assert.ok(s.layers.some(l => l.id === 'road_centre_marks')); // the theme pass ran
  const stacks = new Set(s.layers.flatMap(l => (l.layout?.['text-font'] ? [JSON.stringify(l.layout['text-font'])] : [])));
  for (const st of stacks)
    for (const f of JSON.parse(st)) assert.ok(['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'].includes(f));
  assert.deepEqual(s.sources.openmaptiles, raw.sources.openmaptiles); // tiles from the network, as in the web app
});

test('the native timeline resolves camera targets against home and marks what a bare map skips', () => {
  const home = { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 };
  const t = nativeTimeline(scenariosFor('mapbound'), home);
  assert.equal(t.length, 6);
  assert.deepEqual(t[0].actions, [{ at: 0, do: 'home' }]);
  const [lon, lat] = offsetCenter(home.center, 600, 400);
  assert.deepEqual(t[1].actions[1], { at: 35_000, do: 'camera', lon, lat, zoom: 17, pitch: 0, bearing: 0, ms: 3000 });
  assert.deepEqual(t[1].actions[5], { at: 55_000, do: 'camera', lon: 121.5, lat: 25, zoom: 15, pitch: 0, bearing: 0, ms: 3000 });
  const smoke = nativeTimeline(scenariosFor('smoke'), home);
  assert.deepEqual(smoke[1].actions, [{ at: 10_000, do: 'skip', action: 'openRoute' }]);
});

test('run plans: the Capacitor app by default, the map switched off, or the native bound app', () => {
  assert.deepEqual(runPlan({}), {
    app: 'capacitor',
    map: 'gl',
    appName: 'App',
    bundleId: 'org.hinoka.tpbus',
    scenarios: 'general,route',
    fps: null,
    buses: null,
    derived: 'perf-results/ios-build',
  });
  assert.equal(runPlan({ map: 'none', scenarios: 'smoke' }).map, 'none');
  assert.equal(runPlan({ profile: true }).scenarios, 'profile');
  const n = runPlan({ 'native-bound': true, fps: '40' });
  assert.deepEqual(
    [n.app, n.map, n.appName, n.bundleId, n.scenarios, n.fps],
    ['native-bound', 'native', 'NativeMapBound', 'org.hinoka.tpbus.nativemapbound', 'mapbound', 40],
  );
  assert.throws(() => runPlan({ map: 'off' }), /--map must be one of/);
  assert.throws(() => runPlan({ 'native-bound': true, map: 'none' }), /no GL JS map/);
  assert.throws(() => runPlan({ 'native-bound': true, profile: true }), /--profile/);
  assert.throws(() => runPlan({ fps: '40' }), /--native-bound only/);
  assert.throws(() => runPlan({ 'native-bound': true, fps: '0' }), /--fps must be/);
});

test('run plans: native buses only on a native map, off unless asked', () => {
  assert.equal(runPlan({}).buses, null);
  assert.equal(runPlan({ 'native-bound': true }).buses, 'off');
  assert.equal(runPlan({ 'native-bound': true, 'native-buses': 'on' }).buses, 'on');
  assert.equal(runPlan({ 'native-bound': true, 'native-buses': 'off' }).buses, 'off');
  assert.equal(runPlan({ map: 'native' }).buses, 'on'); // MapLibre Native without GL JS: native buses by default
  assert.equal(runPlan({ map: 'native', 'native-buses': 'off' }).buses, 'off');
  assert.equal(runPlan({ map: 'shadow' }).buses, 'off');
  assert.equal(runPlan({ map: 'native', 'native-buses': 'on' }).buses, 'on');
  assert.throws(() => runPlan({ 'native-buses': 'on' }), /--native-bound or --map native or shadow only/);
  assert.throws(() => runPlan({ map: 'none', 'native-buses': 'on' }), /--map native or shadow only/);
  assert.throws(() => runPlan({ 'native-bound': true, 'native-buses': 'yes' }), /on or off/);
});

test("the native app's glyph URL is the web app's remote one", () => {
  const src = readFileSync(new URL('../../src/data/tile-hosts.ts', import.meta.url), 'utf8');
  assert.equal(/export const OPENFREEMAP: TileHost = \{[^}]*glyphs: '([^']+)'/.exec(src)?.[1], REMOTE_GLYPHS); // the primary host's
});

test("the native fleet is the perf builds' fleet: 40 lines of the fixture index, 3 buses each, moving as fleetRows moves them", async () => {
  const index = await perfFleetIndex();
  const lines = fleetLines(index, { max: FLEET.lines });
  assert.equal(lines.length, 40);
  assert.ok(Object.keys(index.routeIdByPath).some(k => /^tpe:P\d+$/.test(k))); // the live-feed branch ids the fleet needs
  const colors = { v: 2, operators: {}, routes: {} };
  const f = fleetMessages(lines, { routes: index.routes, colors, runMs: 60_000 });
  assert.equal(f.paths.paths.length, 40);
  assert.deepEqual(
    f.paths.paths.map(p => p.id),
    lines.map(l => `${l.routeId}:${l.dir}`),
  );
  assert.equal(f.messages.length, 5); // at 0, 15, 30, 45 and 60 s
  const m = f.messages[2];
  assert.equal(m.buses.length, 120);
  assert.equal(new Set(m.buses.map(b => b.id)).size, 120);
  assert.ok(m.buses.every(b => b.colour === '#146d50')); // no livery known: the palette's first colour, as the web layer draws it
  // Bus PERF-7-2 at 37 s into the fleet, as fleetRows plans it.
  const l = lines[7],
    plan = busPlan({ startS: 0, endS: l.path.cum.at(-1), stops: l.stopS, cruise: FLEET.cruise, dwellMs: FLEET.dwellMs }),
    loopMs = planMs(plan) + FLEET.dwellMs,
    want = busAt(plan, (37_000 + Math.round((2 * loopMs) / 3)) % loopMs);
  const b = m.buses.find(x => x.id === 'tpe:PERF-7-2');
  assert.equal(b.path, `${l.routeId}:${l.dir}`);
  assert.ok(Math.abs(trackAt(b, m.at, 37_000).s - want.s) < 0.05);
});
