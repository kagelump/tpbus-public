// The default Capacitor bridge of NativeAndroidRenderer: when it attaches a compiled base style.
import { beforeEach, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({
  initialize: vi.fn(async (_: { payload: string }) => ({})),
  resume: vi.fn(async (_: { payload: string }) => {}),
  submit: vi.fn(async (_: { payload: string }) => {}),
  addListener: vi.fn(async () => ({ remove: async () => {} })),
}));
const loadBaseStyle = vi.hoisted(() => vi.fn());

vi.mock('../src/data/base-style', async orig => ({
  ...(await orig<typeof import('../src/data/base-style')>()),
  loadBaseStyle,
}));
vi.mock('../src/renderers/native-renderer-client', async orig => ({
  ...(await orig<typeof import('../src/renderers/native-renderer-client')>()),
  nativeRendererPlugin: plugin,
}));

import { androidBridge, resetAndroidBaseStyleForTests } from '../src/renderers/native-android-renderer';

const base = {
  version: 8,
  sources: {},
  layers: [{ id: 'name', type: 'symbol', layout: { 'text-field': ['get', 'name'] } }],
};
const basemap = (language = 'zh-Hant', stopTheme = 'grey') => ({ theme: 'sage', stopTheme, language, landmarkPriority: 'normal' });
const update = (bm?: object) =>
  JSON.stringify({
    protocolVersion: 1,
    kind: 'update',
    generation: 1,
    transaction: { generation: 1, revision: 2, replace: bm ? { basemap: bm } : { fleet: {} } },
  });
const sent = (fn: { mock: { calls: [{ payload: string }][] } }) =>
  fn.mock.calls.map(c => JSON.parse(c[0].payload) as { baseStyleJSON?: string });

beforeEach(() => {
  resetAndroidBaseStyleForTests();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('attaches the style on initialize and then only when theme, stop theme or language change', async () => {
  loadBaseStyle.mockResolvedValue(base);
  const bridge = androidBridge();
  bridge.subscribeDirect(() => {});
  await bridge.initialize({ payload: JSON.stringify({ generation: 1, initialScene: { basemap: basemap() } }) });
  expect(sent(plugin.initialize)[0]!.baseStyleJSON).toBeTypeOf('string');

  bridge.postDirect(update()); // fleet tick
  bridge.postDirect(update(basemap())); // unchanged basemap
  bridge.postDirect(update(basemap('en'))); // language change
  bridge.postDirect(update(basemap('en', 'classic'))); // stop theme change
  expect(sent(plugin.submit).map(p => p.baseStyleJSON !== undefined)).toEqual([false, false, true, true]);
  const english = JSON.parse(sent(plugin.submit)[2]!.baseStyleJSON!);
  expect(english.layers[0].layout['text-field'][0]).toBe('coalesce');
  expect(loadBaseStyle).toHaveBeenCalledTimes(1);
});

it('retries the base style after an offline start and sends it with the next basemap update', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  loadBaseStyle.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(base);
  const bridge = androidBridge();
  await bridge.initialize({ payload: JSON.stringify({ generation: 1, initialScene: { basemap: basemap() } }) });
  expect(sent(plugin.initialize)[0]!.baseStyleJSON).toBeUndefined();

  bridge.postDirect(update(basemap())); // within the retry window: no new fetch
  expect(loadBaseStyle).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 31_000);
  bridge.postDirect(update(basemap())); // starts the retry
  await vi.waitFor(() => expect(loadBaseStyle).toHaveBeenCalledTimes(2));
  await Promise.resolve();
  bridge.postDirect(update(basemap()));
  expect(sent(plugin.submit).map(p => p.baseStyleJSON !== undefined)).toEqual([false, false, true]);
});

it('shares one base style with recovery bridges', async () => {
  loadBaseStyle.mockResolvedValue(base);
  for (let i = 0; i < 2; i++) {
    await androidBridge().initialize({ payload: JSON.stringify({ generation: i + 1, initialScene: { basemap: basemap() } }) });
  }
  expect(loadBaseStyle).toHaveBeenCalledTimes(1);
  expect(sent(plugin.initialize).every(p => typeof p.baseStyleJSON === 'string')).toBe(true);
});
