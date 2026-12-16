// renderers/native-renderer-client: the native's `metroLayer` capability reaches the presenter, which sends the scene's `metro` part
// (contract §21) only to a renderer that reports it; an older binary reports nothing and gets no part.
import { describe, expect, it } from 'vitest';
import { RENDERER_PROTOCOL_VERSION } from '../src/renderer-api';
import { NativeRendererClient, type NativeRendererBridge } from '../src/renderers/native-renderer-client';
import { emptyScene, taipeiCamera } from './fixtures/renderer/scenes';

async function caps(metroLayer: boolean | undefined) {
  const bridge: NativeRendererBridge = {
    initialize: async () => ({
      protocolVersion: RENDERER_PROTOCOL_VERSION,
      closeUpVehicleQuads: true,
      tiltLevels: ['flat'],
      persistentOfflineBasemap: true,
      ...(metroLayer === undefined ? {} : { metroLayer }),
    }),
    suspend: async () => {},
    resume: async () => {},
    dispose: async () => {},
    applyStyleConfig: async ({ payload }) => ({ accepted: true, clamped: false, effectiveJson: payload }),
    getDiagnostics: async () => {
      throw new Error('unused');
    },
    resetDiagnostics: async () => {},
    postDirect: () => {},
    subscribeDirect: () => () => {},
  };
  const client = new NativeRendererClient(bridge, { loadBaseStyleJson: async () => undefined, trace: null, platform: () => 'ios' });
  return client.initialize({ generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
}

describe('the native MRT layer capability', () => {
  it('is passed on when the native reports it, and false when an older binary does not', async () => {
    expect((await caps(true)).metroLayer).toBe(true);
    expect((await caps(undefined)).metroLayer).toBe(false);
  });
});
