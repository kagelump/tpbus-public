// Pure renderer: Presentation → HTML for the card strip (and the non-ETA summary).
// Same markup vocabulary as before (.buses/.bus/.empty), so the existing CSS keeps working:
// - all timed arrivals are ordinary cards, including waits ≥30 minutes (no "30分以上" summary);
// - when there are no timed cards, the non-ETA routes become cards of their own carrying their
//   source status, so peek mode (which hides the summary) still shows useful content;
// - when a location has no rows at all, a neutral "no data" line — never an unsupported
//   "no buses within 30 minutes" claim.
import type { PresentRow, Presentation } from '../core/present';
import type { Arrival } from '../core/types';
import { type Lang, tr, nameFor, routeNameText, DEFAULT_LANG } from '../core/i18n';
import { type ShortName, shortRouteName, fitsThreeColumns, plainLabel } from '../core/short-name';
import { overdueSpoken, tierSuffix, type EtaLabel } from '../core/status';
import { isScheduledId } from '../core/intercity';
import { tierMark } from './icons';
import { lastSpoken, lastTag } from './last-tag';
import { buttonNameHtml } from './button-name';

export const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/**
 * Short route text for places that show a bare name (tabs, summaries); postfix qualifiers are kept so look-alikes stay distinct. Pass
 * the route id: a region route keeps its "(…)" (core/short-name keepQualifier).
 */
export const disp = (n: string, routeId?: string) => plainLabel(n, routeId !== undefined && isScheduledId(routeId));
const nameSize = (len: number): ShortName['size'] => (len <= 4 ? 4 : len === 5 ? 5 : len === 6 ? 6 : 7);
export const short = (s: string | null | undefined) => (s ?? '').replace(/\(.*?\)/g, '').trim();
export const mins = (s: number) => Math.floor(s / 60);
export const routeNameFor = (a: Pick<Arrival, 'routeName' | 'routeNameEn'>, lang: Lang) => routeNameText(lang, a.routeName, a.routeNameEn);
export const destinationFor = (a: Pick<Arrival, 'destination' | 'destinationEn'>, lang: Lang) =>
  nameFor(lang, a.destination, a.destinationEn);

