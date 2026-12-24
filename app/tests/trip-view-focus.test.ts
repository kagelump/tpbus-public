// @vitest-environment happy-dom
// features/trip/view, for a keyboard or a screen reader on a route's number: focus stays on it while the trip moves on, and comes back
// to it from the route it opened.
import { describe, expect, it, vi } from 'vitest';
import { TripSheetView } from '../src/features/trip/view';
import type { RouteAt, TripView } from '../src/features/trip/model';

const riding = (occurrence: number): TripView =>
  ({
    place: 'D',
    arrive: '~10:40',
    steps: [],
    now: {
      kind: 'ride',
      badge: { label: '20', main: true, open: { routeId: 'tpe:R1', direction: 0, occurrence, aboard: true } },
      stops: `${9 - occurrence} stops`,
      minutes: '5 min',
      spoken: '',
      getOff: 'C',
      title: null,
      strip: [],
      next: { kind: 'bus', label: '307', open: { routeId: 'tpe:R2', direction: 1, occurrence: 4 } },
    },
  }) as unknown as TripView;

describe('the route numbers of a started trip', () => {
  it('keep focus as the next stop moves on, and take it back after the route page', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="s"></div><div id="p"></div>';
    const opened: RouteAt[] = [];
    const view = new TripSheetView(document.getElementById('s')!, document.getElementById('p')!, {
      end() {},
      openRoute: r => void opened.push(r),
    });
    view.render(riding(4), 'en');
    const own = () => document.querySelector<HTMLElement>('.tp-badge.is-main')!;
    const next = () => document.querySelector<HTMLElement>('.tp-badge.is-small')!;
    own().focus();
    view.render(riding(5), 'en');
    expect(document.activeElement).toBe(own());
    next().focus();
    view.render(riding(6), 'en');
    expect(document.activeElement).toBe(next());
    expect(next().getAttribute('aria-label')).toBe('Then change to 307');
    expect(document.getElementById(own().getAttribute('aria-describedby')!)!.textContent).toBe('Open the route');

    own().click();
    expect(opened).toEqual([{ routeId: 'tpe:R1', direction: 0, occurrence: 6, aboard: true }]);
    view.away(riding(6), 'en', true);
    vi.runAllTimers();
    expect(document.activeElement?.closest('#p')).not.toBeNull();
    view.hidden = false;
    view.render(riding(7), 'en');
    vi.runAllTimers();
    expect(document.activeElement).toBe(own());
    vi.useRealTimers();
  });
});
