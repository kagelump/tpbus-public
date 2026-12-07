// A base style without the bundled icon sheet and fonts (the public repo's stand-in, #543): nothing asks for them.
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
  it('can answer a bundled font range from OpenFreeMap instead', () => {
    expect(glyphSource('tpbus-glyphs://Noto%20Sans%20Regular/0-255', { remote: true })).toBe(
      'https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf',
    );
  });
});
