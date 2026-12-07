import { describe, expect, it } from 'vitest';
import { routeGestureOwner, routeSync } from '../src/core/route-sync';
import type { CameraSnapshot, RouteFrame } from '../src/core/navigation';

const camera: CameraSnapshot = { center: [121.5, 25], zoom: 15, pitch: 0, bearing: 0 };
const manual: CameraSnapshot = { center: [121.48, 25.01], zoom: 16, pitch: 0, bearing: 30 };
const route: RouteFrame = {
  kind: 'route',
  routeId: '226',
  direction: 0,
  origin: { kind: 'map', camera },
  contextLocationId: 'context',
  selectedOccurrence: null,
  follow: 'auto',
  detent: 'half',
  listScrollTop: 0,
  camera,
};
const visit = (occurrence: number, locationId: string | null = 'stop') => ({ occurrence, locationId, stopId: `stop:${occurrence}` });

describe('route sync', () => {
  it.each(['entry', 'reframe'] as const)('%s restores auto and requests the entry frame', kind => {
    const state = {
      ...route,
      camera: manual,
      follow: 'user' as const,
      selectedOccurrence: 4,
      selectedFocus: true,
      selectedCamera: true,
      wholeRouteFrame: true,
    };
    const result = routeSync(state, { kind });
    expect(result.cameraCmd?.kind).toBe('entry');
    expect(result.state).toMatchObject({
      follow: 'auto',
      selectedOccurrence: 4,
      selectedFocus: false,
      selectedCamera: false,
      wholeRouteFrame: false,
    });
    expect(state.follow).toBe('user');
  });

  it('resets selection, scroll and manual follow for a direction switch', () => {
    const state = {
      ...route,
      camera: manual,
      follow: 'user' as const,
      selectedOccurrence: 4,
      selectedStopId: 'old',
      selectedExpanded: true,
      selectedFocus: true,
      selectedCamera: true,
      wholeRouteFrame: true,
      listScrollTop: 160,
      focusKey: 'rd:stop:old:4',
    };
    expect(routeSync(state, { kind: 'direction' })).toMatchObject({
      state: {
        follow: 'auto',
        selectedOccurrence: null,
        selectedStopId: null,
        selectedExpanded: false,
        selectedFocus: false,
        selectedCamera: false,
        wholeRouteFrame: false,
        listScrollTop: 0,
        focusKey: undefined,
        contextLocationId: 'context',
      },
      cameraCmd: { kind: 'entry' },
    });
  });

  it('cancels a running fit at contact without taking ownership, then locks follow on actual movement', () => {
    expect(routeSync(route, { kind: 'contact', camera: manual, cameraMoving: false })).toEqual({ state: route });
    const contact = routeSync(route, { kind: 'contact', camera: manual, cameraMoving: true });
    expect(contact.cameraCmd?.kind).toBe('cancel');
    expect(contact.state).toMatchObject({ camera: manual, follow: 'auto' });
    const pan = routeSync(contact.state, { kind: 'map-move', camera: manual, cameraMoving: false });
    expect(pan.state).toMatchObject({ camera: manual, follow: 'user' });
    expect(pan.cameraCmd).toBeUndefined();
    expect(routeSync(route, { kind: 'map-move', camera: manual, cameraMoving: true }).cameraCmd?.kind).toBe('cancel');
  });

  it('only refits a new detent in auto with no competing input', () => {
    const settle = { kind: 'detent', detent: 'full', inputActive: false } as const;
    expect(routeSync(route, settle)).toMatchObject({ state: { detent: 'full' }, cameraCmd: { kind: 'current' } });
    expect(routeSync(route, { ...settle, detent: 'half' }).cameraCmd).toBeUndefined();
    expect(routeSync(route, { ...settle, inputActive: true }).cameraCmd).toBeUndefined();
    expect(routeSync({ ...route, follow: 'user' }, settle).cameraCmd).toBeUndefined();
    expect(routeSync({ ...route, follow: 'user' }, { kind: 'layout', inputActive: false }).cameraCmd).toBeUndefined();
  });

  it('selects and expands a row, requests camera only outside the visible band and preserves manual follow', () => {
    const user = { ...route, follow: 'user' as const, camera: manual };
    const input = { kind: 'row', stop: visit(3), camera: manual, offscreen: false, listScrollTop: 90 } as const;
    const visible = routeSync(user, input);
    expect(visible.cameraCmd).toBeUndefined();
    expect(visible.state).toMatchObject({
      selectedOccurrence: 3,
      selectedStopId: 'stop:3',
      selectedExpanded: true,
      selectedFocus: true,
      camera: manual,
      follow: 'user',
      listScrollTop: 90,
    });
    expect(routeSync(user, { ...input, offscreen: true })).toMatchObject({
      state: { follow: 'user' },
      cameraCmd: { kind: 'selected', occurrence: 3 },
    });
    expect(routeSync(visible.state, input).state.selectedExpanded).toBe(false);
  });

  it('scroll and refresh keep the user camera and issue no camera command', () => {
    const state = {
      ...route,
      follow: 'user' as const,
      camera: manual,
      selectedOccurrence: 10,
      selectedStopId: 'stop:10',
      selectedExpanded: true,
    };
    const scroll = routeSync(state, { kind: 'list-scroll', top: 143 });
    expect(scroll).toEqual({ state: { ...state, listScrollTop: 143 } });
    const refreshed = routeSync(scroll.state, { kind: 'refresh', stops: [visit(9), visit(10)], listScrollTop: 145 });
    expect(refreshed).toEqual({ state: { ...state, listScrollTop: 145 } });
    expect(routeSync(refreshed.state, { kind: 'refresh', stops: [visit(9)], listScrollTop: 145 }).state).toMatchObject({
      selectedOccurrence: null,
      selectedExpanded: false,
      follow: 'user',
      camera: manual,
    });
  });

  it('marker selects the next repeated occurrence, lowers full to half, and scrolls without moving the map', () => {
    const full = { ...route, detent: 'full' as const, selectedFocus: true, selectedCamera: true };
    const tap = {
      kind: 'marker',
      stop: visit(2),
      stops: [visit(2), visit(5, 'other'), visit(10), visit(6)],
      context: 5,
      reduced: false,
    } as const;
    const result = routeSync(full, tap);
    expect(result.cameraCmd).toBeUndefined();
    expect(result.state).toMatchObject({
      selectedOccurrence: 6,
      selectedStopId: 'stop:6',
      selectedExpanded: true,
      detent: 'half',
      follow: 'auto',
      camera,
      selectedFocus: false,
    });
    expect(result.scrollCmd).toEqual({ occurrence: 6, behavior: 'smooth' });
    for (const context of [null, 10, 11]) {
      expect(routeSync(full, { ...tap, context, reduced: true }).scrollCmd).toEqual({ occurrence: 2, behavior: 'auto' });
    }
    expect(routeSync(full, { ...tap, stop: visit(5, 'other') }).state.selectedOccurrence).toBe(5);
  });

  it('at peek marker selection updates only the pinned selection', () => {
    const peek = { ...route, detent: 'peek' as const, listScrollTop: 37 };
    const result = routeSync(peek, { kind: 'marker', stop: visit(4), stops: [visit(4)], context: 2, reduced: true });
    expect(result.scrollCmd).toBeUndefined();
    expect(result.cameraCmd).toBeUndefined();
    expect(result.state).toMatchObject({ detent: 'peek', selectedOccurrence: 4, selectedExpanded: true, listScrollTop: 37 });
  });

  it('peek marker selection retains an occurrence reveal for the next expansion, cancelled by a list scroll', () => {
    const peek = { ...route, detent: 'peek' as const, listScrollTop: 1500 };
    const tap = { kind: 'marker', stop: visit(7), stops: [visit(3), visit(7), visit(9)], context: 3, reduced: true } as const;
    const held = routeSync(peek, tap);
    expect(held.scrollCmd).toBeUndefined(); // peek keeps the hidden list still
    expect(held.state).toMatchObject({
      detent: 'peek',
      selectedOccurrence: 7,
      listScrollTop: 1500,
      pendingReveal: { occurrence: 7, behavior: 'auto' },
    });
    // The retained reveal survives the transition itself and waits for the settled half/full reveal hook.
    const expanded = routeSync(held.state, { kind: 'detent', detent: 'half', inputActive: false });
    expect(expanded.scrollCmd).toBeUndefined();
    expect(expanded.state.pendingReveal).toEqual({ occurrence: 7, behavior: 'auto' });
    // A newer peek tap supersedes the retained occurrence; a direct tap scrolls and holds nothing back.
    expect(routeSync(held.state, { ...tap, stop: visit(9), context: 7 }).state.pendingReveal).toEqual({ occurrence: 9, behavior: 'auto' });
    const direct = routeSync({ ...route, pendingReveal: { occurrence: 7, behavior: 'auto' } }, tap);
    expect(direct.scrollCmd).toEqual({ occurrence: 7, behavior: 'auto' });
    expect(direct.state.pendingReveal).toBeUndefined();
    // A manual list scroll before the expansion cancels the reveal.
    const scrolled = routeSync(held.state, { kind: 'list-scroll', top: 1200 });
    expect(scrolled).toEqual({ state: { ...held.state, listScrollTop: 1200, pendingReveal: undefined } });
    expect(routeSync(scrolled.state, { kind: 'detent', detent: 'half', inputActive: false }).state.pendingReveal).toBeUndefined();
    // A row selection supersedes the retained reveal; a direction swap invalidates it.
    expect(
      routeSync(held.state, { kind: 'row', stop: visit(3), camera, offscreen: false, listScrollTop: 200 }).state.pendingReveal,
    ).toBeUndefined();
    expect(routeSync(held.state, { kind: 'direction' }).state.pendingReveal).toBeUndefined();
  });

  it('offers an explicit Open stop action without leaving route mode, and cancels motion before Back', () => {
    expect(routeSync(route, { kind: 'place', placeId: 'unserved' })).toEqual({ state: route, placePrompt: 'unserved' });
    expect(routeSync(route, { kind: 'back' })).toEqual({ state: route, cameraCmd: { kind: 'cancel' } });
  });
});

