// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { AWAY_MS, HOLD_MS, READ_MS, StopTiles, placeholdersHtml, tileOrder } from '../src/features/stop/tiles';
import type { PresentRow, Presentation } from '../src/core/present';
import type { Arrival, ArrivalsResult, Route, RouteVisit } from '../src/core/types';

const row = (route: string, minutes: number | null): PresentRow => ({
  arrival: { routeId: `tpe:${route}`, routeName: route, locationId: 'L', direction: 0, stopId: `S${route}` } as Arrival,
  label:
    minutes === null
      ? { kind: 'status', text: '未確認', sortKey: 5e8, tier: 'high' }
      : { kind: 'minutes', text: `${minutes} 分`, sortKey: minutes * 60, tier: 'high' },
});
const presentation = (rows: PresentRow[]): Presentation => ({
  timed: rows.filter(r => r.label.kind === 'minutes'),
  statuses: rows.filter(r => r.label.kind === 'status'),
  recent: [],
  statusGroups: [],
  emptyText: null,
  notices: [],
  sourceUpdatedAt: null,
});
const result = (o: Partial<ArrivalsResult> = {}): ArrivalsResult => ({
  provider: 't',
  simulated: false,
  arrivals: [],
  sourceUpdatedAt: 0,
  fetchedAt: 0,
  ...o,
});
const names = (rows: PresentRow[]) => rows.map(r => r.arrival.routeName);
/** The strip's own order (ui/cards): the timed rows soonest first, statuses left out while there are timed ones. */
const strip = (p: Presentation) => [...p.timed].sort((a, b) => a.label.sortKey - b.label.sortKey);

describe('tileOrder (features/stop/tiles)', () => {
  it('keeps route number order while sources arrive, sorts by soonest when asked, and otherwise keeps what was shown', () => {
    expect(tileOrder(null, ['b', 'a'], ['a', 'b'], 'arriving')).toEqual(['a', 'b']);
    expect(tileOrder(['a', 'b'], ['b', 'a'], ['a', 'b'], 'sort')).toEqual(['b', 'a']);
    // Kept: a card that went leaves, a new one comes after the rest, in soonest order.
    expect(tileOrder(['a', 'b', 'c'], ['d', 'c', 'a', 'e'], [], 'keep')).toEqual(['a', 'c', 'd', 'e']);
    expect(tileOrder(null, ['b', 'a'], [], 'keep')).toEqual(['b', 'a']);
  });
});

