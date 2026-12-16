// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS, StopTiles, placeholdersHtml, tileOrder } from '../src/features/stop/tiles';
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
    return { cards, repaint, tiles, show, at: (t: number) => (now = t), touch: () => cards.dispatchEvent(new Event('pointerdown')) };
  };

  it('fills times in place in route number order while a source is outstanding, then sorts by soonest once', () => {
    const { cards, show } = setup();
    // Taipei is in, New Taipei still downloading: its rows are cards too (not the 無預估 summary), all in route number order.
    const partial = result({ sourcePending: true });
    expect(show('A|a', partial, [row('308', 1), row('12', null), row('5', null)])).toEqual(['5', '12', '308']);
    expect(cards.hasAttribute('data-arriving')).toBe(true);
    // A repaint of the same answer (the display tick) keeps the order.
    expect(show('A|a', partial, [row('308', 1), row('12', null), row('5', null)])).toEqual(['5', '12', '308']);
    // The first full answer: soonest first, once.
    const full = result();
    expect(show('A|a', full, [row('308', 1), row('12', 3), row('5', 2)])).toEqual(['308', '5', '12']);
    expect(cards.hasAttribute('data-arriving')).toBe(false);
    // Repainted with the same answer as the countdown runs: nothing moves.
    expect(show('A|a', full, [row('308', 4), row('12', 3), row('5', 2)])).toEqual(['308', '5', '12']);
  });

  it('sorts again only on a new answer, never within HOLD_MS of a touch: the sort waits and repaints then', () => {
    vi.useFakeTimers();
    try {
      const { show, touch, at, repaint } = setup();
      const first = result();
      expect(show('A|a', first, [row('1', 5), row('2', 3)])).toEqual(['2', '1']);
      // The countdown moves 1 ahead of 2; with no new answer nothing moves.
      expect(show('A|a', first, [row('1', 1), row('2', 3)])).toEqual(['2', '1']);
      // A refresh brings a new answer, away from any touch: sorted.
      expect(show('A|a', result(), [row('1', 1), row('2', 3)])).toEqual(['1', '2']);
      // A finger comes down, and a new answer lands 100 ms later: held, and painted again once the hold is over.
      at(20_000);
      touch();
      at(20_100);
      const next = result();
      expect(show('A|a', next, [row('1', 4), row('2', 2)])).toEqual(['1', '2']);
      expect(repaint).not.toHaveBeenCalled();
      vi.advanceTimersByTime(HOLD_MS - 100);
      expect(repaint).toHaveBeenCalledTimes(1);
      at(20_000 + HOLD_MS);
      expect(show('A|a', next, [row('1', 4), row('2', 2)])).toEqual(['2', '1']);
      // Another side starts over in route number order while its sources arrive.
      expect(show('A|b', result({ intercityPending: true }), [row('9', 1), row('10', 0.5)])).toEqual(['9', '10']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('placeholdersHtml (features/stop/tiles)', () => {
  it("shows the side's known routes in route number order with a shimmer for the time, and says it is loading", () => {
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
    expect([...zh.matchAll(/class="route s4">([^<]*)</g)].map(m => m[1])).toEqual(['12', '307', '紅5']);
    expect(zh.match(/rd-skeleton/g)).toHaveLength(3);
    expect(zh).toContain('aria-hidden="true"');
    expect(zh).toContain('<span class="sr-only">載入到站時間…</span>');
    const en = placeholdersHtml(index, 'L', 'en');
    expect(en).toContain('>R5<');
    expect(en).toContain('Loading arrival times…');
    expect(placeholdersHtml(index, 'nowhere', 'en')).toContain('<div class="buses" aria-hidden="true"></div>');
  });
});