/** The route name block of a card: plain text sized by length, a split "304 承德", or two wrapped lines. English uses the source name as is. */
export function nameHtml(a: Pick<Arrival, 'routeId' | 'routeName' | 'routeNameEn'>, lang: Lang): { html: string; threeCol: boolean } {
  const region = isScheduledId(a.routeId);
  if (lang === 'en') {
    const n = routeNameFor(a, lang);
    // A region route's variant tags, "Y7(short trip)(No Via Fangzihlin)", go small after the number and give way before it does.
    const m = region ? /^([^(]{1,6}?)\((.+)\)$/.exec(n) : null;
    if (m)
      return {
        html: `<span class="route pf rq s4">${esc(m[1]!)}<span class="q">${esc(m[2]!.split(')(').join(' · '))}</span></span>`,
        threeCol: false,
      };
    return { html: `<span class="route s${nameSize([...n].length)}">${esc(n)}</span>`, threeCol: [...n].length <= 4 };
  }
  const s = shortRouteName(a.routeName, region),
    threeCol = fitsThreeColumns(s);
  if (s.layout === 'split')
    return { html: `<span class="route sp"><b>${esc(s.id!)}</b><span class="q">${esc(s.qualifier!)}</span></span>`, threeCol };
  if (s.layout === 'postfix')
    return {
      html: `<span class="route pf${region ? ' rq' : ''} s${s.size}">${esc(s.text)}<span class="q">${esc(s.qualifier!)}</span></span>`,
      threeCol,
    };
  if (s.layout === 'wrap') return { html: `<span class="route wrap">${esc(s.lines![0])}<br>${esc(s.lines![1])}</span>`, threeCol };
  return { html: `<span class="route s${s.size}">${esc(s.text)}</span>`, threeCol };
}
/**
 * The destination line. A route that passes this stop twice in this direction adds which visit the card is (core/repeat-visits) on the
 * same line, so the card keeps its height: the destination gives way (ellipsis) before the hint does, and a peeked sheet, which hides
 * destinations, still shows the hint.
 */
const destLine = (a: Arrival, lang: Lang, visit?: string): string => {
  const to = `${esc(tr(lang, '往 ', 'to '))}${esc(short(destinationFor(a, lang)))}`;
  return visit
    ? `<span class="dest has-visit"><span class="to">${to}</span><span class="visit">${esc(visit)}</span></span>`
    : `<span class="dest">${to}</span>`;
};

// Each card is a real button: tapping/Enter/Space opens the exact route + direction it came from.
// The accessible name includes the same ETA/source status the card shows, not just route + destination. It is hidden text inside the
// card (ui/button-name), with the card's visible parts aria-hidden, and it contains every word the card shows (WCAG 2.5.3).
const rowTimeText = (e: PresentRow['label'], lang: Lang): string =>
  e.kind === 'now'
    ? `${e.nearby ? e.text : tr(lang, '進站中', 'Due now')}${tierSuffix(e.tier, lang, e.pending)}${lastSpoken(e.last, lang)}` // shown: 進站 / Due, 附近 / Near (timeHtml)
    : e.kind === 'minutes'
      ? `${e.text}${tierSuffix(e.tier, lang, e.pending)}${lastSpoken(e.last, lang)}`
      : e.text;

/** A timed label's big value and small unit, with its tier's mark (minutes, a scheduled clock time, a headway). */
export const timeHtml = (e: EtaLabel, lang: Lang): string => {
  if (e.kind === 'now') return `${esc(e.nearby ? tr(lang, '附近', 'Near') : tr(lang, '進站', 'Due'))}${tierMark(e.tier, e.pending)}`;
  const p = e.parts ?? { value: e.text, unit: '' };
  return `${p.prefix ? `<small>${esc(p.prefix)}</small>` : ''}${esc(p.value)}${p.unit ? `<small>${esc(p.unit)}</small>` : ''}${tierMark(e.tier, e.pending)}`;
};

/** A card's identity, its focus key: the source stopId distinguishes repeated visits/opposite sides that share one physical location. */
export const cardKey = (a: Pick<Arrival, 'locationId' | 'routeId' | 'direction' | 'stopId'>) =>
  `card:${a.locationId}:${a.routeId}:${a.direction}:${a.stopId}`;

/** The mark on a card whose route and stop a service alert covers; its words are in the card's name. */
const ALERT_MARK = '<span class="alert-mark" aria-hidden="true">!</span>';
/** A card's data attributes and its name, the hidden first child (ui/button-name). */
const cardParts = (a: Arrival, lang: Lang, timeText: string, visit?: string, alert = false) => {
  const route = routeNameFor(a, lang),
    destination = short(destinationFor(a, lang));
  // A repeat-visit hint (core/repeat-visits) is part of the name: two visits of one route are otherwise announced alike.
  const direction = [destination && tr(lang, `往 ${destination}`, `to ${destination}`), visit].filter(Boolean).join(' · ');
  const name = tr(
    lang,
    `開啟 ${route}${direction ? ` ${direction}` : ''} 的路線詳情，${timeText}${alert ? '，有公車異動' : ''}`,
    `Open route details for ${route}${direction ? ` ${direction}` : ''}, ${timeText}${alert ? ', service notice' : ''}`,
  );
  return {
    attrs: `${alert ? ' data-alert' : ''} data-route-id="${esc(a.routeId)}" data-direction="${a.direction}" data-location-id="${esc(a.locationId)}" data-stop-id="${esc(a.stopId)}" data-focus-key="${esc(cardKey(a))}"`,
    name: buttonNameHtml(name) + (alert ? ALERT_MARK : ''),
  };
};
const timedCard = ({ arrival: a, label: e, departed, visit }: PresentRow, lang: Lang, alert = false) => {
  const n = nameHtml(a, lang);
  // The previous bus on this row just left while the next one is imminent: the card stays the live ETA, with a small note.
  const prevNote = departed ? tr(lang, '前一班剛離站', 'Previous bus just left') : '';
  const timeText = departed
    ? `${rowTimeText(e, lang)}${tr(lang, '，', ', ')}${tr(lang, '前一班剛離站', 'previous bus just left')}`
    : rowTimeText(e, lang);
  const c = cardParts(a, lang, timeText, visit, alert);
  return `<button type="button" class="bus ${e.sortKey <= 180 ? 'soon' : ''}" data-bus-arrival${n.threeCol && !visit ? ' data-compact' : ''}${c.attrs}>${c.name}<span class="who" aria-hidden="true">${n.html}${destLine(a, lang, visit)}${departed ? `<span class="prev">${esc(prevNote)}</span>` : ''}</span><span class="time ${e.kind === 'now' ? 'dueNow' : ''}${e.parts && !e.parts.unit ? ' clock' : ''}" aria-hidden="true">${timeHtml(e, lang)}${lastTag(e.last, lang)}</span></button>`;
};

/** The next-bus line of a departed card: always the truthful label of the row, never a fabricated time. */
function nextLine({ arrival: a, label: e }: PresentRow, lang: Lang): string {
  if (e.kind === 'minutes')
    return e.tier === 'scheduled'
      ? tr(lang, `下一班 ${e.text}（時刻表）`, `Next ${e.text} (timetable)`)
      : tr(lang, `下一班 ${e.text}`, `Next in ${e.text}`);
  if (e.kind === 'now') return e.nearby ? tr(lang, '下一班在附近', 'Next bus nearby') : tr(lang, '下一班進站中', 'Next arriving');
  if (a.status === 'not_departed' && e.kind === 'status') return tr(lang, '下一班未發車', 'Next not departed yet');
  if (a.status === 'last_bus_gone' && e.kind === 'status') return tr(lang, '末班已過', 'Last bus gone');
  return tr(lang, `下一班：${e.text}`, `Next: ${e.text}`);
}

/** Inferred departure: neutral styling, no seconds, no countdown. The accessible name says it is inferred. */
const departedCard = (row: PresentRow, lang: Lang, alert = false) => {
  const a = row.arrival,
    n = nameHtml(a, lang),
    next = nextLine(row, lang),
    left = tr(lang, '剛離站', 'Just left');
  const timeText = tr(
    lang,
    `剛離站（依到站預估推斷），${next}`,
    `Just left (inferred from arrival estimates), ${next.charAt(0).toLowerCase()}${next.slice(1)}`,
  );
  const c = cardParts(a, lang, timeText, row.visit, alert);
  return `<button type="button" class="bus departed" data-departed${c.attrs}>${c.name}<span class="who" aria-hidden="true">${n.html}${destLine(a, lang, row.visit)}</span><span class="time" aria-hidden="true"><b>${esc(left)}</b><span class="next">${esc(next)}</span></span></button>`;
};

/** A route without a usable ETA, shown with its own source status as the "time". */
const statusCard = ({ arrival: a, label: e, visit }: PresentRow, lang: Lang, alert = false) => {
  const n = nameHtml(a, lang); // status text is wide, so status cards never request the three-column grid
  const c = cardParts(a, lang, e.text + overdueSpoken(e.overdue, lang), visit, alert);
  return `<button type="button" class="bus status"${c.attrs}>${c.name}<span class="who" aria-hidden="true">${n.html}${destLine(a, lang, visit)}</span><span class="time" aria-hidden="true">${esc(e.text)}</span></button>`;
};

/** What a status says of a number's next bus, the most first: one may be coming; not known now; gone or none today; no data. */
const TELLS: Partial<Record<Arrival['status'], number>> = { not_departed: 1, last_bus_gone: 3, not_in_service: 3, no_data: 4, skipped: 5 };
const tells = ({ arrival: a, label: e }: PresentRow): number =>
  e.pending ? 0 : e.kind !== 'status' ? 2 : a.status === 'last_bus_gone' && a.inferred ? 1 : (TELLS[a.status] ?? 0);

/**
 * The summary's groups as text, each name once in a group: two patterns of one route (a short trip, a branch) read the same here. One
 * number to one end stands only where it says most: on its card, else in the group that `tells` most. A stop left out for now stands in
 * any case: a warning about the stop. A number that is elsewhere too, to another end (the other direction at the same pole), says which
 * end it means.
 */
function groupNames(groups: Presentation['statusGroups'], shown: readonly PresentRow[], lang: Lang): { text: string; names: string[] }[] {
  const nameOf = (x: PresentRow) => disp(routeNameFor(x.arrival, lang), x.arrival.routeId);
  const endOf = (x: PresentRow) => short(destinationFor(x.arrival, lang));
  // Without an end, only its own direction is the same.
  const key = (x: PresentRow) => `${nameOf(x)}\n${endOf(x) || `${x.arrival.routeId}:${x.arrival.direction}`}`;
  /** Where each number stands, its cards (-1) and groups; and to which ends. */
  const places = new Map<string, Set<number>>();
  const ends = new Map<string, Set<string>>();
  const say = (x: PresentRow, place: number) => {
    places.set(nameOf(x), (places.get(nameOf(x)) ?? new Set()).add(place));
    ends.set(nameOf(x), (ends.get(nameOf(x)) ?? new Set()).add(endOf(x)));
  };
  const best = new Map<string, number>();
  for (const x of shown) {
    say(x, -1);
    best.set(key(x), -1);
  }
  const inOrder = groups.flatMap(({ rows }, k) => rows.map(x => ({ x, k }))).sort((a, b) => tells(a.x) - tells(b.x));
  for (const { x, k } of inOrder) if (!best.has(key(x))) best.set(key(x), k);
  const kept = groups.map(({ text, rows }, k) => {
    const mine = rows.filter(x => best.get(key(x)) === k || (x.arrival.status === 'skipped' && !shown.includes(x)));
    mine.forEach(x => say(x, k));
    return { text, rows: mine };
  });
  const withEnd = (x: PresentRow) =>
    places.get(nameOf(x))!.size > 1 && ends.get(nameOf(x))!.size > 1 && endOf(x)
      ? tr(lang, `${nameOf(x)}（往 ${endOf(x)}）`, `${nameOf(x)} (to ${endOf(x)})`)
      : nameOf(x);
  return kept.filter(g => g.rows.length).map(({ text, rows }) => ({ text, names: [...new Set(rows.map(withEnd))] }));
}
const groupHtml = (groups: ReturnType<typeof groupNames>, lang: Lang) =>
  `<div class="group none"><strong>${esc(tr(lang, '無預估', 'No estimate'))}</strong><span>${groups
    .map(({ text, names }) => `<em>${esc(text)}</em> ${names.map(esc).join(tr(lang, '、', ', '))}`)
    .join(' · ')}</span></div>`;

/**
 * `alerted`: the visits an active service alert covers, as `routeId|stopId` (core/service-alerts `LocationAlerts.visits`); their cards
 * carry a small mark, and their names say so. The notice itself is the stop sheet's strip (ui/service-alerts).
 * `order`: the cards in the order to show them (features/stop/tiles: no reorder under the finger), given the strip's own order; a status
 * row it adds is a card, and leaves the 無預估 summary to the others.
 */
export function renderCardsHtml(
  p: Presentation,
  lang: Lang = DEFAULT_LANG,
  alerted?: ReadonlySet<string>,
  order?: (rows: PresentRow[]) => PresentRow[],
): string {
  // Order: due-now cards, then recently departed, then the remaining timed cards; with no timed cards, departed then the status cards.
  const rows = p.timed.length
    ? [...p.timed.filter(r => r.label.kind === 'now'), ...p.recent, ...p.timed.filter(r => r.label.kind !== 'now')]
    : [...p.recent, ...p.statuses];
  const shown = order?.(rows) ?? rows;
  const strip = shown.length
    ? shown
        .map(row =>
          (p.recent.includes(row) ? departedCard : row.label.kind === 'now' || row.label.kind === 'minutes' ? timedCard : statusCard)(
            row,
            lang,
            !!alerted?.has(`${row.arrival.routeId}|${row.arrival.stopId}`),
          ),
        )
        .join('')
    : `<span class="empty">${esc(p.emptyText ?? '')}</span>`;
  // The 無預估 summary only adds information when the strip is showing ETAs; once the statuses are
  // cards themselves it would say the same thing twice.
  const groups = p.timed.length ? groupNames(p.statusGroups, shown, lang) : [];
  return `<div class="buses">${strip}</div>${groups.length ? groupHtml(groups, lang) : ''}`;
}
