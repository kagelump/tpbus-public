// GlScene (backends/gl-js/gl-scene.ts) on the fake MapLibre map: a two-layer base style, markers and 2D canvases that draw nothing.
import { vi } from 'vitest';
import { GlScene, type GlSceneOptions } from '../../src/backends/gl-js/gl-scene';
import { DEFAULT_THEMES } from '../../src/core/theme';
import { AppCamera } from '../../src/presentation/app-camera';
import { fakeMapLibre } from './fake-maplibre';

/** A DOM marker that is never placed: GlScene's "you" dot and the stop labels' pills. */
export class FakeMarker {
  private lngLat: [number, number] = [0, 0];
  private offset = { x: 0, y: 0 };
  readonly element: HTMLElement;
  added = false;
  constructor(o: { element?: HTMLElement } = {}) {
    this.element = o.element ?? document.createElement('div');
  }
  setLngLat(ll: [number, number]) {
    this.lngLat = [ll[0], ll[1]];
    return this;
  }
  getLngLat() {
    return { lng: this.lngLat[0], lat: this.lngLat[1], toArray: () => this.lngLat };
  }
  setOffset(o: [number, number]) {
    this.offset = { x: o[0], y: o[1] };
    return this;
  }
  getOffset() {
    return this.offset;
  }
  addTo() {
    this.added = true;
    return this;
  }
  remove() {
    this.added = false;
    return this;
  }
  getElement() {
    return this.element;
  }
  setSubpixelPositioning() {
    return this;
  }
}

/** A 2D context that draws nothing (happy-dom has none): GlScene draws its images on canvases. */
export function stubCanvas2d() {
  const ctx: Record<string | symbol, unknown> = new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) =>
      k in t
        ? t[k]
        : k === 'getImageData' || k === 'createImageData'
          ? (_x: number, _y: number, w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
          : k === 'measureText'
            ? () => ({ width: 10 })
            : () => ctx,
    set: (t, k, v) => ((t[k] = v), true),
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
}

export const BASE_STYLE = {
  layers: [
    { id: 'building-3d', type: 'fill-extrusion', source: 'openmaptiles' },
    { id: 'road-label', type: 'symbol', source: 'openmaptiles' },
  ],
};

/** GlScene over a fake map holding the base style's layers. */
export function fakeGlScene(o: Partial<GlSceneOptions> = {}, fake = fakeMapLibre()) {
  stubCanvas2d();
  for (const l of BASE_STYLE.layers) (fake.map as unknown as { addLayer(l: unknown): void }).addLayer(l);
  const scene = new GlScene(fake.map, {
    Marker: FakeMarker as never,
    style: BASE_STYLE,
    themes: DEFAULT_THEMES,
    appCamera: new AppCamera(
      f => setTimeout(f, 0) as never,
      () => 0,
    ),
    places: [],
    weightOf: () => 1,
    lang: 'zh-Hant',
    laneStrength: () => 1,
    isRouteGestureActive: () => false,
    onRouteDropped: vi.fn(),
    ...o,
  });
  return { fake, scene };
}
