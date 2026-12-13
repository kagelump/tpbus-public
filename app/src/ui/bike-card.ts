// The bottom card of a tapped YouBike station (features/bikes, a chunk of its own: it is not part of the launch bundle). The
// close icon comes from the page (ui/icons).
import { tr, type Lang } from '../core/i18n';
import { bikeStationAddress, bikeStationName, type BikeStation } from '../core/bike-stations';

// Its own copies of the card's escaping and rows (ui/map-card.ts): importing that module here would split the launch bundle's chunks.
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const row = (k: string, v: string) => `<div class="mc-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;

/** HTML for a tapped YouBike station: its name, address and dock count. The catalog is static, so the card says it shows no live bikes. */
export function renderBikeCardHtml(s: BikeStation, lang: Lang, closeIcon: string): string {
  const address = bikeStationAddress(s, lang);
  let h =
    `<div class="mc-head"><div><div class="mc-title" id="mc-title">${esc(bikeStationName(s, lang))}</div>` +
    `<div class="mc-sub">${esc(tr(lang, 'YouBike 2.0 站點', 'YouBike 2.0 station'))}</div></div>` +
    `<button class="mc-close" type="button" aria-label="${esc(tr(lang, '關閉', 'Close'))}">${closeIcon}</button></div>`;
  if (address) h += row(tr(lang, '地址', 'Address'), address);
  if (s.docks > 0) h += row(tr(lang, '車柱數', 'Total docks'), String(s.docks));
  return (
    h +
    `<div class="mc-note">${esc(tr(lang, '僅列總車柱數，不提供即時可借車輛與空位數。', 'Total docks only. No live count of bikes or free docks.'))}</div>`
  );
}
