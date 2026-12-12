// Pure renderers for service alerts (core/service-alerts.ts): the stop sheet's notice strip and the route sheet's notice block. Each is
// a disclosure: closed, one line with the newest notice; open, every notice with the routes or stops it touches and until when. The
// source text is Chinese only (data/alert-feed.ts), so it carries `lang="zh-Hant"`; English shows the source English when there is any.
import type { LocationAlerts, RouteAlerts, ServiceAlert } from '../core/service-alerts';
import type { Id } from '../core/types';
import { type Lang, nameFor, tr } from '../core/i18n';
import { esc } from './cards';

/** Taiwan keeps UTC+8 all year; the feed's times are Taipei clock times. */
const TPE_OFFSET_MS = 8 * 3600_000;
/** An end further off than this reads as long-term, not as a date. */
const LONG_TERM_MS = 180 * 86400_000;

const clock = (t: number) => {
  const d = new Date(t + TPE_OFFSET_MS);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
/** Until when the notice holds, or null when the source gives no end. */
export const untilText = (a: Pick<ServiceAlert, 'end'>, now: number, lang: Lang): string | null => {
  if (a.end === null) return null;
  if (a.end - now > LONG_TERM_MS) return tr(lang, '長期', 'Long-term');
  const c = clock(a.end);
  return tr(lang, `至 ${c}`, `Until ${c}`);
};
/** The notice's own text: source English when given, else the Chinese, marked as such. */
const titleHtml = (a: ServiceAlert, lang: Lang, tag = 'span') =>
  lang === 'en' && a.titleEn ? `<${tag}>${esc(a.titleEn)}</${tag}>` : `<${tag} lang="zh-Hant">${esc(a.title)}</${tag}>`;
const descriptionHtml = (a: ServiceAlert, lang: Lang) =>
  lang === 'en' && a.descriptionEn
    ? `<span class="svc-desc">${esc(a.descriptionEn)}</span>`
    : a.description
      ? `<span class="svc-desc" lang="zh-Hant">${esc(a.description)}</span>`
      : '';
const label = (lang: Lang) => tr(lang, '公車異動', 'Service notice');
/** In English, say once that the notices are the city's Chinese text (unless every one has source English). */
const sourceNote = (alerts: readonly ServiceAlert[], lang: Lang) =>
  lang === 'en' && alerts.some(a => !a.titleEn)
    ? `<p class="svc-source">${esc(tr(lang, '公告為市府原文', 'Notices are the city’s own text, in Chinese'))}</p>`
    : '';
const summary = (first: ServiceAlert, count: number, lang: Lang, focusKey: string) =>
  `<summary data-focus-key="${esc(focusKey)}"><span class="svc-icon" aria-hidden="true">!</span><span class="svc-label">${esc(
    count > 1 ? tr(lang, `${label(lang)}（${count}）`, `${label(lang)}s (${count})`) : label(lang),
  )}</span>${titleHtml(first, lang)}</summary>`;

/** The stop sheet's strip for the selected side; '' when no notice applies there now. */
export function renderStopAlertsHtml(at: LocationAlerts, routeName: (id: Id) => string, now: number, lang: Lang): string {
  if (!at.alerts.length) return '';
  const sep = tr(lang, '、', ', ');
  const items = at.alerts
    .map(({ alert, routeIds }) => {
      const until = untilText(alert, now, lang);
      const routes = routeIds.map(routeName).filter(Boolean);
      const meta = [routes.length ? tr(lang, `影響路線：${routes.join(sep)}`, `Routes: ${routes.join(sep)}`) : null, until]
        .filter(Boolean)
        .map(t => esc(t!))
        .join(' · ');
      return `<li>${titleHtml(alert, lang, 'b')}${descriptionHtml(alert, lang)}${meta ? `<span class="svc-meta">${meta}</span>` : ''}</li>`;
    })
    .join('');
  return `<details class="svc-alerts">${summary(at.alerts[0]!.alert, at.alerts.length, lang, 'stop:alerts')}<ul>${items}</ul>${sourceNote(
    at.alerts.map(x => x.alert),
    lang,
  )}</details>`;
}

/** The route sheet's block for the shown direction; '' when no notice applies to it now. */
export function renderRouteAlertsHtml(on: RouteAlerts, stopIds: readonly Id[], now: number, lang: Lang): string {
  if (!on.alerts.length) return '';
  const items = on.alerts
    .map(({ alert, wholeRoute }) => {
      const here = wholeRoute ? 0 : stopIds.filter(s => alert.stopIds.includes(s)).length;
      const reach = wholeRoute
        ? tr(lang, '全線', 'Whole route')
        : tr(lang, `影響 ${here} 站`, `${here} stop${here === 1 ? '' : 's'} affected`);
      const meta = [reach, untilText(alert, now, lang)]
        .filter(Boolean)
        .map(t => esc(t!))
        .join(' · ');
      return `<li>${titleHtml(alert, lang, 'b')}${descriptionHtml(alert, lang)}<span class="svc-meta">${meta}</span></li>`;
    })
    .join('');
  return `<details class="svc-alerts rd-alerts">${summary(on.alerts[0]!.alert, on.alerts.length, lang, 'rd:alerts')}<ul>${items}</ul>${sourceNote(
    on.alerts.map(x => x.alert),
    lang,
  )}</details>`;
}

/** A route name for the strip: source English in English when given. */
export const alertRouteName =
  (routes: Readonly<Record<Id, { name: string; nameEn?: string }>>, lang: Lang) =>
  (id: Id): string => {
    const r = routes[id];
    return r ? nameFor(lang, r.name, r.nameEn) : '';
  };
