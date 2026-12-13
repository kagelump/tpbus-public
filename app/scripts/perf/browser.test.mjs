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
  const gl = { labels: { setStylized() {} } };
  // What the scene writes to the GL map for one frame of the opening: the camera, an extra (GlScene.setExtras) and a route layer.
  const apply = frame => {
    map.jumpTo(frame.camera);
    map.setPaintProperty('st-lane0', 'line-opacity', ['*', ['get', 'dim'], frame.channels.extras]);
    map.setPaintProperty('rt-line', 'line-opacity', frame.channels.route);
  };
  const ctl = { p: 1, onFrame() {}, render() {} };
  globalThis.window = { __tpbus: { ctl, view: { gl: map }, diagnostics: { gl: () => gl } } };
  const capabilities = installInstrumentation(mode);
  return { apply, map, state: window.__perfInstrumentation, calls, properties, capabilities };
}
const frame = value => ({
  camera: { zoom: 15 + value },
  channels: { extras: value, route: 1 - value },
});

test('instruments the GL map through the view hook and diagnostics', () => {
  const { capabilities } = setup('baseline');
  assert.deepEqual(capabilities, ['mapRender', 'draw', 'reloadSource']);
});

test('deferred overlays coalesce updates and do not leak pending state into another run', () => {
  const { apply, state, properties } = setup('overlays-after');
  for (const final of [0.8, 1]) {
    state.start(performance.now());
    properties.clear();
    apply(frame(0.2));
    apply(frame(final));
    assert.equal(properties.has('st-lane0.line-opacity'), false);
    assert.equal(properties.get('rt-line.line-opacity'), 1 - final);
    const snapshot = state.finish();
    assert.deepEqual(properties.get('st-lane0.line-opacity'), ['*', ['get', 'dim'], final]);
    assert.equal(snapshot.suppressed, 2);
    assert.equal(snapshot.diagnostics.filter(event => event.kind === 'flushDeferred').length, 1);
  }
});
