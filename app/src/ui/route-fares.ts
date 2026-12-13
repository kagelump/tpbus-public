// ui/route-fares: the fare rows of a city route's "Route info" (core/route-fares), for the direction the sheet shows. Pure state → HTML;
// features/route/fares fills the sheet's `[data-route-fares]` placeholder with it.
import type { FareBoundary, RouteFareSummary } from '../core/route-fares';
import type { Direction } from '../core/types';
import { type Lang, tr } from '../core/i18n';
import { esc } from './cards';

/** 一段票 … 十段票 / 1-section fare … 10-section fare: the fare type as the cities' fare notes write it. */
const sectionsText = (n: number, lang: Lang): string =>
  [
    tr(lang, '一段票', '1-section fare'),
    tr(lang, '兩段票', '2-section fare'),
    tr(lang, '三段票', '3-section fare'),
    tr(lang, '四段票', '4-section fare'),
    tr(lang, '五段票', '5-section fare'),
    tr(lang, '六段票', '6-section fare'),
    tr(lang, '七段票', '7-section fare'),
    tr(lang, '八段票', '8-section fare'),
    tr(lang, '九段票', '9-section fare'),
    tr(lang, '十段票', '10-section fare'),
  ][n - 1] ?? tr(lang, `${n} 段票`, `${n}-section fare`);

/** 兩段票 · 全票每段 NT$15 / 2-section fare · NT$15 per section (adult). */
export function fareKindText(s: RouteFareSummary, lang: Lang): string {
  if (s.kind === 'free') return tr(lang, '免費', 'Free');
  const price =
    s.sections === 1
      ? tr(lang, `全票 NT$${s.adult}`, `NT$${s.adult} (adult)`)
      : tr(lang, `全票每段 NT$${s.adult}`, `NT$${s.adult} per section (adult)`);
  return `${sectionsText(s.sections, lang)} · ${price}`;
}

/** A zone's first and last stop; each name kept whole, so a long pair wraps only at the dash and never reads as two zones. */
const zoneHtml = (b: FareBoundary): string => {
  const name = (s: string) => `<span class="rd-fare-stop">${esc(s)}</span>`;
  return b.from.occurrence === b.to.occurrence ? name(b.from.name) : `${name(b.from.name)} – ${name(b.to.name)}`;
};

/** The fare rows for one direction; '' when there is no summary. */
export function renderRouteFares(s: RouteFareSummary | null, direction: Direction, lang: Lang): string {
  if (!s) return '';
  const zones = s.kind === 'sections' && s.sections > 1 ? s.boundaries[direction] : null;
  const many = (zones?.length ?? 0) > 1;
  const zoneRow = zones?.length
    ? `<div><dt>${many ? tr(lang, '分段緩衝區', 'Buffer zones') : tr(lang, '分段緩衝區', 'Buffer zone')}</dt><dd>${zones
        .map(b => `<span class="rd-fare-zone">${zoneHtml(b)}</span>`)
        .join(`<span class="sr-only">${tr(lang, '、', ', ')}</span>`)}</dd></div>`
    : '';
  const rule = many
    ? tr(
        lang,
        '每跨越一個緩衝區（在它之前上車、之後下車）就多收一段；在緩衝區內上車或下車不多收。',
        'Each buffer zone you ride across (boarding before it and getting off after it) adds one section. Boarding or getting off inside a zone costs no extra.',
      )
    : tr(
        lang,
        '在緩衝區之前上車、之後下車，才多收一段；在緩衝區內上車或下車不多收。',
        'You pay for one more section only if you board before the buffer zone and get off after it. Boarding or getting off inside the zone costs no extra.',
      );
  const note = zones?.length ? `<p class="rd-note rd-fare-note">${esc(rule)}</p>` : '';
  return `<dl class="rd-service rd-fares-list"><div><dt>${tr(lang, '票價', 'Fare')}</dt><dd>${esc(fareKindText(s, lang))}</dd></div>${zoneRow}</dl>${note}`;
}
