// The diagnostics reads of the web map's own objects (MapAdapter, its StopLayer and SignalLayer), pulled out of main.ts so that
// tests/gl-diagnostics.test.ts can run them on a real MapAdapter: they read private fields at runtime, and a rename there would make
// `cameraAnimating()` silently false (flows would then pass without checking the tween). Step 3.7 moves them to the GL JS backend's diagnostics.
import type { ScenePaintDiag, SignalFeatureDiag } from './diagnostics';

/** The fields of the web map read in place (private in MapAdapter, its GlScene, StopLayer and SignalLayer). */
interface GlAdapterParts {
  appCamera?: { moving?: boolean };
  map?: unknown;
  last?: { stylized: number; labels: number };
  /** MapAdapter's drawing (backends/gl-js/gl-scene.ts), null until its map is built. */
  gl?: { stops?: { markersV?: number } | null; buildingLayer?: string; labelLayers?: readonly string[] } | null;
  signals?: { dirLive?: (t: number) => { features: SignalFeatureDiag[] }; now(): number } | null;
}

export interface GlDiagnosticReads {
  cameraAnimating(): boolean;
  scenePaint(): ScenePaintDiag | null;
  signalFeatures(): readonly SignalFeatureDiag[] | null;
}

/** `adapter` is read on every call (it may be swapped); `hosted()` is true where a renderer host (native, or `?map=gl`) draws the map,
 *  so MapAdapter's objects are not the ones on screen. Both are read per call, not when the diagnostics are installed. */
export function glDiagnosticReads(adapter: () => object, hosted: () => boolean): GlDiagnosticReads {
  const parts = () => adapter() as GlAdapterParts;
  return {
    cameraAnimating: () => !!parts().appCamera?.moving,
    scenePaint: () => {
      const a = parts(),
        g = a.gl;
      if (hosted() || !a.map || !a.last || !g?.stops || g.buildingLayer === undefined || !g.labelLayers) return null;
      return {
        stylized: a.last.stylized,
        labels: a.last.labels,
        markers: g.stops.markersV ?? -1,
        buildingLayer: g.buildingLayer,
        labelLayers: g.labelLayers, // read-only: the same array every frame, not a copy
      };
    },
    signalFeatures: () => {
      const s = parts().signals;
      return s?.dirLive ? s.dirLive(s.now()).features.map(f => ({ k: f.k, id: f.id })) : null;
    },
  };
}
