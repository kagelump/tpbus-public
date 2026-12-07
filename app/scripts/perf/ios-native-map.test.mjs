// perf:ios with the MapLibre Native spike's native map (`--map native`) and the bridge benchmark (`--scenarios bridge`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlan } from './ios-options.mjs';
import { bridgeSummary, formatBridge } from './ios-metrics.mjs';
import { scenariosFor, timeline } from '../../src/core/perf-scenario.ts';

test('--map native builds the Capacitor app, and takes --fps', () => {
  const p = runPlan({ map: 'native', scenarios: 'mapbound', fps: '40' });
  assert.deepEqual(
    [p.app, p.map, p.appName, p.bundleId, p.scenarios, p.fps],
    ['capacitor', 'native', 'App', 'org.hinoka.tpbus', 'mapbound', 40],
  );
  assert.equal(runPlan({ map: 'native' }).scenarios, 'general,route');
  assert.equal(runPlan({ map: 'native', profile: true }).scenarios, 'profile');
  assert.throws(() => runPlan({ map: 'none', fps: '40' }), /--fps applies/);
});

test('the bridge benchmark covers every direction, transport, rate and payload, after an idle floor', () => {
  const [b] = scenariosFor('bridge');
  assert.equal(b.phases[0].name, 'bridge-idle');
  const steps = b.phases.slice(1).map(p => p.actions[0].action);
  assert.equal(steps.length, 2 * 4 * 3);
  assert.deepEqual([...new Set(steps.map(s => `${s.dir}:${s.transport}`))], ['js2n:call', 'js2n:post', 'n2js:notify', 'n2js:eval']);
  assert.deepEqual([...new Set(steps.map(s => s.hz))], [5, 30, 60]);
  assert.equal(timeline([b]).filter(e => !e.warmup).length, 2 * b.phases.length);
  assert.ok(!scenariosFor('all').some(s => s.name === 'bridge'));
});

test('bridge stats: the median over passes per step', () => {
  const s = (pass, p50) => ({
    pass,
    dir: 'n2js',
    transport: 'eval',
    payload: 'camera',
    hz: 30,
    sent: 180,
    got: 180,
    p50,
    p95: p50 * 2,
    bytes: 90,
  });
  const rows = bridgeSummary([s(0, 1), s(1, 3), { ...s(0, 9), transport: 'notify' }]);
  assert.deepEqual(
    rows.map(r => [r.key, r.p50, r.p95]),
    [
      ['eval-camera-30', 2, 4],
      ['notify-camera-30', 9, 18],
    ],
  );
  assert.match(formatBridge([s(0, 1)]), /eval-camera-30\s+n2js\s+180\s+180\s+1\s+2\s+90/);
});
