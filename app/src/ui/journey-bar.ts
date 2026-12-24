import { ICON_CLOSE } from './icons';
// Journey mode: the pure markup of the journey bar and the bell, shared by the route list and the bar (features/journey/reminder-ui).
import { tr, type Lang } from '../core/i18n';
import type { JourneyLine, JourneyView } from '../core/journey';
import { esc } from './cards';
import { buttonNameHtml } from './button-name';

const BELL_PATH = 'M5 17h14l-1.6-2.3V10a5.4 5.4 0 0 0-10.8 0v4.7z';
/** The bell: an outline when off, filled when on. Decorative; the button carries the name and aria-pressed. */
export function bellIcon(on: boolean): string {
  return `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="${BELL_PATH}" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="19.6" r="1.7" fill="currentColor"/></svg>`;
}

/** The widest the bus's badge gets on the line, of its 300, and the smallest its 12 px letters get; a name past both is cut. */
const BUS_MAX_W = 170;
const BUS_MIN_PX = 9;
/** About how wide a route name is drawn in the badge's 12 px bold: a Chinese character is as wide as it is high. */
const nameW = (name: string) => [...name].reduce((w, c) => w + (c > '\u2e7f' ? 12.5 : /[\dA-Z]/.test(c) ? 7.5 : 6.5), 0);

/** The journey bar's stop line: the last stop passed, the bus carrying its route number, the stops ahead and the get-off ring. */
export function journeyLineSvg(line: JourneyLine, route: string): string {
  if (line.ahead <= 0) return '';
  const W = 300,
    y = 16,
    x0 = 12,
    x1 = W - 14;
  const count = (line.passed ? 1 : 0) + line.ahead;
  const step = count > 1 ? (x1 - x0) / (count - 1) : 0;
  const xs = Array.from({ length: count }, (_, i) => (count > 1 ? x0 + i * step : x1));
  const start = line.passed ? xs[0]! : x0;
  const next = line.passed ? xs[1]! : xs[0]!;
  const busX = line.bus === undefined ? undefined : start + (next - start) * line.bus;
  let name = route;
  while (nameW(name) * (BUS_MIN_PX / 12) > BUS_MAX_W - 12) name = `${name.replace(/…$/, '').slice(0, -1).trimEnd()}…`;
  const busW = Math.min(BUS_MAX_W, Math.max(30, 12 + nameW(name)));
  const px = Math.min(12, (12 * (busW - 12)) / nameW(name));
  const gapAt = line.hidden > 0 ? xs.length - 2 : -1; // the segment before the get-off stop stands for the stops left out
  const parts: string[] = [];
  const seg = (a: number, b: number, done: boolean, dashed = false) =>
    b > a
      ? `<line x1="${a}" y1="${y}" x2="${b}" y2="${y}" class="${done ? 'jl-done' : 'jl-todo'}"${dashed ? ' stroke-dasharray="2 5"' : ''}/>`
      : '';
  // Track: done up to the bus (or nothing when no bus is drawn), the rest to go; the left-out stretch is dotted.
  const doneTo = busX ?? (line.alert ? xs.at(-1)! : start);
  for (let i = 0; i < xs.length - 1; i++) {
    const a = xs[i]!,
      b = xs[i + 1]!;
    const dashed = i === gapAt;
    if (doneTo >= b) parts.push(seg(a, b, true, dashed));
    else if (doneTo <= a) parts.push(seg(a, b, false, dashed));
    else parts.push(seg(a, doneTo, true, dashed), seg(doneTo, b, false, dashed));
  }
  if (!line.passed && count === 1) parts.push(seg(x0, x1, false));
  xs.forEach((x, i) => {
    const last = i === xs.length - 1;
    const done = busX !== undefined ? x <= busX : !!line.alert && !last;
    if (last)
      parts.push(
        `${line.alert ? `<circle cx="${x}" cy="${y}" r="12" class="jl-pulse"/>` : ''}<circle cx="${x}" cy="${y}" r="7.5" class="jl-dest"/>`,
      );
    else if (busX === undefined || Math.abs(x - busX) > busW / 2 + 2)
      parts.push(`<circle cx="${x}" cy="${y}" r="4" class="${done ? 'jl-dot done' : 'jl-dot'}"/>`);
  });
  if (busX !== undefined) {
    const bx = Math.min(Math.max(busX, x0 + busW / 2 - 6), x1 - busW / 2);
    parts.push(
      `<g class="jl-bus"><rect x="${bx - busW / 2}" y="${y - 10}" width="${busW}" height="20" rx="6"/><text x="${bx}" y="${y + 4.5}" text-anchor="middle"${px < 12 ? ` style="--bus-px:${px.toFixed(1)}px"` : ''}>${esc(name)}</text></g>`,
    );
  }
  return `<svg class="jl" viewBox="0 0 ${W} 32" preserveAspectRatio="none" aria-hidden="true">${parts.join('')}</svg>`;
}

