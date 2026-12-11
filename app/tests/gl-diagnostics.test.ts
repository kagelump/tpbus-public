// @vitest-environment happy-dom
// The diagnostics reads of the GL JS backend (app/gl-diagnostics.ts) on a real GlScene; the signal features are the host's signal
// coordinator's.
import { describe, expect, it, vi } from 'vitest';
import { glDiagnosticReads } from '../src/app/gl-diagnostics';
import type { GlBackend } from '../src/app/platform';
import { fakeGlScene } from './fixtures/fake-gl-scene';

describe('glDiagnosticReads', () => {
  it('reads the GL backend once its map and scene exist, and nothing on a native renderer', () => {
    const { scene } = fakeGlScene();
    let built = false;
    const backend: GlBackend = {
      map: () => (built ? (scene.map as never) : undefined),
      scene: () => (built ? scene : null),
      tileSummary: () => null,
      glCalls: () => undefined,
      showLaunchGrid: () => {},
    };
    const signals = { features: () => null };
    const reads = glDiagnosticReads(backend, signals);
    expect(reads.gl()).toBeNull();
    built = true;
    const gl = reads.gl()!;
    expect(gl.map).toBe(scene.map);
    expect(gl.stops).toBe(scene.stops);
    expect(gl.labels).toBe(scene.labels);
    expect(gl.buses).toBe(scene.buses);
    expect(gl.signals).toBe(signals);
    expect(gl.scene).toBe(scene);
    expect(gl.tileSummary()).toBeNull();
    expect(glDiagnosticReads(null, signals).gl()).toBeNull();
    expect(glDiagnosticReads(null, { features: () => [{ k: 'h', id: 'd:A' }] }).signalFeatures()).toBeNull();
  });

  it("signalFeatures are the signal coordinator's features, kind and id only", () => {
    const { scene } = fakeGlScene();
    const features = vi.fn(() => [{ k: 'h' as const, id: 'd:A', x: 1 }]);
    const reads = glDiagnosticReads(
      {
        map: () => undefined,
        scene: () => scene,
        tileSummary: () => null,
        glCalls: () => undefined,
        showLaunchGrid: () => {},
      },
      { features },
    );
    expect(reads.signalFeatures()).toEqual([{ k: 'h', id: 'd:A' }]);
    expect(features).toHaveBeenCalledOnce();
  });
});
