// features/stop/tiles: no reorder under the finger. The order of a stop's arrival cards while its arrivals come in and after: while a
// source is still outstanding the cards stay in route number order (the stop's known routes as placeholders before any answer, then each
// time filled in place); the first full answer sorts them by soonest once; after that they are sorted again only when a refresh brings a
// new answer, and never while a finger is on the cards or they scroll, nor within HOLD_MS after (the sort waits until then). A stop
// closed and opened again starts over. Loaded on first use (a chunk of its own, features/stop/view), so the launch bundle carries none
// of it: until it is in, the cards keep their old order.

import type { PresentRow, Presentation } from '../../core/present';
import type { ArrivalsResult, Route, StaticIndex } from '../../core/types';
import { tr, type Lang } from '../../core/i18n';
import { cardKey, esc, nameHtml } from '../../ui/cards';
// The progress line it marks for (out of the launch styles with the rest of this chunk).
import './sheet.css';

export { watchTabs } from './tab-fit';

/** How long after a touch on the cards (or their scroll) they hold still (ms). */
export const HOLD_MS = 300;
const ENDS = ['touchend', 'touchcancel'] as const;

/** Route number order: numbers by value, then the rest (Chinese source names, so both languages agree). */
const byNumber = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * The order rule: the card keys (ui/cards `cardKey`) to show. `arriving`: a source is outstanding and the cards were never sorted, so
 * route number order (`byRoute`). `sort`: sort by soonest (`soonest`, the strip's own order). `keep`: the order `shown` had, without the
 * cards that went, and any new card after them in soonest order.
 */
export function tileOrder(
  shown: readonly string[] | null,
  soonest: readonly string[],
  byRoute: readonly string[],
  mode: 'arriving' | 'sort' | 'keep',
): string[] {
  if (mode === 'arriving') return [...byRoute];
  if (mode === 'sort' || !shown) return [...soonest];
  const kept = shown.filter(k => soonest.includes(k));
  return [...kept, ...soonest.filter(k => !kept.includes(k))];
}

/** A source of this answer is still outstanding (none yet, New Taipei's feed or an intercity direction still downloading). */
const arriving = (r: ArrivalsResult | null) => !r || !!r.sourcePending || !!r.intercityPending;

/** The stop view's side of the rule: what was shown, when the cards were last touched, and whether an answer still waits to be sorted. */
export class StopTiles {
  private side = '';
  private shown: string[] | null = null;
  private sorted = false;
  private result: ArrivalsResult | null = null;
  private due = false;
  /**
   * When the cards were last touched or scrolled (-Infinity: not since the side opened), and whether a finger (or button) is on them now.
   */
  private touchAt = -Infinity;
  private down = false;
  /**
   * The fingers on the cards, by touch id. `down` alone loses one that dragged them: the browser takes the touch for a scroll and sends
   * pointercancel, though the finger is still there.
   */
  private readonly fingers = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * `cards`: the scrolling card area, whose touches and scrolling hold the order; `repaint`: paint the cards again (a sort held by a
   * touch).
   */
  constructor(
    private readonly cards: HTMLElement,
    private readonly repaint: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    const touched = () => (this.touchAt = this.now());
    cards.addEventListener('pointerdown', () => ((this.down = true), touched()), { passive: true });
    for (const type of ['wheel', 'keydown']) cards.addEventListener(type, touched, { passive: true });
    // Before a side's first sort only a scroll that follows the person's own touch on it: the app scrolls the cards too (to the top as a
    // stop opens, back to where they were left on Back), and closing a stop that was scrolled sends a scroll event of its own. Once
    // sorted, any scroll: a screen reader's sends no touch.
    cards.addEventListener('scroll', () => (this.sorted || this.touchAt > -Infinity) && touched(), { passive: true });
    // The finger may lift anywhere (or the browser takes it for a scroll): the hold runs HOLD_MS from then.
    for (const type of ['pointerup', 'pointercancel'])
      cards.ownerDocument.addEventListener(type, () => this.down && ((this.down = false), touched()), { passive: true });
    // A touch's events all go to the element it began on, and no further once a repaint has taken that out of the page: so its end is
    // listened for there. An end that never came is forgotten at the next touch.
    const lifted = (e: Event) => {
      const { changedTouches, targetTouches, touches } = e as TouchEvent;
      for (const t of changedTouches) this.fingers.delete(t.identifier);
      if (!touches.length) this.down = false; // its pointerup may have gone to a card no longer in the page
      // Not for an end that bubbled up from a finger on an element inside this one: the finger here is still down.
      if (e.target === e.currentTarget && !targetTouches.length)
        for (const type of ENDS) e.currentTarget!.removeEventListener(type, lifted);
      touched();
    };
    cards.addEventListener(
      'touchstart',
      e => {
        const on = new Set([...e.touches].map(t => t.identifier));
        for (const id of this.fingers) if (!on.has(id)) this.fingers.delete(id);
        for (const t of e.changedTouches) this.fingers.add(t.identifier);
        for (const type of ENDS) e.target!.addEventListener(type, lifted, { passive: true });
      },
      { passive: true },
    );
  }

  /** A side opens: a touch or a scroll of the cards shown before it holds nothing here, so its first full answer is sorted at once. */
  open(): void {
    this.touchAt = -Infinity;
    this.fingers.clear();
  }

  /** The stop is closed or has no answer (yet): the next answer starts over in route number order. */
  reset(): void {
    this.side = '';
    this.shown = null;
    this.sorted = false;
    this.result = null;
    this.due = false;
    clearTimeout(this.timer);
  }

  /**
   * `data-arriving` on the cards while a source of the shown answer is outstanding (not after a failure): with the ↻ button's busy
   * state, it draws a thin progress line under the stop's name (features/stop/sheet.css).
   */
  private mark(arriving: boolean): void {
    this.cards.toggleAttribute('data-arriving', arriving);
  }

  /** Before the first answer, the placeholder cards (`placeholdersHtml`); null after a failure (the sheet says why instead). */
  placeholders(index: Pick<StaticIndex, 'visitsByLocation' | 'routes'>, locationId: string, lang: Lang, lastError: string | null) {
    this.reset();
    this.mark(!lastError);
    return lastError ? null : placeholdersHtml(index, locationId, lang);
  }

  /**
   * The order hook for ui/cards `renderCardsHtml` on side `side` (a stop and boarding side: another one starts over) with its answer
   * `result` (a new answer is a refresh tick; none starts over) and the poll's `lastError` (a failed poll stops the progress line).
   */
  order(
    side: string,
    result: ArrivalsResult | null,
    p: Presentation,
    lastError: string | null = null,
  ): (rows: PresentRow[]) => PresentRow[] {
    if (side !== this.side || !result) {
      this.reset();
      this.side = side;
    }
    if (result !== this.result) {
      this.result = result;
      this.due = true;
    }
    this.mark(!lastError && arriving(result));
    return rows => {
      const pending = !this.sorted && arriving(result);
      // While sources come in, every row is a card (a status row too: its time fills in where it stands).
      const all = pending ? [...new Set([...rows, ...p.statuses])] : rows;
      let mode: 'arriving' | 'sort' | 'keep' = pending ? 'arriving' : 'keep';
      if (!pending && this.due) {
        const wait = this.down || this.fingers.size ? HOLD_MS : this.touchAt + HOLD_MS - this.now();
        clearTimeout(this.timer);
        if (wait > 0) this.timer = setTimeout(this.repaint, wait);
        else {
          mode = 'sort';
          this.due = false;
          this.sorted = true;
        }
      }
      // Never sorted yet but held by a touch: the route number order stays until the sort.
      if (mode === 'keep' && !this.sorted) mode = 'arriving';
      const byKey = new Map(all.map(r => [cardKey(r.arrival), r]));
      const byRoute = [...all].sort((x, y) => byNumber(x.arrival.routeName, y.arrival.routeName)).map(r => cardKey(r.arrival));
      const order = tileOrder(this.shown, [...byKey.keys()], byRoute, mode);
      this.shown = order;
      return order.map(k => byKey.get(k)!);
    };
  }
}

/**
 * Before the first answer: the side's known visits as placeholder cards, one for each card the answer can bring (ui/cards `cardKey`: a
 * route's two directions or two stops here are two cards), in route number order, each name drawn as its card draws it and each time a
 * shimmer.
 */
export function placeholdersHtml(index: Pick<StaticIndex, 'visitsByLocation' | 'routes'>, locationId: string, lang: Lang): string {
  const cards = new Map<string, Route>();
  for (const v of index.visitsByLocation[locationId] ?? []) {
    const r = index.routes[v.routeId];
    if (r && !v.alightOnly) cards.set(cardKey(v), r);
  }
  const routes = [...cards.values()].sort((a, b) => byNumber(a.name, b.name));
  return `<div class="buses" aria-hidden="true">${routes
    .map(
      r =>
        `<span class="bus ph"><span class="who">${nameHtml({ routeId: r.id, routeName: r.name, routeNameEn: r.nameEn }, lang).html}</span><i class="rd-skeleton rd-eta-skeleton"></i></span>`,
    )
    .join('')}</div><span class="sr-only">${esc(tr(lang, '載入到站時間…', 'Loading arrival times…'))}</span>`;
}
