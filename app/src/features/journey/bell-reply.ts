// The bell's reply under the tapped stop: the reason in the rider's words (core/bell-reply) and the one button that takes the next step
// (Use a GPS alert, Open Settings, Retry, or Notify me here after a service choice). Loaded by features/journey/reminder-ui once a bell
// shows, so it and its words stay out of the launch bundle. Pure markup: reminder-ui places it and handles the buttons.
import './bell-reply.css';
import { bellReply, bellReplyRetries, bellReplyText, SETTINGS_HEAD, SETTINGS_REPLIES } from '../../core/bell-reply';
import { formatTaipeiDate, tr, type Lang } from '../../core/i18n';
import type { JourneyProblem } from '../../core/journey-controller';
import type { RideServiceResult } from '../../core/ride-reminder';
import { esc } from '../../ui/cards';
import { serviceSelectionMarkup } from '../../ui/ride-service-select';

/** The id of a stop's reason line: the bell's `aria-describedby` after a refused tap, or before one when it can never work. */
export const replyId = (occurrence: number) => `rr-why-${occurrence}`;

// Not a live region itself: features/journey/reminder-ui announces a new reply once it is painted.
// A Settings refusal's headline is bold and its steps are not (same text, so what is said is unchanged).
const reasonLine = (occurrence: number, text: string) => {
  const head = [SETTINGS_HEAD.zh, SETTINGS_HEAD.en].find(h => text.startsWith(h));
  const body = head ? `<b>${esc(head)}</b>${esc(text.slice(head.length))}` : esc(text);
  return `<p id="${replyId(occurrence)}" class="rr-why${head ? ' rr-steps' : ''}">${body}</p>`;
};

/** The line under a bell that can never work for its stop (no usable location), shown in place of the bell's caption. */
export const neverMarkup = (occurrence: number, lang: Lang) =>
  `<span class="rr-problem">${reasonLine(occurrence, bellReplyText('no-location', lang))}</span>`;

/** How old the stop-order evidence is when it did not come live. */
function serviceNote(service: RideServiceResult | undefined, lang: Lang): string {
  if (!service || 'reason' in service || service.evidence.tier === 'live') return '';
  const date = formatTaipeiDate(service.evidence.fetchedAt, lang);
  return date
    ? `<p class="rr-note">${esc(tr(lang, `班次站序依 ${date} 的官方資料`, `Stop order from official data as of ${date}`))}</p>`
    : '';
}

const button = (action: string, zh: string, en: string, lang: Lang, disabled = false) =>
  `<button type="button" data-ride-action="${action}" data-focus-key="rr:${action}"${disabled ? ' disabled' : ''}>${tr(lang, zh, en)}</button>`;

/**
 * What the rider must see or decide for this stop, with its one button. `never`: the stop has no usable location, whatever the plan said.
 * `platform` picks the Settings switches a refused permission names (core/bell-reply). Empty for no problem.
 */
export function replyMarkup(problem: JourneyProblem, lang: Lang, never = false, platform?: string): string {
  if (problem.checking)
    return `<span class="rr-problem" role="status">${tr(lang, '正在確認路線和停靠站…', 'Checking route and stop data…')}</span>`;
  const { occurrence } = problem;
  const parts: string[] = [];
  const verdict = problem.plan?.verdict;
  const note = serviceNote(verdict, lang);
  if (problem.selection) {
    parts.push(
      serviceSelectionMarkup(
        problem.selection.choices.map(choice => ({ value: choice.option.pathId, name: choice.name })),
        problem.selection.skipped,
        problem.selection.untracked,
        problem.selection.chosen,
        lang,
      ),
    );
    if (note) parts.push(note);
    parts.push(button('confirm', '在此站通知我', 'Notify me here', lang, !problem.draft));
    return `<span class="rr-problem">${parts.join('')}</span>`;
  }
  const reply = never ? 'no-location' : bellReply(problem);
  const gps = !never && problem.draft?.mode === 'proximity';
  if (gps || !problem.draft) parts.push(reasonLine(occurrence, bellReplyText(reply, lang, gps, platform)));
  if (gps)
    parts.push(
      `<p class="rr-note">${tr(lang, 'GPS 提醒在您接近這站時通知您，請先確認您搭乘的車會停靠此站。', 'A GPS alert tells you when you are near this stop. First check that your bus stops here.')}</p>`,
    );
  if (note) parts.push(note);
  if (gps) parts.push(button('confirm', '使用 GPS 提醒', 'Use a GPS alert', lang));
  else if (problem.draft) parts.push(button('confirm', '在此站通知我', 'Notify me here', lang));
  if (!never && SETTINGS_REPLIES.includes(reply!)) parts.push(button('settings', '開啟設定', 'Open Settings', lang));
  if (!never && bellReplyRetries(reply)) parts.push(button('retry', '重試', 'Retry', lang));
  return `<span class="rr-problem">${parts.join('')}</span>`;
}

/**
 * Flash the reason line in `inline`, a reply a tap just brought into view (`rr-said` in bell-reply.css): a second refused tap shows
 * the same words, and without this nothing on screen would answer it. Restarted by dropping the class and reading layout first.
 */
export function flash(inline: HTMLElement) {
  const why = inline.querySelector<HTMLElement>('.rr-why');
  if (!why) return;
  why.classList.remove('rr-said');
  void why.offsetWidth;
  why.classList.add('rr-said');
}
