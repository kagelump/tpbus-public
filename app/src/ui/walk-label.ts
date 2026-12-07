// How far a stop is on foot, as every list shows it: two footprints and the minutes ("👣 4分"), as compact as a row allows. The minutes
// are an estimate from straight-line distance (core/walk), never a walking route, so each list says so once (WALK_NOTE) and the spoken
// label keeps the 約 / about. Beyond a walk (WALK_MAX_MIN) a stop shows its straight-line distance instead. Pure: state -> HTML.
import { type Lang, tr } from '../core/i18n';
import { walkMinutes } from '../core/walk';
import { esc } from './cards';

/** Two footprints, the left one behind: a walk, in the text colour. */
const FEET =
  '<svg class="walk-feet" viewBox="0 0 16 16" focusable="false" aria-hidden="true"><g fill="currentColor"><ellipse cx="4.6" cy="8.9" rx="2.1" ry="3.1" transform="rotate(-8 4.6 8.9)"/><ellipse cx="5.1" cy="13.7" rx="1.5" ry="1.25"/><ellipse cx="11.4" cy="4.4" rx="2.1" ry="3.1" transform="rotate(8 11.4 4.4)"/><ellipse cx="10.9" cy="9.2" rx="1.5" ry="1.25"/></g></svg>';

/** The footnote a list with walking times carries once. */
export const walkNote = (lang: Lang) =>
  tr(lang, '步行時間依直線距離估算，非步行路線', 'Walking times are estimates from straight-line distance, not walking routes');

/** The walk as words, for an accessible name: "步行約 4 分鐘" / "about 4 min walk". */
export const walkWords = (min: number, lang: Lang) => tr(lang, `步行約 ${min} 分鐘`, `about ${min} min walk`);

/** The walk as shown: footprints and "4分" / "4 min". Decorative: the row's accessible name says it in words. */
export function walkHtml(min: number, lang: Lang, cls = ''): string {
  return `<span class="walk${cls ? ` ${cls}` : ''}" aria-hidden="true">${FEET}${esc(tr(lang, `${min}分`, `${min} min`))}</span>`;
}

/** A straight-line distance beyond a walk: "3.1 公里" / "3.1 km" (metres only for an odd short one). */
export function farText(m: number, lang: Lang): string {
  if (m < 1000) {
    const r = Math.max(10, Math.round(m / 10) * 10);
    return tr(lang, `${r} 公尺`, `${r} m`);
  }
  const km = m / 1000,
    k = km < 10 ? km.toFixed(1) : String(Math.round(km));
  return tr(lang, `${k} 公里`, `${k} km`);
}

/** How far a stop `m` metres away (straight line) is: the walk when it is one, else the distance; '' when unknown. */
export function howFarHtml(m: number | null, lang: Lang, cls = ''): string {
  if (m === null || !Number.isFinite(m) || m < 0) return '';
  const min = walkMinutes(m);
  return min !== null ? walkHtml(min, lang, cls) : `<span class="walk far${cls ? ` ${cls}` : ''}">${esc(farText(m, lang))}</span>`;
}

/** The same in words, for an accessible name. */
export function howFarWords(m: number | null, lang: Lang): string {
  if (m === null || !Number.isFinite(m) || m < 0) return '';
  const min = walkMinutes(m);
  return min !== null ? walkWords(min, lang) : tr(lang, `直線約 ${farText(m, lang)}`, `about ${farText(m, lang)} straight-line`);
}
