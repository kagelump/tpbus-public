// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { LAUNCH_GRID, LaunchGrid } from '../src/backends/gl-js/launch-grid';

/** The parts of a MapLibre map the grid uses: a style of `background` then `water`, its images and `movestart` listeners. */
function fakeMap() {
  const layers: { id: string; type: string; paint?: unknown }[] = [
    { id: 'background', type: 'background' },
    { id: 'water', type: 'fill' },
  ];
  const images = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  const map = {
    layers,
    images,
    getLayersOrder: () => layers.map(l => l.id),
    getLayer: (id: string) => layers.find(l => l.id === id),
    addLayer: (layer: { id: string; type: string }, before?: string) => {
      const at = before ? layers.findIndex(l => l.id === before) : layers.length;
      layers.splice(at, 0, layer);
    },
    removeLayer: (id: string) =>
      void layers.splice(
        layers.findIndex(l => l.id === id),
        1,
      ),
    addImage: (id: string) => void images.add(id),
    hasImage: (id: string) => images.has(id),
    removeImage: (id: string) => void images.delete(id),
    on: (ev: string, fn: () => void) => void (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)!).add(fn),
    off: (ev: string, fn: () => void) => void listeners.get(ev)?.delete(fn),
    fire: (ev: string) => [...(listeners.get(ev) ?? [])].forEach(fn => fn()),
    listeners: (ev: string) => listeners.get(ev)?.size ?? 0,
  };
  return map;
}

describe('LaunchGrid', () => {
  let now = 0;
  let settled = false;
  let writable = true;
  let map: ReturnType<typeof fakeMap>;
  let grid: LaunchGrid;
  const ids = () => map.layers.map(l => l.id);

  beforeEach(() => {
    now = 0;
    settled = false;
    writable = true;
    map = fakeMap();
    grid = new LaunchGrid(map as unknown as MapLibreMap, {
      writable: () => writable,
      settled: () => settled,
      deadline: 5000,
      now: () => now,
    });
    const ctx = { fillStyle: '', fillRect: () => {}, getImageData: () => ({}) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('lays the grid just above the background once the splash has gone, and takes it away when dismissed', async () => {
    let gone!: () => void;
    const splashGone = new Promise<void>(r => (gone = r));
    grid.show(splashGone);
    expect(ids()).toEqual(['background', 'water']); // never while the splash fades
    gone();
    await splashGone;
    expect(ids()).toEqual(['background', LAUNCH_GRID, 'water']);
    expect(map.layers[1]!.paint).toEqual({ 'background-pattern': LAUNCH_GRID });
    expect(map.hasImage(LAUNCH_GRID)).toBe(true);
    grid.dismiss(); // the base source settled, or the launch's tile cap
    expect(ids()).toEqual(['background', 'water']);
    expect(map.hasImage(LAUNCH_GRID)).toBe(false);
    expect(map.listeners('movestart')).toBe(0);
  });

  it('lays nothing when the base map has settled by reveal (a warm launch), or after the cap', async () => {
    settled = true;
    grid.show(Promise.resolve());
    await Promise.resolve();
    expect(ids()).toEqual(['background', 'water']);
    settled = false;
    now = 5000;
    grid.show(Promise.resolve());
    await Promise.resolve();
    expect(ids()).toEqual(['background', 'water']);
  });

  it('lays nothing when the base map settles during the splash fade', async () => {
    let gone!: () => void;
    const splashGone = new Promise<void>(r => (gone = r));
    grid.show(splashGone);
    settled = true;
    gone();
    await splashGone;
    expect(ids()).toEqual(['background', 'water']);
  });

  it('the first camera move takes the grid away for good, also one during the splash fade', async () => {
    grid.show(Promise.resolve());
    await Promise.resolve();
    expect(ids()).toContain(LAUNCH_GRID);
    map.fire('movestart');
    expect(ids()).toEqual(['background', 'water']);
    grid.show(Promise.resolve()); // once per launch
    await Promise.resolve();
    expect(ids()).toEqual(['background', 'water']);

    const other = new LaunchGrid(map as unknown as MapLibreMap, {
      writable: () => true,
      settled: () => false,
      deadline: 5000,
      now: () => 0,
    });
    let gone!: () => void;
    const splashGone = new Promise<void>(r => (gone = r));
    other.show(splashGone);
    map.fire('movestart');
    gone();
    await splashGone;
    expect(ids()).toEqual(['background', 'water']);
  });

  it('a dismissal before the splash goes (the launch already over) leaves no grid to lay', async () => {
    let gone!: () => void;
    const splashGone = new Promise<void>(r => (gone = r));
    grid.show(splashGone);
    grid.dismiss();
    gone();
    await splashGone;
    expect(ids()).toEqual(['background', 'water']);
  });
});
