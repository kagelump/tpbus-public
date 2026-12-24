// The 「末班」 / "Last bus" tag beside a bus's time (core/last-bus says when it is sure), one mark on every screen: home cards, a stop's cards,
// the route page's next bus, a plan's ride row and a trip's waiting row.
import { type Lang, tr } from '../core/i18n';
import './last-tag.css';

/** The tag, hidden from screen readers: the accessible name says it (`lastSpoken`). Empty unless `last`. */
export const lastTag = (last: boolean | undefined, lang: Lang): string =>
  last ? `<span class="last-bus" aria-hidden="true">${tr(lang, '末班', 'Last bus')}</span>` : '';
/** What an accessible name adds after the time. */
export const lastSpoken = (last: boolean | undefined, lang: Lang): string => (last ? tr(lang, '，末班車', ', last bus') : '');
