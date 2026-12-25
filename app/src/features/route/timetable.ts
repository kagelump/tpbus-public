// features/route/timetable: the "Today's timetable" chunk (loaded when a rider first opens the section; see ./timetable-slot).
// Downloads one city's published timetables for today (fixed departures, frequency windows and, for Taipei, the operator's plan for
// the date), keeps today's rows in memory for the rest of the Taipei service day, and writes the section's body. The times are
// scheduled departures from each branch's first stop, never arrivals at other stops, and never feed the live countdown.
import type { RouteDetail } from '../../core/route-detail';
import type { City } from '../../ports/index';
import type { Id, StaticIndex } from '../../core/types';
import './timetable.css';
import { tr, nameFor, type Lang } from '../../core/i18n';
import {
  applyOperatorPlan,
  minutesOf,
  parseCityDay,
  routeTimetable,
  taipeiMinutes,
  taipeiServiceDay,
  timetableBranches,
  type BranchDay,
  type BranchTimetable,
  type CityDay,
  type RawFixedRow,
  type RawOperatorPlan,
  type RawWindowRow,
  type TimetableItem,
  type TimetableBranch,
} from '../../core/timetable';
import { isPublicHoliday } from '../../core/holidays';
import { taipeiDayNumber } from '../../core/last-bus';
import { esc } from '../../ui/cards';
import { patchHtml } from '../../ui/patch-html';

type Entry = { state: 'loading' } | { state: 'ready'; day: CityDay } | { state: 'error' };

export interface TimetableDeps {
  /** The static index now (its `routeIdByPath` names each route's branches). */
  index(): Pick<StaticIndex, 'routeIdByPath'>;
  /** The cities' blob containers to read the timetables from (the `?fixture` copies offline), or null when timetables are off. */
  hosts: Readonly<Record<City, string>> | null;
  /** Downloads one gzip JSON feed (data/gunzip `fetchJsonGz`). */
  fetch<T>(url: string): Promise<T>;
  lang(): Lang;
  /** Device clock (default `Date.now`). */
  now?(): number;
}

/** Per city and Taipei service day; a new day (or a failure, on retry) downloads again. */
const cache = new Map<string, Entry>();
/** Routes whose section the rider left open (this session). */
const opened = new Set<string>();
/** Tests start from nothing. */
export function resetForTest(): void {
  cache.clear();
  opened.clear();
}

const clock = (d: TimetableDeps): number => d.now?.() ?? Date.now();
const keyOf = (city: City, now: number) => `${city}:${taipeiServiceDay(now).date}`;
const cityOf = (routeId: string): City | null => (routeId.startsWith('tpe:') ? 'tpe' : routeId.startsWith('ntpc:') ? 'ntpc' : null);

/** Each rendered section's refill, so a download that settles refills every open section (whichever route opened it first). */
const fills = new WeakMap<Element, () => void>();
/** An ETA tick patched the sheet and kept this section's body (ui/patch-html `opaque`): bring its past/now marks up to the minute. */
export const refill = (section: Element): void => fills.get(section)?.();
const refillOpen = () => {
  for (const el of document.querySelectorAll<HTMLDetailsElement>('details[data-route-timetable][open]')) fills.get(el)?.();
};

/**
 * Wires one render of the section: keeps it open across the sheet's re-renders, fills it on open, retries a failed download. A route
 * whose tables are in and list nothing today is left out of a fresh render (not from under a rider reading it), and so is one whose
 * branches the index does not know (nothing to look up, so nothing honest to say). `openedRoute`: the route whose section the rider
 * opened before this chunk was loaded (the slot then mounts whichever section is in the sheet now).
 */
