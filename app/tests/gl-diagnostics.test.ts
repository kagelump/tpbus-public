// @vitest-environment happy-dom
// The diagnostics reads of the web map (app/gl-diagnostics.ts) on a real MapAdapter: they read its private fields at runtime, so a
// rename there must fail here, not turn `cameraAnimating()` silently false in the flows.
import { describe, expect, it } from 'vitest';
import { glDiagnosticReads } from '../src/app/gl-diagnostics';
import { MapAdapter } from '../src/backends/gl-js/map-adapter';
import { SignalLayer } from '../src/backends/gl-js/signal-layer';
import type { AppMap } from '../src/ui/map-api';
import type { GlScene } from '../src/backends/gl-js/gl-scene';
import { fakeGlScene } from './fixtures/fake-gl-scene';
import { fakeMapLibre } from './fixtures/fake-maplibre';

describe('glDiagnosticReads on a real MapAdapter', () => {
  it('cameraAnimating follows AppCamera, and scenePaint reads the adapter fields live', () => {
    const fake = fakeMapLibre();
    const adapter = new MapAdapter();
    (adapter as unknown as { attachDriver(m: AppMap): void }).attachDriver(fake.map);
    const reads = glDiagnosticReads(
      () => adapter,
      () => false,
    );
    expect(reads.cameraAnimating()).toBe(false);
    adapter.appCamera.moved();
    expect(reads.cameraAnimating()).toBe(true);
    // the layers are not built here: no paint yet, then the real fields once the adapter's drawing (GlScene) exists
    expect(reads.scenePaint()).toBeNull();
    const a = adapter as unknown as { gl: GlScene; last: { stylized: number; labels: number } };
    a.gl = fakeGlScene({}, fake).scene;
    a.gl.stops.setMarkers(0);
    expect(reads.scenePaint()).toEqual({
      stylized: a.last.stylized,
      labels: a.last.labels,
      markers: 0,
      buildingLayer: 'building-3d',
      labelLayers: ['road-label'],
    });
    expect(reads.scenePaint()!.labelLayers).toBe(a.gl.labelLayers);
    expect(
      glDiagnosticReads(
        () => adapter,
        () => true,
      ).scenePaint(),
    ).toBeNull();
    adapter.driver!.dispose();
  });

  it("signalFeatures calls the signal layer's dirLive", () => {
    // dirLive is private and the layer needs a built map: the read goes through the real method name
    expect(typeof (SignalLayer.prototype as unknown as { dirLive: unknown }).dirLive).toBe('function');
    expect(
      glDiagnosticReads(
        () => ({}),
        () => false,
      ).signalFeatures(),
    ).toBeNull();
  });
});
