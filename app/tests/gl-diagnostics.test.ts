// @vitest-environment happy-dom
// The diagnostics reads of the GL JS backend (app/gl-diagnostics.ts) on a real GlScene: `signalFeatures` reads the signal layer's private
// `dirLive` at runtime, so a rename there must fail here, not turn it silently null in the flows.
import { describe, expect, it, vi } from 'vitest';
import { glDiagnosticReads } from '../src/app/gl-diagnostics';
import type { GlBackend } from '../src/app/platform';
import { SignalLayer } from '../src/backends/gl-js/signal-layer';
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
    const reads = glDiagnosticReads(backend);
    expect(reads.gl()).toBeNull();
    built = true;
    const gl = reads.gl()!;
    expect(gl.map).toBe(scene.map);
    expect(gl.stops).toBe(scene.stops);
    expect(gl.labels).toBe(scene.labels);
    expect(gl.buses).toBe(scene.buses);
    expect(gl.signals).toBe(scene.signals);
    expect(gl.scene).toBe(scene);
    expect(gl.tileSummary()).toBeNull();
    expect(glDiagnosticReads(null).gl()).toBeNull();
    expect(glDiagnosticReads(null).signalFeatures()).toBeNull();
  });

  it("signalFeatures calls the signal layer's dirLive", () => {
    // dirLive is private: the read goes through the real method name
    expect(typeof (SignalLayer.prototype as unknown as { dirLive: unknown }).dirLive).toBe('function');
    const { scene } = fakeGlScene();
    const dirLive = vi
      .spyOn(scene.signals as unknown as { dirLive(t: number): unknown }, 'dirLive')
      .mockReturnValue({ features: [{ k: 'h', id: 'd:A', x: 1 }] });
    const reads = glDiagnosticReads({
      map: () => undefined,
      scene: () => scene,
      tileSummary: () => null,
      glCalls: () => undefined,
      showLaunchGrid: () => {},
    });
    expect(reads.signalFeatures()).toEqual([{ k: 'h', id: 'd:A' }]);
    expect(dirLive).toHaveBeenCalledOnce();
  });
});
