// features/search/place-list: the 地點 section's rows as HTML, pure. Apart from places.ts because there are no rows before the place data is
// in: it loads with that data (app/place-data.ts), not in the launch bundle.
import { tr, type Lang } from '../../core/i18n';
import { esc } from '../../ui/cards';
import { ICON_DIRECTIONS } from '../../ui/icons';
import { MAX_PLACE_ROWS, numbersLoading, placeFailedHtml, type PlaceRow } from './places';

const km = (m: number, lang: Lang) =>
  m < 1000
    ? tr(lang, `${Math.round(m / 10) * 10} 公尺`, `${Math.round(m / 10) * 10} m`)
    : tr(lang, `${(m / 1000).toFixed(1)} 公里`, `${(m / 1000).toFixed(1)} km`);

/** The spoken name of a place row. */
export function placeRowLabel(r: PlaceRow, lang: Lang): string {
  const kind = r.kind === 'poi' ? tr(lang, '地點', 'Place') : tr(lang, '地址', 'Address');
  const parts = [kind, r.name, r.sub, r.distM === null ? '' : km(r.distM, lang)].filter(Boolean).join(tr(lang, '，', ', '));
  if (r.pending)
    return (
      parts +
      (r.numbers === 'failed'
        ? tr(lang, '，無法載入門牌', ', can’t load house numbers')
        : tr(lang, '，正在載入門牌', ', loading house numbers'))
    );
  return (
    parts +
    (r.inArea
      ? tr(lang, '，按兩下查看到這裡的路線', '. Double-tap for routes here')
      : tr(lang, '，不在規劃範圍', '. Outside the planning area'))
  );
}

/** The rows, drawn: `lead`, the first row when it stands above the bus results; the others; and the data sources' line for the end. */
export interface PlaceListHtml {
  lead: string;
  rest: string;
  credit: string;
}

/**
 * Up to MAX_PLACE_ROWS rows (`data-p` is the row's index; `lead`: the first is what the query names), a line when house numbers the search needs are loading (unless a row
 * says so) or failed to, with a way to try again, and the data sources' lines for the rows shown.
 */
export function placeRowsHtml(rows: readonly PlaceRow[], lang: Lang, lead = false): PlaceListHtml {
  const items = rows.slice(0, MAX_PLACE_ROWS).map((r, i) => {
    const chip = r.kind === 'poi' ? tr(lang, '地點', 'Place') : tr(lang, '地址', 'Address');
    const trail = r.pending
      ? ''
      : r.inArea
        ? `<span class="place-trail" aria-hidden="true">${ICON_DIRECTIONS}</span>`
        : `<span class="place-trail is-out" aria-hidden="true">${tr(lang, '僅顯示位置', 'Location only')}</span>`;
    const sub = [
      r.sub,
      r.distM === null ? '' : km(r.distM, lang),
      r.pending && r.numbers !== 'failed' ? numbersLoading(lang) : '',
      r.inArea ? '' : tr(lang, '不在規劃範圍', 'Outside planning area'),
    ]
      .filter(Boolean)
      .join(' · ');
    return `<li class="p"><button type="button" class="search-hit place-hit" data-p="${i}" aria-label="${esc(placeRowLabel(r, lang))}"${
      r.pending ? ' aria-disabled="true"' : ''
    }><em aria-hidden="true">${esc(chip)}</em><span class="search-hit-text" aria-hidden="true">${esc(r.name)}<small>${esc(sub)}</small></span>${trail}</button></li>`;
  });
  const credits = placeCredits(rows);
  const credit = credits.length ? `<li class="scope-label place-credit">${esc(credits.join(' · '))}</li>` : '';
  const note = rows.some(r => r.numbers === 'failed')
    ? placeFailedHtml(lang, 'ready')
    : rows.some(r => r.numbers === 'loading') && !rows.slice(0, MAX_PLACE_ROWS).some(r => r.pending)
      ? numbersLoading(lang)
      : '';
  const top = lead ? items.splice(0, 1).join('') : '';
  return { lead: top, rest: items.join('') + (note && `<li class="none">${note}</li>`), credit };
}

/** The credit lines for the rows shown, each once. */
export function placeCredits(rows: readonly PlaceRow[]): string[] {
  return [...new Set(rows.slice(0, MAX_PLACE_ROWS).map(r => r.credit))].filter(Boolean);
}
