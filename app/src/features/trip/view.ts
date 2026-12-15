// features/trip/view: the active trip's DOM (Ryan's v2 design of 2026-12-11): a destination pill with ✕ over the map, and the sheet's
// "now". `tripSheetHtml` and `tripPillHtml` are pure (state → HTML, tested in Node); `TripSheetView` puts them in place and turns the
// ✕ into the screen's action.
import { tr, type Lang } from '../../core/i18n';
import { TOKENS } from '../../presentation/tokens';
import { esc } from '../../ui/cards';
import { ICON } from '../plan/ride-view';
import type { Badge, RowView, StripDot, TrainView, TripNow, TripView } from './model';

/** The planned route's badge wears its line's colour on the map (the first palette slot, as the plan draws it). */
const badge = (b: Badge, big = false) =>
  `<span class="tp-badge${b.main ? ' is-main' : ''}${big ? ' is-big' : ''}"${b.main ? ` style="--tp-c:${TOKENS.palette[0]}"` : ''}>${esc(b.label)}</span>`;

/** A train's disc (round, the line's official colour) and its direction; `every` adds the timetable's frequency, grey. */
const disc = (t: TrainView, size: 'small' | 'big' = 'small') =>
  `<span class="tp-disc${t.pale ? ' is-pale' : ''}${size === 'big' ? ' is-big' : ''}" style="background:${esc(t.colour || '#183d33')}">${esc(t.line)}</span>`;
const express = (t: TrainView, lang: Lang) => (t.express ? `<small class="tp-express">${esc(tr(lang, '直達', 'Express'))}</small>` : '');
/** The disc, the direction and (unless `every` is false) the frequency or the last train; spoken as one, from a hidden label. */
const trainHtml = (t: TrainView, size: 'small' | 'big', lang: Lang, every = true) =>
  `<div class="tp-train is-${size}" role="group"><span class="sr-only">${esc(t.label)}</span><span class="tp-trainline" aria-hidden="true">${disc(
    t,
    size,
  )}<b class="tp-toward">${esc(t.toward)}${express(t, lang)}</b></span>${
    every
      ? `<span class="tp-every${t.last ? ` is-last is-${t.last}` : ''}" aria-hidden="true">${t.last ? '' : ICON.every}${esc(t.every)}</span>`
      : ''
  }</div>`;
const exitRing = (x: string | undefined) => (x ? `<span class="tp-exit" aria-hidden="true">${esc(x)}</span>` : '');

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

/** The stop strip; `colour`: a train's line (a bus's strip stays the app's green). */
function stripHtml(dots: readonly StripDot[], lang: Lang, colour?: string): string {
  if (!dots.length) return '';
  return `<ol class="tp-strip"${colour ? ` style="--tp-line:${esc(colour)}"` : ''} aria-hidden="true">${dots.map(d => `<li class="is-${d}"></li>`).join('')}</ol><span class="sr-only">${tr(
    lang,
    '路線進度',
    'Progress along the route',
  )}</span>`;
}

function nowHtml(n: TripNow, lang: Lang): string {
  switch (n.kind) {
    case 'walk':
      return `<div class="tp-head">${WALKER}<div><b class="tp-big">${esc(n.distance)}</b><span class="tp-place">${esc(n.place)}${exitRing(
        n.exit,
      )}</span></div></div>${n.train ? trainHtml(n.train, 'small', lang) : rowsHtml(n.rows)}`;
    case 'wait':
      // In the station: the direction is the big thing (what the rider checks on the platform); no number is large.
      return `<p class="tp-stop">${PIN}${esc(n.place)}</p>${n.train ? trainHtml(n.train, 'big', lang) : rowsHtml(n.rows)}`;
    case 'ride':
    case 'getOff': {
      // What follows. A next train shows its direction (underground there is no fix to move the sheet to its platform, so this hint is
      // what the rider changes by); the walker only where the change means walking (between stations, or to a bus).
      const nt = n.next?.kind === 'bus' ? n.next.train : undefined;
      const next =
        n.next?.kind === 'bus' && nt
          ? `<span class="tp-next is-train" role="group"><span class="sr-only">${esc(
              tr(lang, `接著轉乘 捷運 ${nt.line} 線${nt.toward}`, `Then change to MRT ${nt.line} line ${nt.toward}`),
            )}</span><span class="tp-trainline" aria-hidden="true">→ ${n.next.inStation ? '' : WALKER}${disc(nt)}<b class="tp-ntoward">${esc(
              nt.toward,
            )}</b></span></span>`
          : n.next?.kind === 'bus'
            ? `<span class="tp-next" aria-label="${esc(tr(lang, `接著轉乘 ${n.next.label}`, `Then change to ${n.next.label}`))}">→ ${WALKER}<span class="tp-badge is-small">${esc(
                n.next.label,
              )}</span></span>`
            : n.next?.kind === 'walk'
              ? `<span class="tp-next" aria-label="${esc(tr(lang, '接著步行', 'Then walk'))}">→ ${WALKER}</span>`
              : '';
      const top = `<div class="tp-ridehead">${n.train ? trainHtml(n.train, 'small', lang, false) : n.badge ? badge(n.badge) : ''}${next}</div>`;
      // A train: the plan's count and ride time on one baseline, static (no fix underground to move them by).
      const main = n.title
        ? `<b class="tp-title">${esc(n.title)}</b>`
        : n.stops
          ? n.minutes
            ? `<p class="tp-count"><b class="tp-big">${esc(n.stops)}</b><span class="tp-every">${esc(n.minutes)}</span></p>`
            : `<b class="tp-big">${esc(n.stops)}</b>`
          : '';
      return `${top}${main}<p class="tp-getoff"><span class="tp-bell" aria-hidden="true">🔔</span>${esc(n.getOff)}${exitRing(n.exit)}</p>${stripHtml(
        n.strip,
        lang,
        n.train?.strip,
      )}`;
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