/**
 * Markup of the journey bar for a view (pure, for tests). A bell before the get-off stop says what the bar is, filled until
 * the ride is over.
 * Progress: the stops left large beside the stop, the stop line, and a small row with the bus's plate (once known) and the rough
 * minutes, kept (empty) when neither is known so the bar does not change height. Otherwise the state in words under the stop name, after the route number, with the line only for the alert (the ring
 * doubled, the bus carrying the route), so a waiting bar never squeezes the stop name beside a line with nothing on it. The next stop
 * is not repeated here: the route list marks it. `how`: when and how the alert comes, just after it goes on. End while tracking; dismiss for a final state.
 */
export function journeyBarMarkup(view: JourneyView, lang: Lang, how?: string): string {
  const control = view.active
    ? `<button type="button" class="jb-end" data-journey="end" data-focus-key="jb:end">${tr(lang, '結束', 'End')}</button>`
    : `<button type="button" class="jb-close" data-journey="dismiss" data-focus-key="jb:dismiss" aria-label="${tr(lang, '關閉', 'Dismiss')}">${ICON_CLOSE}</button>`;
  const bell = `<span class="jb-bell">${bellIcon(view.active || view.phase === 'alerted')}</span>`;
  const head = view.big ? `<span class="jb-head big">${esc(view.headline)}</span>` : '';
  const line = view.big || view.line.alert ? journeyLineSvg(view.line, view.route) : '';
  const route = view.big || view.line.alert ? '' : `<span class="jb-route">${esc(view.route)}</span>`;
  // Just after the bell goes on `how` says when the alert comes, and at more length.
  const when = how ? undefined : view.when;
  // A GPS alert's row keeps room for its two lines while the position is lost, so the bar does not change height with it.
  const gps = view.active && !how && view.line.ahead === 0;
  const name = how ? `${view.label} ${how}` : when ? `${view.label.replace(/\.$/, '')}, ${when}.` : view.label;
  const state = view.big
    ? ''
    : `<span class="jb-row${gps ? ' jb-gps' : ''}" aria-hidden="true">${route}<span class="jb-head jb-state${view.phase === 'alerted' ? ' jb-alert' : ''}">${esc(view.headline)}${when ? ` · <span class="jb-when">${esc(when)}</span>` : ''}</span></span>`;
  // The small row stays while the ride is in progress, empty when there is neither plate nor minutes, so the bar keeps its height when
  // the rough minutes come and go between fixes. While `how` shows, an empty one would only push it down.
  const meta =
    view.big && (!how || view.vehicle || view.eta || view.note)
      ? `<span class="jb-row jb-meta" aria-hidden="true">${view.vehicle ? `<span class="jb-plate">${esc(view.vehicle)}</span>` : ''}${
          view.eta || view.note ? `<span class="jb-eta">${esc([view.eta, view.note].filter(Boolean).join(' · '))}</span>` : ''
        }</span>`
      : '';
  return `<button type="button" class="jb-main" data-journey="open" data-focus-key="jb:open">${buttonNameHtml(name)}<span class="jb-top" aria-hidden="true">${bell}<span class="jb-dest">${esc(view.destination)}</span>${head}</span>${line}${state}${meta}${how ? `<span class="jb-how" aria-hidden="true">${esc(how)}</span>` : ''}</button>${control}`;
}
