// features/stop/tiles: no reorder under the finger. The order of a stop's arrival cards while its arrivals come in and after: while a
// source is still outstanding the cards stay in route number order (the stop's known routes as placeholders before any answer, then each
// time filled in place); the first full answer sorts them by soonest once; after that they are sorted again only when a refresh brings a
// new answer, and never within HOLD_MS of a touch on the cards (the sort waits until then). Loaded on first use (a chunk of its own,
// features/stop/view), so the launch bundle carries none of it: until it is in, the cards keep their old order.

import type { PresentRow, Presentation } from '../../core/present';
import type { ArrivalsResult, StaticIndex } from '../../core/types';
import { nameFor, tr, type Lang } from '../../core/i18n';
import { cardKey, disp, esc } from '../../ui/cards';

/** How long after a touch on the cards they hold still (ms). */
export const HOLD_MS = 300;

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
  private downAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `cards`: the scrolling card area, whose touches hold the order; `repaint`: paint the cards again (a sort held by a touch). */
  constructor(
    private readonly cards: HTMLElement,
    private readonly repaint: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    cards.addEventListener('pointerdown', () => (this.downAt = this.now()), { passive: true });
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
    this.mark(!lastError);
    return lastError ? null : placeholdersHtml(index, locationId, lang);
  }

  /**
   * The order hook for ui/cards `renderCardsHtml` on side `side` (a stop and boarding side: another one starts over) with its answer
   * `result` (a new answer is a refresh tick).
   */
  order(side: string, result: ArrivalsResult | null, p: Presentation): (rows: PresentRow[]) => PresentRow[] {
    if (side !== this.side) {
      this.side = side;
      this.shown = null;
      this.sorted = false;
      this.result = null;
    }
    if (result !== this.result) {
      this.result = result;
      this.due = true;
    }
    this.mark(arriving(result));
    return rows => {
      const pending = !this.sorted && arriving(result);
      // While sources come in, every row is a card (a status row too: its time fills in where it stands).
      const all = pending ? [...new Set([...rows, ...p.statuses])] : rows;
      let mode: 'arriving' | 'sort' | 'keep' = pending ? 'arriving' : 'keep';
      if (!pending && this.due) {
        const wait = this.downAt + HOLD_MS - this.now();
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

/** Before the first answer: the side's known routes as placeholder cards, in route number order, each time a shimmer. */
export function placeholdersHtml(index: Pick<StaticIndex, 'visitsByLocation' | 'routes'>, locationId: string, lang: Lang): string {
  const routes = [...new Set((index.visitsByLocation[locationId] ?? []).filter(v => !v.alightOnly).map(v => index.routes[v.routeId]))]
    .filter(r => !!r)
    .sort((a, b) => byNumber(a.name, b.name));
  return `<div class="buses" aria-hidden="true">${routes
    .map(
      r =>
        `<span class="bus ph"><span class="who"><span class="route s4">${esc(disp(nameFor(lang, r.name, r.nameEn), r.id))}</span></span><i class="rd-skeleton rd-eta-skeleton"></i></span>`,
    )
    .join('')}</div><span class="sr-only">${esc(tr(lang, '載入到站時間…', 'Loading arrival times…'))}</span>`;
}
