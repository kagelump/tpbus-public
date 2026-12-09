// The diagnostics reads of the GL JS backend's own objects (app/platform.ts `GlBackend`: the MapLibre map and GlScene's layers), for the
// browser flows that check how GL JS draws (marked GL-specific; a native renderer has none of them). Pulled out of bootstrap.ts so that
// tests/gl-diagnostics.test.ts can run them on a real GlScene: `signalFeatures` reads a private method at runtime, and a rename there
// would make it silently null.
import type { GlBackend } from './platform';
import type { GlBackendDiag, SignalFeatureDiag } from './diagnostics';

export interface GlDiagnosticReads {
  signalFeatures(): readonly SignalFeatureDiag[] | null;
  gl(): GlBackendDiag | null;
}

/** The signal layer's private reads (backends/gl-js/signal-layer.ts). */
interface SignalParts {
  dirLive?: (t: number) => { features: SignalFeatureDiag[] };
  now(): number;
}

/** `backend` is the GL JS backend (null on a native renderer); its parts are read on every call (they exist once the map is built). */
export function glDiagnosticReads(backend: GlBackend | null): GlDiagnosticReads {
  const signals = () => (backend?.scene()?.signals ?? null) as SignalParts | null;
  return {
    signalFeatures: () => {
      const s = signals();
      return s?.dirLive ? s.dirLive(s.now()).features.map(f => ({ k: f.k, id: f.id })) : null;
    },
    gl: () => {
      const map = backend?.map(),
        scene = backend?.scene();
      if (!backend || !map || !scene) return null;
      return {
        map,
        stops: scene.stops,
        labels: scene.labels,
        buses: scene.buses,
        signals: scene.signals,
        scene,
        tileSummary: () => backend.tileSummary(),
      };
    },
  };
}
