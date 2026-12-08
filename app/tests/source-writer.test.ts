import { describe, it, expect } from 'vitest';
import { SourceWriter, type WriterMap } from '../src/backends/gl-js/source-writer';

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const fc = (...xs: number[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: xs.map(x => ({ type: 'Feature', properties: { x }, geometry: { type: 'Point', coordinates: [121.5, 25 + x / 1000] } })),
});

/** A stand-in map: sources by id, layers with their visibility, and whether the style takes writes (false while it is rebuilt). */
function fakeMap() {
  const writes: Record<string, number> = {};
  const vis: Record<string, string> = {};
  const sources: Record<string, { setData(d: GeoJSON.GeoJSON): void }> = {};
  const addSource = (id: string) =>
    (sources[id] = {
      setData: () => {
        writes[id] = (writes[id] ?? 0) + 1;
      },
    });
  const state = { writable: true };
  const map: WriterMap = {
    writable: () => state.writable,
    getSource: id => {
      if (!state.writable) throw new Error('style is not done loading');
      return sources[id];
    },
    getLayer: id => (id in vis ? {} : undefined),
    setLayoutProperty: (id, _name, value) => {
      vis[id] = value;
    },
  };
  return { map, writes, vis, addSource, state };
}

function setup() {
  const f = fakeMap();
  f.addSource('lanes');
  f.addSource('route');
  for (const l of ['lane', 'edge', 'line', 'casing']) f.vis[l] = 'visible';
  const w = new SourceWriter(f.map);
  w.track('lanes', ['lane', 'edge']);
  w.track('route', ['line', 'casing']);
  return { ...f, w };
}

describe('SourceWriter', () => {
  it('hides the layers of a source that starts empty', () => {
    const { vis } = setup();
    expect(vis).toEqual({ lane: 'none', edge: 'none', line: 'none', casing: 'none' });
  });

  it('drops a write of nothing to an empty source', () => {
    const { w, writes, vis } = setup();
    expect(w.write('lanes', EMPTY)).toBe(false);
    expect(w.write('lanes', { type: 'FeatureCollection', features: [] })).toBe(false);
    expect(writes.lanes).toBeUndefined();
    expect(vis.lane).toBe('none');
  });

  it('shows the layers when data arrives, and hides them again when it goes', () => {
    const { w, writes, vis } = setup();
    expect(w.write('lanes', fc(1, 2))).toBe(true);
    expect(vis).toMatchObject({ lane: 'visible', edge: 'visible', line: 'none' });
    expect(w.write('lanes', EMPTY)).toBe(true);
    expect(vis).toMatchObject({ lane: 'none', edge: 'none' });
    expect(writes.lanes).toBe(2);
  });

  it('drops a write whose content equals what the source holds, and passes any change', () => {
    const { w, writes } = setup();
    w.write('lanes', fc(1, 2));
    expect(w.write('lanes', fc(1, 2))).toBe(false); // a new object, the same content
    expect(w.write('lanes', fc(1, 3))).toBe(true);
    expect(w.write('lanes', fc(1))).toBe(true);
    expect(writes.lanes).toBe(3);
  });

  it('keeps held layers hidden whatever their source holds, and lets them follow it again', () => {
    const { w, vis } = setup();
    w.hide(['line'], true);
    w.write('route', fc(1));
    expect(vis).toMatchObject({ line: 'none', casing: 'visible' });
    w.hide(['line'], false);
    expect(vis.line).toBe('visible');
    w.hide(['line'], true);
    w.write('route', EMPTY);
    w.hide(['line'], false); // released while the route is empty: stays hidden
    expect(vis).toMatchObject({ line: 'none', casing: 'none' });
  });

  it('remembers by source id: the source object a style rebuild makes new holds the same data', () => {
    const { w, writes, addSource } = setup();
    w.write('lanes', fc(1));
    addSource('lanes'); // a new source object, from the snapshot of the old one
    expect(w.write('lanes', fc(1))).toBe(false);
    expect(w.write('lanes', fc(2))).toBe(true);
    expect(writes.lanes).toBe(2);
  });

  it('while the style cannot take writes, keeps the latest data and sends only that after the rebuild', () => {
    const { w, writes, vis, state } = setup();
    w.write('lanes', fc(1));
    state.writable = false;
    expect(w.write('lanes', fc(2))).toBe(false);
    expect(w.write('lanes', fc(3))).toBe(false);
    expect(w.write('route', fc(4))).toBe(false);
    expect(writes).toEqual({ lanes: 1 });
    expect(vis.line).toBe('none'); // nothing touched the map
    state.writable = true;
    vis.lane = 'none'; // a visibility the snapshot did not have is set right again
    w.afterRebuild();
    expect(writes).toEqual({ lanes: 2, route: 1 });
    expect(vis).toMatchObject({ lane: 'visible', line: 'visible', casing: 'visible' });
    w.afterRebuild(); // nothing left to send
    expect(writes).toEqual({ lanes: 2, route: 1 });
  });

  it('drops a pending write that ends where the map already is', () => {
    const { w, writes, state } = setup();
    w.write('lanes', fc(1));
    state.writable = false;
    w.write('lanes', fc(2));
    w.write('lanes', fc(1));
    state.writable = true;
    w.afterRebuild();
    expect(writes.lanes).toBe(1);
  });

  it('hides layers asked for while the style is gone once it is back', () => {
    const { w, vis, state } = setup();
    w.write('route', fc(1));
    state.writable = false;
    w.hide(['line'], true);
    expect(vis.line).toBe('visible');
    state.writable = true;
    w.afterRebuild();
    expect(vis).toMatchObject({ line: 'none', casing: 'visible' });
  });

  it('ignores a source the map does not have', () => {
    const { w } = setup();
    expect(w.write('nope', fc(1))).toBe(false);
  });
});
