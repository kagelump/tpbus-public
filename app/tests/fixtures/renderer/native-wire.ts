import {
  RENDERER_PROTOCOL_VERSION,
  type CameraCommand,
  type RendererEvent,
  type RendererStyleConfig,
  type SceneReplay,
  type SceneTransaction,
} from '../../../src/renderer-api';
import type { NativeRendererBridge } from '../../../src/renderers/native-renderer-client';
import { FakeRenderer } from './fake-renderer';

/**
 * In-process typed bridge test double verifying exact JSON wire serialization/deserialization
 * through either native client, backed by FakeRenderer's deterministic protocol engine.
 */
export function createWireMockBridge(opts: { maxCachedPaths?: number; protocolVersion?: number } = {}) {
  const core = new FakeRenderer({ maxCachedPaths: opts.maxCachedPaths });
  const directListeners = new Set<(e: RendererEvent) => void>();
  core.subscribe(event => {
    // Round-trip through JSON to verify wire serializability
    const cloned = JSON.parse(JSON.stringify(event)) as RendererEvent;
    for (const fn of directListeners) fn(cloned);
  });

  const bridge: NativeRendererBridge = {
    async initialize({ payload }) {
      const req = JSON.parse(payload);
      await core.initialize({
        generation: req.generation,
        initialCamera: req.initialCamera,
        initialScene: req.initialScene,
        styleConfig: req.styleConfig,
      });
      return {
        protocolVersion: opts.protocolVersion ?? RENDERER_PROTOCOL_VERSION,
        closeUpVehicleQuads: true,
        tiltLevels: ['flat', 'tilted'],
        persistentOfflineBasemap: true,
      };
    },
    async suspend() {
      await core.suspend();
    },
    async resume({ payload }) {
      const replay = JSON.parse(payload) as SceneReplay;
      await core.resume(replay);
    },
    async dispose() {
      await core.dispose();
    },
    async applyStyleConfig({ payload }) {
      const cfg = JSON.parse(payload) as RendererStyleConfig;
      const res = await core.applyStyleConfig(cfg);
      return { accepted: res.accepted, clamped: res.clamped, effectiveJson: JSON.stringify(res.effective) };
    },
    getDiagnostics: () => core.getDiagnostics(),
    resetDiagnostics: () => core.resetDiagnostics(),
    postDirect(json) {
      const msg = JSON.parse(json) as {
        protocolVersion: number;
        kind: string;
        transaction?: SceneTransaction;
        command?: CameraCommand;
        cancelCommandId?: string;
      };
      if (msg.protocolVersion !== RENDERER_PROTOCOL_VERSION) return;
      if (msg.kind === 'update' && msg.transaction) core.update(msg.transaction);
      else if (msg.kind === 'requestCamera' && msg.command) core.requestCamera(msg.command);
      else if (msg.kind === 'cancelCamera' && msg.cancelCommandId) core.cancelCamera(msg.cancelCommandId);
    },
    subscribeDirect(fn) {
      directListeners.add(fn);
      return () => directListeners.delete(fn);
    },
  };

  return { bridge, core };
}