describe('recenter on the next bus', () => {
  it('takes the camera back from the user, a selected row or a whole-route frame', () => {
    const state = {
      ...route,
      follow: 'user' as const,
      selectedOccurrence: 4,
      selectedFocus: true,
      selectedCamera: true,
      wholeRouteFrame: true,
    };
    expect(routeSync(state, { kind: 'next-bus' }).state).toMatchObject({
      follow: 'auto',
      cameraIntent: 'arrival',
      selectedOccurrence: 4,
      selectedFocus: false,
      selectedCamera: false,
      wholeRouteFrame: false,
    });
  });
});

describe('route drag ownership', () => {
  const list = { from: 'list', mapActive: false, detent: 'full', scrollTop: 0, dx: 0, dy: 30 } as const;
  it.each([
    [{ ...list, from: 'map' as const }, 'map'],
    [{ ...list, from: 'sheet' as const, mapActive: true }, 'map'],
    [{ ...list, from: 'sheet' as const, scrollTop: 50, dy: -30 }, 'sheet'],
    [{ ...list, scrollTop: 50 }, 'list'],
    [{ ...list, dy: -30 }, 'list'],
    [list, 'sheet'],
    [{ ...list, detent: 'half' as const, scrollTop: 50 }, 'sheet'],
    [{ ...list, detent: 'peek' as const, dy: -30 }, 'sheet'],
    [{ ...list, from: 'sheet' as const, dx: 30, dy: 4 }, 'none'],
    [{ ...list, dx: 30, dy: 4 }, 'none'],
    [{ ...list, dx: 2, dy: 2 }, 'pending'],
    [{ ...list, dy: 8 }, 'pending'],
  ] as const)('%j is owned by %s', (input, owner) => {
    expect(routeGestureOwner(input)).toBe(owner);
  });
});
