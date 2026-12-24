// features/stop/tiles: no reorder under the finger. The order of a stop's arrival cards while its arrivals come in and after. Before any
// time is in, they stand in route number order (the stop's known routes as placeholders, then their status). The first answer with times
// sorts them by soonest, also while another source is outstanding: its routes stand last, and their times fill in there. Once times have
// been readable for READ_MS the cards stay where they are, whatever comes in: a rider may be reaching for one. Times change in place, a
// card that loses its time keeps its place, and a route that was not shown goes after the rest. They are sorted again only when no finger
// can be on its way to a card: with the answer ↻ brings, and as the app comes back after AWAY_MS or more out of sight; READ_MS then starts
// again. A stop closed and opened again, or another side, starts over. No sort happens while a finger is on the cards or they scroll, nor
// within HOLD_MS after (it waits). Loaded on first use (a chunk of its own, features/stop/view), so the launch bundle carries none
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
/** How long times may be on screen before their cards hold their places (ms). */
export const READ_MS = 2000;
/** How long the app must have been out of sight for the cards to be sorted as it comes back (ms). */
export const AWAY_MS = 5000;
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
  /** When the first time of this side (or of ↻'s answer) was painted: from then it can be read. Null: none yet. */
  private readAt: number | null = null;
  /** The sort that is due follows ↻ or a return to the app: it happens however long the times have been up. */
  private dueAsked = false;
  /** ↻ was pressed and its answer is not in yet. The view clears it when the request fails. */
  asked = false;
  /** The cards last given hold their places: the view keeps their columns too, which a card that loses or gains its time may change. */
  held = false;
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
  /** When the page went out of sight. By the wall clock: a page's own clock may stop while the phone sleeps. */
  private hiddenAt: number | null = null;

  /**
   * `cards`: the scrolling card area, whose touches and scrolling hold the order; `repaint`: paint the cards again (a sort held by a
   * touch).
   */
  constructor(
    private readonly cards: HTMLElement,
    private readonly repaint: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    const doc = cards.ownerDocument;
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') {
        this.hiddenAt = Date.now();
        return;
      }
      const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
      this.hiddenAt = null;
      if (away < AWAY_MS || !this.shown) return;
      this.askSort();
      this.repaint();
    });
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
    this.readAt = null;
    this.asked = false;
  }

  /** Sort at the next paint, however long the times have been up. */
  private askSort(): void {
    this.due = true;
    this.dueAsked = true;
  }

  /** The stop is closed or has no answer (yet): the next answer starts over in route number order. */
  reset(): void {
    this.side = '';
    this.shown = null;
    this.sorted = false;
    this.result = null;
    this.due = false;
    this.dueAsked = false;
    this.readAt = null;
    this.asked = false;
    this.held = false;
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
   * `result` (none starts over) and the poll's `lastError` (a failed poll stops the progress line).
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
      if (this.asked) {
        this.asked = false;
        this.askSort();
      }
    }
    this.mark(!lastError && arriving(result));
    return rows => {
      const partial = arriving(result);
      // Nothing to read yet while sources come in: route number order.
      const pending = !this.sorted && !this.dueAsked && partial && !p.timed.length;
      // With no time on screen there is nothing to read (all too old as the app comes back): the next times sort, however late.
      if (p.timed.length) this.readAt ??= this.now();
      else this.readAt = null;
      // Read long enough to be reached for: nothing moves by itself.
      const held = !this.dueAsked && this.readAt !== null && this.now() - this.readAt >= READ_MS;
      let mode: 'arriving' | 'sort' | 'keep' = pending && !held ? 'arriving' : 'keep';
      if (held) this.due = false;
      this.held = held;
      if (!pending && this.due) {
        const wait = this.down || this.fingers.size ? HOLD_MS : this.touchAt + HOLD_MS - this.now();
        clearTimeout(this.timer);
        if (wait > 0) this.timer = setTimeout(this.repaint, wait);
        else {
          mode = 'sort';
          if (this.dueAsked && this.readAt !== null) this.readAt = this.now(); // a new order to read
          this.due = false;
          this.dueAsked = false;
          this.sorted = true;
        }
      }
      // Never sorted yet but waiting for a touch to end: the route number order stays until the sort.
      if (mode === 'keep' && !this.sorted && !held) mode = 'arriving';
      // Before the first sort, and in one while a source is outstanding, every row is a card (a status row too: its time fills in where it
      // stands), after the ones with a time. After a sort a card stays one when it loses its time (dropping into the 無預估 summary would
      // move the cards after it), and what is in the summary stays there. A sort of a full answer takes the cards without a time out.
      const own = new Set(rows.map(r => cardKey(r.arrival)));
      const stays = (key: string) => (mode === 'sort' ? partial : !this.sorted || !!this.shown?.includes(key));
      const more = p.statuses.filter(r => !own.has(cardKey(r.arrival)) && stays(cardKey(r.arrival)));
      const all = [...rows, ...more.sort((x, y) => byNumber(x.arrival.routeName, y.arrival.routeName))];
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
