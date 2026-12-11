// features/trip/view: the active trip's DOM (Ryan's v2 design of 2026-12-11): a destination pill with ✕ over the map, and the sheet's
// "now". `tripSheetHtml` and `tripPillHtml` are pure (state → HTML, tested in Node); `TripSheetView` puts them in place and turns the
// ✕ into the screen's action.
import { tr, type Lang } from '../../core/i18n';
import { TOKENS } from '../../presentation/tokens';
import { esc } from '../../ui/cards';
import type { Badge, RowView, StripDot, TripNow, TripView } from './model';

/** The planned route's badge wears its line's colour on the map (the first palette slot, as the plan draws it). */
const badge = (b: Badge, big = false) =>
  `<span class="tp-badge${b.main ? ' is-main' : ''}${big ? ' is-big' : ''}"${b.main ? ` style="--tp-c:${TOKENS.palette[0]}"` : ''}>${esc(b.label)}</span>`;

const LIVE_MARK = '<span class="tp-live" aria-hidden="true"></span>';

function rowHtml(r: RowView, first: boolean): string {
  const t = r.time;
  const live = t.kind === 'live' || t.kind === 'arriving';
  const num =
    t.kind === 'live' ? `<b>${t.min}</b><small>${esc(r.timeText.replace(String(t.min), '').trim())}</small>` : `<b>${esc(r.timeText)}</b>`;
  return `<li class="tp-row${first ? ' is-first' : ''}" aria-label="${esc(r.label)}">${badge(r.badge, first)}<span class="tp-time${
    live ? '' : ' is-muted'
  }" aria-hidden="true">${live ? LIVE_MARK : ''}${t.kind === 'none' ? '' : num}</span></li>`;
}

const rowsHtml = (rows: readonly RowView[]) =>
  rows.length ? `<ol class="tp-rows">${rows.map((r, i) => rowHtml(r, i === 0)).join('')}</ol>` : '';

const PIN = '<span class="tp-pin" aria-hidden="true"></span>';
const WALKER = '<span class="tp-walk" aria-hidden="true">🚶</span>';

function stripHtml(dots: readonly StripDot[], lang: Lang): string {
  if (!dots.length) return '';
  return `<ol class="tp-strip" aria-hidden="true">${dots.map(d => `<li class="is-${d}"></li>`).join('')}</ol><span class="sr-only">${tr(
    lang,
    '路線進度',
    'Progress along the route',
  )}</span>`;
}

function nowHtml(n: TripNow, lang: Lang): string {
  switch (n.kind) {
    case 'walk':
      return `<div class="tp-head">${WALKER}<div><b class="tp-big">${esc(n.distance)}</b><span class="tp-place">${esc(n.place)}</span></div></div>${rowsHtml(n.rows)}`;
    case 'wait':
      return `<p class="tp-stop">${PIN}${esc(n.place)}</p>${rowsHtml(n.rows)}`;
    case 'ride':
    case 'getOff': {
      const next =
        n.next?.kind === 'bus'
          ? `<span class="tp-next" aria-label="${esc(tr(lang, `接著轉乘 ${n.next.label}`, `Then change to ${n.next.label}`))}">→ ${WALKER}<span class="tp-badge is-small">${esc(n.next.label)}</span></span>`
          : n.next?.kind === 'walk'
            ? `<span class="tp-next" aria-label="${esc(tr(lang, '接著步行', 'Then walk'))}">→ ${WALKER}</span>`
            : '';
      const top = `<div class="tp-ridehead">${n.badge ? badge(n.badge) : ''}${next}</div>`;
      const main = n.title ? `<b class="tp-title">${esc(n.title)}</b>` : n.stops ? `<b class="tp-big">${esc(n.stops)}</b>` : '';
      return `${top}${main}<p class="tp-getoff"><span class="tp-bell" aria-hidden="true">🔔</span>${esc(n.getOff)}</p>${stripHtml(n.strip, lang)}`;
    }
    case 'finalWalk':
      return `<div class="tp-head">${WALKER}<div><b class="tp-big">${esc(n.distance)}</b><span class="tp-place">${esc(n.place)}</span></div></div>`;
    case 'arrived':
      return `<div class="tp-head"><span class="tp-flag" aria-hidden="true">⚑</span><div><b class="tp-big">${esc(n.title)}</b><span class="tp-place">${esc(n.place)} · ${esc(n.time)}</span></div></div>`;
  }
}

/** The sheet's "now". */
export function tripSheetHtml(v: TripView, lang: Lang): string {
  return `<div class="tp-panel is-${v.now.kind}" role="status" aria-live="polite">${nowHtml(v.now, lang)}</div>`;
}

/** The destination pill: where to and about when, and ✕ to end. */
export function tripPillHtml(v: TripView, lang: Lang): string {
  return `<span class="tp-dest"><span class="tp-flag" aria-hidden="true">⚑</span><b>${esc(v.place)}</b><span class="tp-eta">${esc(
    v.arrive,
  )}</span></span><button type="button" class="tp-end" aria-label="${esc(tr(lang, '結束行程', 'End trip'))}">✕</button>`;
}

export class TripSheetView {
  private sheetHtml = '';
  private pillHtml = '';
  constructor(
    private readonly sheet: HTMLElement,
    private readonly pill: HTMLElement,
    a: { end(): void },
  ) {
    pill.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('.tp-end')) a.end();
    });
  }
  render(v: TripView | null, lang: Lang): void {
    if (!v) {
      this.sheet.innerHTML = this.sheetHtml = '';
      this.pill.innerHTML = this.pillHtml = '';
      return;
    }
    // Only what changed: most fixes change nothing shown, and rebuilding would drop a screen reader's focus on ✕.
    const sheet = tripSheetHtml(v, lang),
      pill = tripPillHtml(v, lang);
    if (sheet !== this.sheetHtml) this.sheet.innerHTML = this.sheetHtml = sheet;
    if (pill !== this.pillHtml) this.pill.innerHTML = this.pillHtml = pill;
  }
  set hidden(h: boolean) {
    this.sheet.hidden = h;
    this.pill.hidden = h;
    // The pill takes the search bar's place while the trip shows.
    document.body.classList.toggle('is-trip', !h);
  }
}
