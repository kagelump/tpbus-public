// ui/route-fares: the fare rows of a city route's "Route info" (core/route-fares), for the direction the sheet shows. Pure state → HTML;
// features/route/fares fills the sheet's `[data-route-fares]` placeholder with it.
import type { FareBoundary, RouteFareSummary } from '../core/route-fares';
import type { Direction } from '../core/types';
import { type Lang, tr } from '../core/i18n';
import { esc } from './cards';

/** 一段票 … 十段票 / 1 section … 10 sections: the fare type as the cities' fare notes write it. */
const sectionsText = (n: number, lang: Lang): string =>
  [
    tr(lang, '一段票', '1 section'),
    tr(lang, '兩段票', '2 sections'),
    tr(lang, '三段票', '3 sections'),
    tr(lang, '四段票', '4 sections'),
    tr(lang, '五段票', '5 sections'),
    tr(lang, '六段票', '6 sections'),
    tr(lang, '七段票', '7 sections'),
    tr(lang, '八段票', '8 sections'),
    tr(lang, '九段票', '9 sections'),
    tr(lang, '十段票', '10 sections'),
  ][n - 1] ?? tr(lang, `${n} 段票`, `${n} sections`);

/** 兩段票 · 全票每段 NT$15 / 2 sections · NT$15 adult per section. */
export function fareKindText(s: RouteFareSummary, lang: Lang): string {
  if (s.kind === 'free') return tr(lang, '免費', 'Free');
  const price =
    s.sections === 1
      ? tr(lang, `全票 NT$${s.adult}`, `NT$${s.adult} adult`)
      : tr(lang, `全票每段 NT$${s.adult}`, `NT$${s.adult} adult per section`);
  return `${sectionsText(s.sections, lang)} · ${price}`;
}

const zoneText = (b: FareBoundary): string => (b.from.occurrence === b.to.occurrence ? b.from.name : `${b.from.name} – ${b.to.name}`);

/** The fare rows for one direction; '' when there is no summary. */
export function renderRouteFares(s: RouteFareSummary | null, direction: Direction, lang: Lang): string {
  if (!s) return '';
  const zones = s.kind === 'sections' && s.sections > 1 ? s.boundaries[direction] : null;
  const zoneRow = zones?.length
    ? `<div><dt>${tr(lang, '分段緩衝區', 'Fare zone')}</dt><dd>${zones.map(b => `<span class="rd-fare-zone">${esc(zoneText(b))}</span>`).join('')}</dd></div>`
    : '';
  const note = zones?.length
    ? `<p class="rd-note rd-fare-note">${esc(
        tr(
          lang,
          '在緩衝區之前上車、之後下車，才多收一段；在緩衝區內上車或下車不多收。',
          'You pay one more section only if you board before a fare zone and get off after it. Boarding or getting off inside the zone does not add one.',
        ),
      )}</p>`
    : '';
  return `<dl class="rd-service rd-fares-list"><div><dt>${tr(lang, '票價', 'Fare')}</dt><dd>${esc(fareKindText(s, lang))}</dd></div>${zoneRow}</dl>${note}`;
}
