import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installInstrumentation } from './browser.mjs';

function setup(mode) {
  const calls = [],
    properties = new Map();
  const map = {
    setGlobalStateProperty: (key, value) => calls.push(['global', key, value]),
    setPaintProperty: (id, property, value) => {
      properties.set(id + '.' + property, value);
      calls.push(['paint', id, property, value]);
    },
    jumpTo: camera => calls.push(['camera', camera]),
    _render() {},
    painter: { render() {} },
    style: { _reloadSource() {} },
  };
  const adapter = {
    map,
    labelLayers: ['road-label'],
    labels: { setStylized() {} },
    apply(frame) {
      map.jumpTo(frame.camera);
      map.setGlobalStateProperty('stylized', frame.channels.stylized);
      map.setPaintProperty('st-lane0', 'line-opacity', ['*', ['get', 'dim'], frame.channels.stylized]);
      map.setPaintProperty('pl-name', 'text-opacity', frame.channels.markers);
    },
  };
  const ctl = { p: 1, onFrame() {}, render() {} };
  globalThis.window = { __tpbus: { ctl, adapter } };
  const capabilities = installInstrumentation(mode);
  return { adapter, map, state: window.__perfInstrumentation, calls, properties, capabilities };
}
const frame = value => ({
  camera: { zoom: 15 + value },
  channels: { stylized: value, markers: 1 - value, labels: 1 - value, buildings: 1 - value },
});

test('deferred decoration keeps moving the camera and applies the final state once', () => {
  const { adapter, state, calls, capabilities } = setup('decor-after');
  assert.deepEqual(capabilities, ['mapRender', 'draw', 'reloadSource']);
  state.start(performance.now());
  adapter.apply(frame(0.3));
  adapter.apply(frame(1));
  assert.deepEqual(
    calls.filter(call => call[0] === 'camera').map(call => call[1].zoom),
    [15.3, 16],
  );
  assert.ok(calls.filter(call => call[0] === 'global').every(call => call[2] === 0));
  state.flush();
  assert.deepEqual(calls.filter(call => call[0] === 'global').at(-1), ['global', 'stylized', 1]);
  const count = calls.length;
  state.flush();
  state.finish();
  assert.equal(calls.length, count);
  adapter.apply(frame(0.5));
  assert.deepEqual(calls.filter(call => call[0] === 'global').at(-1), ['global', 'stylized', 0.5]);
});

test('deferred overlays coalesce updates and do not leak pending state into another run', () => {
  const { adapter, state, properties } = setup('overlays-after');
  for (const final of [0.8, 1]) {
    state.start(performance.now());
    properties.clear();
    adapter.apply(frame(0.2));
    adapter.apply(frame(final));
    assert.equal(properties.has('st-lane0.line-opacity'), false);
    assert.equal(properties.get('pl-name.text-opacity'), 1 - final);
    const snapshot = state.finish();
    assert.deepEqual(properties.get('st-lane0.line-opacity'), ['*', ['get', 'dim'], final]);
    assert.equal(snapshot.suppressed, 2);
    assert.equal(snapshot.diagnostics.filter(event => event.kind === 'flushDeferred').length, 1);
  }
});

test('frozen global state restores the requested endpoint before observation ends', () => {
  const { adapter, state, calls } = setup('theme-frozen');
  state.start(performance.now());
  adapter.apply(frame(0.4));
  adapter.apply(frame(1));
  assert.equal(calls.filter(call => call[0] === 'global').length, 0);
  state.flush();
  assert.deepEqual(
    calls.filter(call => call[0] === 'global'),
    [['global', 'stylized', 1]],
  );
});
