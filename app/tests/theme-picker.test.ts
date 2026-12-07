import { describe, expect, it } from 'vitest';
import { themeGroupHtml, themeName } from '../src/ui/theme-picker';
import { THEMES, THEME_IDS } from '../src/core/theme';

const radios = (html: string) =>
  [...html.matchAll(/<input type="radio" name="(\w+)" value="(\w+)"( checked)?/g)].map(m => [m[1], m[2], !!m[3]]);

describe('theme picker', () => {
  it('offers every preset once, as radios of its group, with only the saved one checked', () => {
    const html = themeGroupHtml('en', 'stoptheme', 'classic');
    expect(radios(html)).toEqual(THEME_IDS.map(id => ['stoptheme', id, id === 'classic']));
    expect(radios(themeGroupHtml('en', 'maptheme', 'sage')).filter(r => r[2])).toEqual([['maptheme', 'sage', true]]);
  });
  it('labels the groups and presets in both languages', () => {
    expect(themeGroupHtml('en', 'maptheme', 'sage')).toContain('<legend>Map and routes</legend>');
    expect(themeGroupHtml('zh-Hant', 'maptheme', 'sage')).toContain('<legend>地圖與路線</legend>');
    expect(themeGroupHtml('en', 'stoptheme', 'sage')).toContain('<legend>Stop details</legend>');
    expect(themeGroupHtml('zh-Hant', 'stoptheme', 'sage')).toContain('<legend>站牌詳細</legend>');
    for (const id of THEME_IDS) {
      expect(themeName('en', id)).not.toBe(themeName('zh-Hant', id));
      expect(themeGroupHtml('zh-Hant', 'maptheme', 'sage')).toContain(`<span>${themeName('zh-Hant', id)}</span>`);
    }
  });
  it("draws each swatch from that preset's own colours", () => {
    const html = themeGroupHtml('en', 'maptheme', 'sage');
    for (const id of THEME_IDS) expect(html).toContain(`--bg:${THEMES[id].base.background};--road:${THEMES[id].surface.major}`);
  });
});