export function mount(section: HTMLDetailsElement, detail: RouteDetail, d: TimetableDeps, openedRoute?: string): void {
  const hosts = d.hosts;
  const city = cityOf(detail.routeId);
  const routeId = detail.routeId;
  if (openedRoute) opened.add(openedRoute);
  const branches = timetableBranches(routePaths(d.index(), routeId), detail.servicePaths, d.lang());
  const isOpen = opened.has(routeId);
  if (!hosts || !city || (!branches.length && !isOpen) || (!isOpen && knownEmpty(city, branches, clock(d))))
    return void section.parentElement?.remove();
  const body = section.querySelector<HTMLElement>('[data-tt-body]');
  const fill = () => {
    if (!section.open || !body) return;
    // Patched in place when only the times' past/now marks moved (an ETA tick refills it), so focus and scroll inside it stay.
    patchHtml(
      body,
      branches.length
        ? bodyHtml(city, branches, hosts, d)
        : `<p class="rd-note">${tr(d.lang(), '目前無法把這條路線對應到時刻表。', "This route can't be matched to a timetable right now.")}</p>`,
    );
  };
  fills.set(section, fill);
  section.addEventListener('toggle', () => {
    if (section.open) opened.add(routeId);
    else opened.delete(routeId);
    fill();
  });
  section.addEventListener('click', e => {
    if (!(e.target as Element | null)?.closest?.('[data-tt-retry]')) return;
    const key = keyOf(city, clock(d));
    if (cache.get(key)?.state === 'error') cache.delete(key);
    fill();
  });
  if (opened.has(routeId)) {
    section.open = true;
    fill();
  }
}
/** The route's branch keys (`tpe:P<n>` / `ntpc:P<n>`), in source order. Memoised on the `routeIdByPath` object itself, which a
 *  late adoption of a city's branch ids replaces (core/catalog `adoptRouteIdByPath`), never on the index it lives in. */
const pathsByRoute = new WeakMap<object, Map<Id, Id[]>>();
function routePaths(index: Pick<StaticIndex, 'routeIdByPath'>, routeId: Id): Id[] {
  const byPath = index.routeIdByPath;
  if (!byPath) return [];
  let by = pathsByRoute.get(byPath);
  if (!by) {
    by = new Map();
    for (const [path, id] of Object.entries(byPath)) if (/^(?:tpe|ntpc):P\d+$/.test(path)) by.set(id, [...(by.get(id) ?? []), path]);
    pathsByRoute.set(byPath, by);
  }
  return by.get(routeId) ?? [];
}

function load(city: City, hosts: Readonly<Record<City, string>>, d: TimetableDeps): Entry {
  const now = clock(d);
  const key = keyOf(city, now);
  const have = cache.get(key);
  if (have) return have;
  const entry: Entry = { state: 'loading' };
  cache.set(key, entry);
  const day = taipeiServiceDay(now);
  const base = hosts[city];
  // Only Taipei publishes the operator plan; a missing or broken plan leaves the weekly tables as they are.
  const plan = city === 'tpe' ? d.fetch<RawOperatorPlan>(`${base}/GetSpecTimeTable.gz`).catch(() => null) : Promise.resolve(null);
  Promise.all([
    d.fetch<{ BusInfo?: RawFixedRow[] }>(`${base}/GetTimeTable.gz`),
    d.fetch<{ BusInfo?: RawWindowRow[] }>(`${base}/GetSemiTimeTable.gz`),
    plan,
  ]).then(
    ([fixed, windows, p]) => {
      const rows = parseCityDay(
        Array.isArray(fixed?.BusInfo) ? fixed.BusInfo : [],
        Array.isArray(windows?.BusInfo) ? windows.BusInfo : [],
        day,
      );
      cache.set(key, { state: 'ready', day: applyOperatorPlan(rows, p, day) });
      refillOpen();
    },
    () => {
      cache.set(key, { state: 'error' });
      refillOpen();
    },
  );
  return entry;
}

function knownEmpty(city: City, branches: readonly TimetableBranch[], now: number): boolean {
  const e = cache.get(keyOf(city, now));
  return e?.state === 'ready' && routeTimetable(branches, e.day).length === 0;
}

/** The section's body now: loading, failed (with Retry), nothing today, or today's departures by branch. */
function bodyHtml(city: City, branches: readonly TimetableBranch[], hosts: Readonly<Record<City, string>>, d: TimetableDeps): string {
  const lang = d.lang();
  const entry = load(city, hosts, d);
  if (entry.state === 'loading') return `<p class="rd-note" role="status">${tr(lang, '載入時刻表中…', 'Loading timetable…')}</p>`;
  if (entry.state === 'error')
    return `<p class="rd-note">${tr(lang, '時刻表暫時無法載入。', 'The timetable could not be loaded.')}</p><button type="button" class="rd-tt-retry" data-tt-retry data-focus-key="rd:timetable:retry">${tr(lang, '重試', 'Retry')}</button>`;
  const today = routeTimetable(branches, entry.day);
  if (!today.length)
    return `<p class="rd-note">${
      isPublicHoliday(taipeiDayNumber(clock(d)))
        ? tr(lang, '今天是國定假日，這條路線沒有週六時刻表。', 'Today is a public holiday, and this route has no Saturday timetable.')
        : tr(lang, '來源今天沒有提供這條路線的時刻表。', 'The source has no timetable for this route today.')
    }</p>`;
  const now = clock(d);
  return timetableHtml(today, lang, now, new Date(now).getTimezoneOffset() !== -480);
}

