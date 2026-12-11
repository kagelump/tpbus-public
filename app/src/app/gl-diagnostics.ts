// The diagnostics reads of the GL JS backend's own objects (app/platform.ts `GlBackend`: the MapLibre map and GlScene's layers), for the
// browser flows that check how GL JS draws (marked GL-specific; a native renderer has none of them). Pulled out of bootstrap.ts so that
// tests/gl-diagnostics.test.ts can run them on a real GlScene. `signals` is the host's signal coordinator, which picks the heads every
// backend draws (camera-settle reads its refreshes and timer).
import type { GlBackend } from './platform';
import type { GlBackendDiag, SignalFeatureDiag } from './diagnostics';

export interface GlDiagnosticReads {
  signalFeatures(): readonly SignalFeatureDiag[] | null;
  gl(): GlBackendDiag | null;
}

/** What the diagnostics read of the signal coordinator (renderer-host/signal-coordinator.ts). */
export interface SignalFeatureSource {
  features(): readonly SignalFeatureDiag[] | null;
}

/**
 * `backend` is the GL JS backend (null on a native renderer); its parts are read on every call (they exist once the map is built).
 * `signals`: the host's signal coordinator, whose heads the GL map draws.
 */
export function glDiagnosticReads(backend: GlBackend | null, signals: SignalFeatureSource | null): GlDiagnosticReads {
  return {
    signalFeatures: () => (backend ? (signals?.features()?.map(f => ({ k: f.k, id: f.id })) ?? null) : null),
    gl: () => {
      const map = backend?.map(),
        scene = backend?.scene();
      if (!backend || !map || !scene) return null;
      return {
        map,
        stops: scene.stops,
        labels: scene.labels,
        buses: scene.buses,
        signals,
        scene,
        tileSummary: () => backend.tileSummary(),
      };
    },
  };
}
