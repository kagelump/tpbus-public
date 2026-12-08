import { describe, expect, it } from 'vitest';
import { onStyleRebuilt, styleWritable } from '../src/backends/gl-js/map-rebuild';

/** Just enough of a MapLibre map: `style` (null while the context is lost) and its events. */
function fakeMap() {
  const on = new Map<string, (() => void)[]>(),
    once = new Map<string, (() => void)[]>();
  const map = {
    style: { _loaded: true } as { _loaded: boolean } | null,
    on: (type: string, f: () => void) => void on.set(type, [...(on.get(type) ?? []), f]),
    once: (type: string, f: () => void) => void once.set(type, [...(once.get(type) ?? []), f]),
    fire(type: string) {
      const fs = [...(on.get(type) ?? []), ...(once.get(type) ?? [])];
      once.delete(type);
      for (const f of fs) f();
    },
  };
  return map;
}

describe('map style rebuilds', () => {
  it('says the style takes writes only while it exists and has loaded', () => {
    const m = fakeMap();
    expect(styleWritable(m as never)).toBe(true);
    m.style = null; // the WebGL context is lost
    expect(styleWritable(m as never)).toBe(false);
    m.style = { _loaded: false }; // rebuilt, loading on the next frame
    expect(styleWritable(m as never)).toBe(false);
  });

  it('restores once the rebuilt style has loaded, after each rebuild', () => {
    const m = fakeMap();
    let restored = 0;
    onStyleRebuilt(m as never, () => restored++);
    m.style = { _loaded: false };
    m.fire('webglcontextrestored');
    expect(restored).toBe(0); // writes would throw "Style is not done loading"
    m.style._loaded = true;
    m.fire('style.load');
    expect(restored).toBe(1);
    m.fire('style.load'); // a later style load on its own is not a rebuild
    expect(restored).toBe(1);
    m.fire('webglcontextrestored'); // already loaded: restore at once
    expect(restored).toBe(2);
  });
});
