// A base style without the bundled icon sheet and fonts (the public repo's stand-in): nothing asks for them.
import { describe, expect, it } from 'vitest';
import { glyphSource, useBundledIcons } from '../src/data/base-style';

describe('a style without bundled icons and fonts', () => {
  it('asks for no icon sheet when the style has none', () => {
    const s = useBundledIcons<{ sprite?: unknown; glyphs?: unknown; layers?: unknown[] }>(
      { glyphs: 'https://x/{fontstack}/{range}.pbf', layers: [] },
      'capacitor://localhost',
    );
    expect(s.sprite).toBeUndefined();
    expect(s.glyphs).toBe('tpbus-glyphs://{fontstack}/{range}');
  });
  it('answers a bundled font range from the bundle only where this checkout has the fonts (__BUNDLED_GLYPHS__)', () => {
    const src = glyphSource('tpbus-glyphs://Noto%20Sans%20Regular/0-255')!;
    if (__BUNDLED_GLYPHS__) expect(src).toMatch(/\/map\/fonts\/Noto%20Sans%20Regular\/0-255\.pbf$/);
    else expect(src).toBe('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf');
  });
  it("asks the map host's glyphs for a range not bundled", () => {
    expect(
      glyphSource('tpbus-glyphs://Noto%20Sans%20Regular/0-255', { remote: true, glyphs: 'https://b/fonts/{fontstack}/{range}.pbf' }),
    ).toBe('https://b/fonts/Noto%20Sans%20Regular/0-255.pbf');
  });
  it('can answer a bundled font range from OpenFreeMap instead', () => {
    expect(glyphSource('tpbus-glyphs://Noto%20Sans%20Regular/0-255', { remote: true })).toBe(
      'https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf',
    );
  });
});
