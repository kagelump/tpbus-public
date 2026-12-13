// The bottom card of a tapped YouBike station (features/bikes, a chunk of its own: it is not part of the launch bundle). The
// close icon comes from the page (ui/icons). Its styles are inline, so they add nothing to the launch stylesheet.
import { tr, type Lang } from '../core/i18n';
import { bikeStationName, type BikeStation } from '../core/bike-stations';
import { BIKE_BLUE } from './bike-glyph';

// Its own copy of the card's escaping (ui/map-card.ts): importing that module here would split the launch bundle's chunks.
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The system's name, the same in both languages (a brand name, not copy to translate). */
const YOUBIKE = 'YouBike 2.0';

/** The map badge's bicycle (backends/gl-js/bike-layer.ts `drawBikeBadge`), as an 18 px white SVG on a 28 px blue disc. */
const BADGE =
  `<span aria-hidden="true" style="flex:none;width:28px;height:28px;border-radius:50%;background:${BIKE_BLUE};display:grid;place-items:center">` +
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="5.5" cy="16" r="4"/><circle cx="18.5" cy="16" r="4"/><path d="M5.5 16H11L16 8.5H9L5.5 16M11 16 8 6.5M6.5 6.5H10M18.5 16 15.5 6H18"/>' +
  '</svg></span>';

/**
 * HTML for a tapped YouBike station: a bike badge, its name and "YouBike 2.0", and its dock total as a big number. The catalog is static:
 * the label says "total docks" (a capacity, never "bikes" or "free"), and the number is ink, not a live-status colour; a screen reader
 * hears the caveat in full.
 */
export function renderBikeCardHtml(s: BikeStation, lang: Lang, closeIcon: string): string {
  let h =
    `<div class="mc-head" style="align-items:center;gap:10px">${BADGE}<div style="flex:1;min-width:0">` +
    `<div class="mc-title" id="mc-title">${esc(bikeStationName(s, lang))}</div><div class="mc-sub">${YOUBIKE}</div></div>` +
    `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${closeIcon}</button></div>`;
  if (s.docks > 0) {
    const n = String(s.docks);
    h +=
      `<div class="mc-docks" role="text" aria-label="${esc(tr(lang, `共 ${n} 個車柱（不含即時車輛數）`, `${n} docks in total (no live bike count)`))}" ` +
      'style="display:flex;align-items:baseline;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid #0000000f">' +
      `<b style="font-size:32px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:-0.5px;color:var(--ink)">${n}</b>` +
      `<small style="font-size:13px;font-weight:600;color:var(--sub)">${esc(tr(lang, '總車柱', 'total docks'))}</small></div>`;
  }
  return h;
}