describe('StopTiles (features/stop/tiles)', () => {
  const setup = () => {
    let now = 10_000;
    const cards = document.createElement('div');
    const repaint = vi.fn();
    const tiles = new StopTiles(cards, repaint, () => now);
    const show = (side: string, r: ArrivalsResult | null, rows: PresentRow[]) => {
      const p = presentation(rows);
      return names(tiles.order(side, r, p)(strip(p)));
    };
    const press = () => cards.dispatchEvent(new Event('pointerdown'));
    // A tap: down and up at once.
    const touch = () => (press(), document.dispatchEvent(new Event('pointerup')));
    /** ↻, with the answer it brings. */
    const refreshed = (side: string, r: ArrivalsResult, rows: PresentRow[]) => ((tiles.asked = true), show(side, r, rows));
    return { cards, repaint, tiles, show, refreshed, at: (t: number) => (now = t), touch, press };
  };

  it('shows route number order until a time is in, then the soonest first, the routes of a source still outstanding last', () => {
    const { cards, show, at } = setup();
    const waiting = result({ sourcePending: true });
    expect(show('A|a', waiting, [row('308', null), row('12', null), row('5', null)])).toEqual(['5', '12', '308']);
    expect(cards.hasAttribute('data-arriving')).toBe(true);
    // Taipei is in, New Taipei still downloading: its rows are cards too (not the 無預估 summary), after the ones with a time.
    at(15_000);
    const partial = result({ sourcePending: true });
    const rows = [row('307', 4), row('308', 1), row('12', null), row('5', null)];
    expect(show('A|a', partial, rows)).toEqual(['308', '307', '5', '12']);
    // A repaint of the same answer (the display tick) keeps the order.
    expect(show('A|a', partial, rows)).toEqual(['308', '307', '5', '12']);
    // The full answer before the times could be read: soonest first, and what has no time leaves the cards.
    at(15_000 + READ_MS - 1);
    const full = result();
    expect(show('A|a', full, [row('307', 4), row('308', 3), row('12', 1), row('5', null)])).toEqual(['12', '308', '307']);
    expect(cards.hasAttribute('data-arriving')).toBe(false);
    // Repainted with the same answer as the countdown runs: nothing moves.
    expect(show('A|a', full, [row('307', 1), row('308', 3), row('12', 2)])).toEqual(['12', '308', '307']);
  });

  it('sorts again only with an answer, never within HOLD_MS of a touch: the sort waits and repaints then', () => {
    vi.useFakeTimers();
    try {
      const { show, refreshed, touch, at, repaint } = setup();
      const first = result();
      expect(show('A|a', first, [row('1', 5), row('2', 3)])).toEqual(['2', '1']);
      // The countdown moves 1 ahead of 2; with no new answer nothing moves.
      expect(show('A|a', first, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
      // Another answer before the times could be read, away from any touch: sorted.
      expect(show('A|a', result(), [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
      // A finger comes down, and ↻'s answer lands 100 ms later: held, and painted again once the hold is over.
      at(20_000);
      touch();
      at(20_100);
      const next = result();
      expect(refreshed('A|a', next, [row('1', 4), row('2', 2)])).toEqual(['1', '2']);
      expect(repaint).not.toHaveBeenCalled();
      vi.advanceTimersByTime(HOLD_MS - 100);
      expect(repaint).toHaveBeenCalledTimes(1);
      at(20_000 + HOLD_MS);
      expect(show('A|a', next, [row('1', 4), row('2', 2)])).toEqual(['2', '1']);
      // Another side starts over.
      expect(show('A|b', result({ intercityPending: true }), [row('9', 1), row('10', 0.5)])).toEqual(['10', '9']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not take a scroll of the app for a touch: a side opened just after one is sorted on its first answer', () => {
    const { cards, show, tiles, touch, at, repaint } = setup();
    // Closing a scrolled stop sends a scroll event, and opening the next one scrolls it to the top: nobody touched the cards.
    cards.dispatchEvent(new Event('scroll'));
    expect(show('A', result(), [row('307', 9), row('5', 12), row('20', 3)])).toEqual(['20', '307', '5']);
    // A card tapped on the way out holds nothing on the side that opens next, nor does the scroll event after it.
    at(11_000);
    touch();
    tiles.open();
    tiles.reset(); // as the placeholders do, in the same paint
    cards.dispatchEvent(new Event('scroll'));
    expect(show('B', result(), [row('307', 9), row('5', 12), row('20', 3)])).toEqual(['20', '307', '5']);
    expect(repaint).not.toHaveBeenCalled();
    // Once sorted, a scroll alone (a screen reader's sends no touch) holds a new answer.
    at(12_000);
    cards.dispatchEvent(new Event('scroll'));
    at(12_200);
    expect(show('B', result({ fetchedAt: 1 }), [row('307', 1), row('5', 12), row('20', 3)])).toEqual(['20', '307', '5']);
    tiles.reset(); // drops the held sort's timer
  });

  it("holds the first sort of a side for the person's own wheel and the scrolling after it", () => {
    const { cards, show, tiles, at } = setup();
    tiles.open();
    cards.dispatchEvent(new Event('wheel'));
    at(10_200);
    cards.dispatchEvent(new Event('scroll'));
    at(10_400);
    expect(show('A', result(), [row('307', 9), row('5', 12), row('20', 3)])).toEqual(['5', '20', '307']);
    tiles.reset();
  });

  it('holds a sort while a finger stays on the cards or they scroll, and for HOLD_MS after', () => {
    vi.useFakeTimers();
    try {
      const { cards, show, refreshed, press, at, repaint } = setup();
      expect(show('A|a', result(), [row('1', 5), row('2', 3)])).toEqual(['2', '1']);
      // Down at 20 000 and still down a second later: ↻'s answer waits.
      at(20_000);
      press();
      at(21_000);
      const next = result();
      expect(refreshed('A|a', next, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
      // It looks again after HOLD_MS (the repaint), and waits again while the finger stays.
      vi.advanceTimersByTime(HOLD_MS);
      expect(repaint).toHaveBeenCalledTimes(1);
      // Lifted at 21 100, then a scroll at 21 200: still held until 21 200 + HOLD_MS.
      at(21_100);
      document.dispatchEvent(new Event('pointerup'));
      at(21_200);
      cards.dispatchEvent(new Event('scroll'));
      at(21_200 + HOLD_MS - 1);
      expect(show('A|a', next, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
      at(21_200 + HOLD_MS);
      expect(show('A|a', next, [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds a sort while a finger that dragged the cards still rests on them, and lets go though its card is gone', () => {
    const { cards, show, refreshed, press, tiles, at } = setup();
    const card = cards.appendChild(document.createElement('div'));
    const send = (el: Element, type: string, changed: number[], touches: number[]) => {
      const list = (ids: number[]) => ids.map(identifier => ({ identifier }));
      el.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          changedTouches: list(changed),
          touches: list(touches),
          targetTouches: list(touches),
        }),
      );
    };
    show('A|a', result(), [row('1', 5), row('2', 3)]);
    at(20_000);
    press();
    send(card, 'touchstart', [7], [7]);
    document.dispatchEvent(new Event('pointercancel')); // the browser scrolls; the finger stays
    at(21_000);
    const next = result();
    const rows = [row('1', 1), row('2', 3)];
    expect(refreshed('A|a', next, rows)).toEqual(['2', '1']);
    // A second finger comes and goes: the first still holds.
    send(card, 'touchstart', [8], [7, 8]);
    send(card, 'touchend', [8], [7]);
    at(22_000);
    expect(show('A|a', next, rows)).toEqual(['2', '1']);
    card.remove(); // repainted away: its touchend goes nowhere else
    send(card, 'touchend', [7], []);
    at(22_000 + HOLD_MS - 1);
    expect(show('A|a', next, rows)).toEqual(['2', '1']);
    at(22_000 + HOLD_MS);
    expect(show('A|a', next, rows)).toEqual(['1', '2']);
    // Two fingers, one on a card and one on its text: the text's lifts first, and the card's end is still heard.
    const outer = cards.appendChild(document.createElement('div')),
      inner = outer.appendChild(document.createElement('span'));
    const end = (el: Element, id: number, left: number[]) =>
      el.dispatchEvent(
        Object.assign(new Event('touchend', { bubbles: true }), {
          changedTouches: [{ identifier: id }],
          touches: left.map(identifier => ({ identifier })),
          targetTouches: [],
        }),
      );
    send(outer, 'touchstart', [1], [1]);
    send(inner, 'touchstart', [2], [1, 2]);
    end(inner, 2, [1]);
    at(22_500);
    const back = result();
    expect(refreshed('A|a', back, [row('1', 4), row('2', 3)])).toEqual(['1', '2']);
    end(outer, 1, []);
    at(22_500 + HOLD_MS);
    expect(show('A|a', back, [row('1', 4), row('2', 3)])).toEqual(['2', '1']);
    // A press whose pointerup went to a card repainted away: the touch's end lets go of it.
    press();
    send(inner, 'touchstart', [3], [3]);
    outer.remove();
    end(inner, 3, []);
    at(22_900);
    const last = result();
    expect(refreshed('A|a', last, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
    at(22_900 + HOLD_MS);
    expect(show('A|a', last, [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
    // An end that never came holds only until the next touch.
    const other = cards.appendChild(document.createElement('div'));
    send(other, 'touchstart', [9], [9]);
    send(other, 'touchstart', [10], [10]);
    send(other, 'touchend', [10], []);
    at(24_000);
    expect(refreshed('A|a', result(), [row('1', 4), row('2', 3)])).toEqual(['2', '1']);
    tiles.reset();
  });

  it('leaves the cards where they are once times have been up for READ_MS: a late source fills in, in place and after the rest', () => {
    const { show, at } = setup();
    const partial = result({ sourcePending: true });
    expect(show('A|a', partial, [row('308', 9), row('1571', 13), row('12', null)])).toEqual(['308', '1571', '12']);
    // The full answer comes after the times could be read: 1813 is soonest, and goes last; 12 keeps its card without a time.
    at(10_000 + READ_MS);
    const full = result();
    expect(show('A|a', full, [row('308', 9), row('1571', 13), row('12', null), row('1813', 1)])).toEqual(['308', '1571', '12', '1813']);
    // Ten minutes of polls: times change in place.
    at(610_000);
    expect(show('A|a', result(), [row('308', 20), row('1571', 2), row('12', 5), row('1813', 30)])).toEqual(['308', '1571', '12', '1813']);
    // Another side starts over.
    expect(show('A|b', result(), [row('9', 5), row('10', 1)])).toEqual(['10', '9']);
  });

  it('holds a partial answer too: another part read later adds no card before one already shown', () => {
    const { show, at } = setup();
    show('A|a', result({ sourcePending: true }), [row('308', 9), row('20', 3)]);
    at(10_000 + READ_MS);
    expect(show('A|a', result({ intercityPending: true }), [row('308', 9), row('20', 3), row('5', 1)])).toEqual(['20', '308', '5']);
  });

  it('times without an estimate are nothing to read: the first answer with times still sorts, however late', () => {
    const { show, at } = setup();
    expect(show('A|a', result({ sourcePending: true }), [row('308', null), row('12', null)])).toEqual(['12', '308']);
    at(30_000);
    expect(show('A|a', result(), [row('308', 1), row('12', 3)])).toEqual(['308', '12']);
  });

  it('sorts the first times after a return on which all were too old, however late they come', () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, 'visibilityState', 'get');
    try {
      const { show, at } = setup();
      const old = result();
      show('A|a', old, [row('1', 1), row('2', 2), row('3', 3)]);
      for (const s of ['hidden', 'visible'] as const) {
        state.mockReturnValue(s);
        document.dispatchEvent(new Event('visibilitychange'));
        if (s === 'hidden') vi.advanceTimersByTime(600_000);
      }
      at(610_000);
      show('A|a', old, [row('1', null), row('2', null), row('3', null)]);
      at(610_000 + 5 * READ_MS);
      expect(show('A|a', result(), [row('1', 12), row('2', 7), row('3', 1)])).toEqual(['3', '2', '1']);
    } finally {
      state.mockRestore();
      vi.useRealTimers();
    }
  });

  it("sorts with ↻'s answer, once, and reads READ_MS from there", () => {
    const { show, refreshed, at } = setup();
    show('A|a', result(), [row('1', 5), row('2', 3)]);
    at(60_000);
    expect(show('A|a', result(), [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
    expect(refreshed('A|a', result(), [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
    // The rest of its answer a moment later sorts; what comes once it could be read does not.
    at(60_000 + READ_MS - 1);
    expect(show('A|a', result(), [row('1', 4), row('2', 3)])).toEqual(['2', '1']);
    at(60_000 + READ_MS);
    expect(show('A|a', result(), [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
  });

  it('keeps the card of a bus that lost its time in its place after a sort, and takes it out with the next sort', () => {
    const { show, refreshed, at } = setup();
    show('A|a', result(), [row('1', 1), row('2', 3), row('3', null)]);
    at(30_000);
    // 3 was in the summary, not a card: it stays there.
    expect(show('A|a', result(), [row('1', null), row('2', 2), row('3', null)])).toEqual(['1', '2']);
    expect(refreshed('A|a', result(), [row('1', null), row('2', 2), row('3', null)])).toEqual(['2']);
  });

  it('a partial answer to a later poll leaves the cards and the summary as they are', () => {
    const { show, tiles, at } = setup();
    expect(show('A|a', result(), [row('1', 1), row('2', 3), row('7', null)])).toEqual(['1', '2']);
    expect(tiles.held).toBe(false);
    at(60_000);
    expect(show('A|a', result({ sourcePending: true }), [row('1', 5), row('2', 3), row('7', null)])).toEqual(['1', '2']);
    expect(tiles.held).toBe(true);
    expect(show('A|a', result(), [row('1', 5), row('2', 3), row('7', null)])).toEqual(['1', '2']);
  });

  it('sorts as the app comes back after AWAY_MS out of sight, not after a glance away', () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, 'visibilityState', 'get');
    const away = (ms: number) => {
      for (const s of ['hidden', 'visible'] as const) {
        state.mockReturnValue(s);
        document.dispatchEvent(new Event('visibilitychange'));
        if (s === 'hidden') vi.advanceTimersByTime(ms);
      }
    };
    try {
      const { show, at, repaint } = setup();
      const r = result();
      show('A|a', r, [row('1', 5), row('2', 3)]);
      at(60_000);
      away(AWAY_MS - 1);
      expect(repaint).not.toHaveBeenCalled();
      expect(show('A|a', r, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
      away(AWAY_MS);
      expect(repaint).toHaveBeenCalledTimes(1);
      expect(show('A|a', r, [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
      at(60_000 + READ_MS);
      expect(show('A|a', result(), [row('1', 4), row('2', 3)])).toEqual(['1', '2']);
    } finally {
      state.mockRestore();
      vi.useRealTimers();
    }
  });

  it('starts over in route number order when the same side is opened again (no answer between), and drops a held sort', () => {
    vi.useFakeTimers();
    try {
      const { show, refreshed, tiles, touch, at, repaint } = setup();
      expect(show('A|a', result(), [row('308', 1), row('12', 3), row('5', 2)])).toEqual(['308', '5', '12']);
      // A new answer held by a touch, then the stop is closed: the held sort never paints.
      at(20_000);
      touch();
      refreshed('A|a', result(), [row('308', 4), row('12', 3), row('5', 2)]);
      tiles.reset();
      vi.advanceTimersByTime(HOLD_MS);
      expect(repaint).not.toHaveBeenCalled();
      // Opened again: no answer yet (the placeholders), then a partial answer: route number order, not soonest.
      expect(tiles.placeholders({ visitsByLocation: {}, routes: {} }, 'L', 'en', null)).not.toBeNull();
      const partial = result({ sourcePending: true });
      expect(show('A|a', partial, [row('308', null), row('12', null), row('5', null)])).toEqual(['5', '12', '308']);
      // The same through order() alone: a full answer, no answer, then a partial one.
      at(30_000);
      expect(refreshed('A|a', result(), [row('308', 1), row('12', 3), row('5', 2)])).toEqual(['308', '5', '12']);
      show('A|a', null, []);
      expect(show('A|a', result({ sourcePending: true }), [row('308', null), row('12', null), row('5', null)])).toEqual(['5', '12', '308']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the progress line when the whole poll failed, though the answer it keeps was partial', () => {
    const { cards, tiles } = setup();
    const p = presentation([row('1', 2)]);
    tiles.order('A|a', result({ sourcePending: true }), p);
    expect(cards.hasAttribute('data-arriving')).toBe(true);
    tiles.order('A|a', result({ sourcePending: true }), p, 'HTTP 503');
    expect(cards.hasAttribute('data-arriving')).toBe(false);
  });
});

describe('placeholdersHtml (features/stop/tiles)', () => {
  it("shows the side's known route visits in route number order with a shimmer for the time, and says it is loading", () => {
    const route = (id: string, name: string, nameEn?: string) => ({ id, name, nameEn }) as Route;
    const v = (routeId: string, o: Partial<RouteVisit> = {}) => ({
      routeId,
      stopId: routeId,
      direction: 0,
      seq: 0,
      locationId: 'L',
      name: '',
      ...o,
    });
    const index = {
      routes: {
        'tpe:a': route('tpe:a', '307'),
        'tpe:b': route('tpe:b', '12'),
        'tpe:c': route('tpe:c', '紅5', 'R5'),
        'tpe:d': route('tpe:d', '9'),
      },
      visitsByLocation: {
        L: [v('tpe:a'), v('tpe:b'), v('tpe:b', { direction: 1 }), v('tpe:c'), v('tpe:d', { alightOnly: true }), v('tpe:gone')],
      },
    } as never;
    const zh = placeholdersHtml(index, 'L', 'zh-Hant');
    // One for each card an answer can bring (route, direction and stop: 12's two directions are two cards), named as the cards name them.
    expect([...zh.matchAll(/class="route [^"]*">([^<]*)</g)].map(m => m[1])).toEqual(['12', '12', '307', '紅5']);
    expect(zh.match(/rd-skeleton/g)).toHaveLength(4);
    expect(zh).toContain('aria-hidden="true"');
    expect(zh).toContain('<span class="sr-only">載入到站時間…</span>');
    const en = placeholdersHtml(index, 'L', 'en');
    expect(en).toContain('>R5<');
    expect(en).toContain('Loading arrival times…');
    expect(placeholdersHtml(index, 'nowhere', 'en')).toContain('<div class="buses" aria-hidden="true"></div>');
  });
});