const WEEKDAYS: readonly (readonly [string, string])[] = [
  ['週日', 'Sunday'],
  ['週一', 'Monday'],
  ['週二', 'Tuesday'],
  ['週三', 'Wednesday'],
  ['週四', 'Thursday'],
  ['週五', 'Friday'],
  ['週六', 'Saturday'],
];

/** Pure: today's branches as HTML. `otherZone`: the phone is not on Taipei time, so the caption says whose clock the times are. */
export function timetableHtml(branches: readonly BranchTimetable[], lang: Lang, now: number, otherZone: boolean): string {
  const [zh, en] = WEEKDAYS[taipeiServiceDay(now).weekday - 1]!;
  const day = tr(lang, `今天（${zh}）`, `Today (${en})`);
  const zone = otherZone ? tr(lang, '・台北時間', ' · Taipei time') : '';
  const caption = `<p class="rd-tt-caption"><b>${esc(day + zone)}</b> ${tr(
    lang,
    '公車從起點站出發的預定時間，不是各站的到站時間；公車何時到站請看上方即時資訊。',
    'Scheduled departures from the first stop, not arrivals at your stop. For when a bus will reach you, check the live times above.',
  )}</p>`;
  // The weekly rows of a holiday are Saturday's (core/holidays), which nearly every route runs then; the operators' plan and one-date rows are for the date itself.
  const asSaturday = isPublicHoliday(taipeiDayNumber(now)) && branches.some(b => b.days.some(d => d.source === 'weekly'));
  const holiday = asSaturday
    ? `<p class="rd-tt-holiday">${tr(lang, '今天是國定假日，以下為週六時刻，實際班次可能不同。', 'Today is a public holiday: these are Saturday times and may differ.')}</p>`
    : '';
  const nowMin = taipeiMinutes(now);
  const groups = branches
    .flatMap(b => b.days.map(d => ({ label: b.label, day: d })))
    .map(({ label, day }) => branchHtml(label, day, lang, nowMin))
    .join('');
  return caption + holiday + groups;
}

function branchHtml(label: string | null, day: BranchDay, lang: Lang, nowMin: number): string {
  // Every list says "scheduled" in its own heading, so a rider scrolled past the caption still knows these are not live times.
  const head = [label, tr(lang, '預定發車', 'scheduled departures')].filter(Boolean).join(tr(lang, '・', ' · '));
  const from = day.firstStop ? nameFor(lang, day.firstStop.zh, day.firstStop.en) : null;
  const fromLine = from ? `<p class="rd-tt-from">${esc(tr(lang, `從 ${from} 發車`, `From ${from}`))}</p>` : '';
  const items = day.items.map(i => itemHtml(i, lang, nowMin));
  // A "now" rule between the last past entry and the first upcoming one (decorative: past entries say so to screen readers).
  const next = day.items.findIndex(i => !isPast(i, nowMin));
  if (next > 0) items.splice(next, 0, `<li class="rd-tt-now" aria-hidden="true">${tr(lang, '現在', 'Now')}</li>`);
  return `<section class="rd-tt-branch"><h4 class="rd-tt-branch-name">${esc(head)}</h4>${fromLine}<ul class="rd-tt-list" aria-label="${esc(head)}">${items.join('')}</ul></section>`;
}

const isPast = (item: TimetableItem, nowMin: number): boolean => minutesOf(item.kind === 'departure' ? item.time : item.end) < nowMin;

function itemHtml(item: TimetableItem, lang: Lang, nowMin: number): string {
  const past = isPast(item, nowMin);
  const cls = past ? ' past' : '';
  const sr = past ? `<span class="sr-only">${tr(lang, '（已過）', ' (passed)')}</span>` : '';
  if (item.kind === 'departure') {
    const last = item.last ? ` <span class="rd-tt-last">${tr(lang, '末班', 'Last bus')}</span>` : '';
    return `<li class="rd-tt-dep${cls}">${item.time}${last}${sr}</li>`;
  }
  const every =
    item.min === item.max
      ? tr(lang, `約每 ${item.min} 分一班`, `about every ${item.min} min`)
      : tr(lang, `每 ${item.min}–${item.max} 分一班`, `every ${item.min}–${item.max} min`);
  return `<li class="rd-tt-win${cls}">${item.start}–${item.end} <span class="rd-tt-every">${esc(every)}</span>${sr}</li>`;
}
