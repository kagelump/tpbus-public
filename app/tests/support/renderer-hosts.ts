// RendererMapHost on either kind, as src/app/platform.ts builds it but over test renderers: `native` over a renderer the test makes (a
// NativeRendererClient on a mock bridge), `gl` over GlJsRenderer on the in-memory driver (support/mock-gl-driver). The host's tests run on
// both kinds (step 3.6c).
import type { Camera } from '../../src/core/scene';
import { toAxes } from '../../src/renderer-host/camera-driver';
import { RendererMapHost, type HostRenderer } from '../../src/renderer-host/renderer-map-host';
import { GlJsRenderer } from '../../src/renderers/gl-js-renderer';
import { createMockGlDriver } from './mock-gl-driver';

export type HostKind = 'native' | 'gl';
export const HOST_KINDS: readonly HostKind[] = ['native', 'gl'];

/** A GlJsRenderer over a new in-memory driver opened at `start`. */
export function glRenderer(start: Camera): GlJsRenderer {
  return new GlJsRenderer(createMockGlDriver(toAxes(start)).driver);
}

/**
 * A host of this kind. `native`: the renderer `make` makes, again for a replacement (two at most, as the native host's policy). `gl`:
 * GlJsRenderer, with no replacement (platform's GL policy).
 */
export function rendererHost(kind: HostKind, start: Camera, make: () => HostRenderer): RendererMapHost {
  return kind === 'native'
    ? new RendererMapHost({ kind, renderer: make(), makeRenderer: make, recovery: { maxReplacements: 2, fallBack: () => false } })
    : new RendererMapHost({
        kind,
        makeRenderer: () => glRenderer(start),
        recovery: { maxReplacements: 0, fallBack: () => false },
        stopCatalog: () => {},
      });
}
