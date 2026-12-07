// Pure renderer: the Start dialog's service choice for ride reminders (issue #234).
import { tr, type Lang } from '../core/i18n';
import { esc } from './cards';

const list = (lang: Lang, zh: string, en: string, names: readonly string[]) =>
  names.length ? ` ${esc(tr(lang, `${zh}：${names.join('、')}`, `${en}: ${names.join(', ')}`))}` : '';

/**
 * The service choice for a destination that only some services reach, or that services reach along different stops (issue #234). There is
 * no default, even for a single option: the rider confirms which bus they are on.
 */
export function serviceSelectionMarkup(
  names: readonly { value: string; name: string }[],
  skipped: readonly string[],
  untracked: readonly string[],
  chosen: string | undefined,
  lang: Lang,
): string {
  const options = names
    .map(({ value, name }) => `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(name)}</option>`)
    .join('');
  return `<label>${tr(lang, '請選擇您搭乘的班次', 'Choose your service')}<select name="service"><option value="" disabled${chosen ? '' : ' selected'}>${tr(lang, '請選擇', 'Select…')}</option>${options}</select></label><p class="rr-note">${tr(lang, '只有搭乘這些班次時才能提醒；搭乘其他班次時不會提醒，或提醒可能不正確。', 'Reminders work only on these services. On another service the alert may not come or may be wrong.')}${list(lang, '不停靠', 'Skips this stop', skipped)}${list(lang, '無法提醒', 'No reminder on', untracked)}</p>`;
}
