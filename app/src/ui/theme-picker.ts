// The ⋯ → Map colours dialog's two radio groups (map and route view, stop detail view): pure state → HTML, wired up in bootstrap.ts.
import { type Lang, tr } from '../core/i18n';
import { THEMES, THEME_IDS, type ThemeId } from '../core/theme';
import { esc } from './cards';

const NAMES: Record<ThemeId, [string, string]> = { sage: ['鼠尾草綠', 'Sage'], classic: ['經典', 'Classic'], grey: ['灰階', 'Grey'] };
export const themeName = (lang: Lang, id: ThemeId) => tr(lang, ...NAMES[id]);

export type ThemeGroup = 'maptheme' | 'stoptheme';
/** One group's legend and preset choices, each a radio (named after the group) with a swatch of its background, main road and park. */
export function themeGroupHtml(lang: Lang, group: ThemeGroup, chosen: ThemeId): string {
  const legend = group === 'maptheme' ? tr(lang, '地圖與路線', 'Map and routes') : tr(lang, '站牌詳細', 'Stop details');
  const opts = THEME_IDS.map(id => {
    const t = THEMES[id];
    const sw = `--bg:${t.base.background};--road:${t.surface.major};--park:${t.base.park}`;
    return (
      `<label class="theme-opt"><input type="radio" name="${group}" value="${id}"${id === chosen ? ' checked' : ''} />` +
      `<span class="swatch" style="${esc(sw)}" aria-hidden="true"></span><span>${esc(themeName(lang, id))}</span></label>`
    );
  }).join('');
  return `<legend>${esc(legend)}</legend><div class="theme-opts">${opts}</div>`;
}
