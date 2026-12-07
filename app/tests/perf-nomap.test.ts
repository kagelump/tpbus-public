import { describe, expect, it } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { countCalls, hideAllLayers, stopMapDrawing } from '../src/ui/perf-nomap';

describe('perf map switched off (VITE_PERF_MAP=none)', () => {
  it('hides every layer of a style, keeping the layers and their other layout', () => {
    const style = {
      layers: [
        { id: 'bg', type: 'background' },
        { id: 'road', type: 'line', layout: { 'line-cap': 'butt', visibility: 'visible' } },
      ],
    };
    hideAllLayers(style);
    expect(style.layers).toEqual([
      { id: 'bg', type: 'background', layout: { visibility: 'none' } },
      { id: 'road', type: 'line', layout: { 'line-cap': 'butt', visibility: 'none' } },
    ]);
  });

  it('counts calls to every method of a context, and still makes them', () => {
    class Ctx {
      cleared = 0;
      clear() {
        this.cleared++;
      }
      drawArrays() {}
    }
    const gl = new Ctx(),
      n = countCalls(gl);
    gl.clear();
    gl.drawArrays();
    gl.clear();
    expect(n()).toBe(3);
    expect(gl.cleared).toBe(2);
  });

  it('stubs the painter, hides layers as they are added or shown, and hides the canvas', () => {
    const calls: unknown[][] = [];
    let drew = 0;
    const gl = { clear: () => drew++ };
    const canvas = { style: {} as Record<string, string> };
    const fake = {
      painter: { render: () => drew++, setBaseState: () => drew++, context: { gl } },
      addLayer: (...a: unknown[]) => calls.push(['addLayer', ...a]),
      setLayoutProperty: (...a: unknown[]) => calls.push(['setLayoutProperty', ...a]),
      getCanvas: () => canvas,
    };
    const map = fake as unknown as MapLibreMap;
    const off = stopMapDrawing(map);
    fake.painter.render();
    fake.painter.setBaseState();
    expect(drew).toBe(0);
    map.addLayer({ id: 'x', type: 'line', source: 's', layout: { 'line-cap': 'round' } }, 'before');
    map.setLayoutProperty('x', 'visibility', 'visible');
    map.setLayoutProperty('x', 'line-cap', 'butt');
    expect(calls).toEqual([
      ['addLayer', { id: 'x', type: 'line', source: 's', layout: { 'line-cap': 'round', visibility: 'none' } }, 'before'],
      ['setLayoutProperty', 'x', 'visibility', 'none'],
      ['setLayoutProperty', 'x', 'line-cap', 'butt'],
    ]);
    expect(canvas.style.visibility).toBe('hidden');
    expect(off.glCalls()).toBe(0);
    gl.clear();
    expect(off.glCalls()).toBe(1);
  });
});
