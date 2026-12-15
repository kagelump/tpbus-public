// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RouteListController, type RouteListDeps } from '../src/features/route/list';
import { FRAME_MS, VirtualClock } from '../src/sim/virtual-clock';

// happy-dom has no layout. A list LIST_TOP px from the top, `height` tall, of ROWS rows ROW_H tall each: the list's box, every row's box
// (moved by the list's scrollTop), scrollHeight and a scrollTop clamped like a browser's. An element is drawn unless it or an ancestor
// carries `hidden` (or the list has no height, as at peek).
const LIST_TOP = 100,
  ROW_H = 50,
  ROWS = 40;
let height = 300;
const rect = (top: number, h: number) =>
  ({ top, bottom: top + h, height: h, left: 0, right: 390, width: 390, x: 0, y: top, toJSON() {} }) as DOMRect;
const originalRects = HTMLElement.prototype.getClientRects;
const originalBox = HTMLElement.prototype.getBoundingClientRect;

function layout() {
  const list = document.querySelector<HTMLElement>('.rd-stops')!;
  let top = 0;
  Object.defineProperties(list, {
    clientHeight: { configurable: true, get: () => height },
    scrollHeight: { configurable: true, get: () => ROWS * ROW_H },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (v: number) => (top = Math.max(0, Math.min(ROWS * ROW_H - height, v))),
    },
  });
  list.scrollTo = ((o: ScrollToOptions) => {
    list.scrollTop = o.top ?? list.scrollTop;
    scrolls.push(o);
  }) as typeof list.scrollTo;
}
let scrolls: ScrollToOptions[] = [];
beforeEach(() => {
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    const drawn = !this.closest('[hidden]') && (!this.closest('.rd-stops') || height > 0);
    return { length: drawn ? 1 : 0 } as DOMRectList;
  };
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const list = document.querySelector<HTMLElement>('.rd-stops')!;
    if (this === list) return rect(LIST_TOP, height);
    if (this.matches('.rd-stop')) return rect(LIST_TOP + Number(this.dataset.occurrence) * ROW_H - list.scrollTop, ROW_H);
    return rect(20, 40);
  };
  document.body.innerHTML = `<div id="route-sheet"><div class="rd-panel"><div class="rd-head">
      <button class="rd-back" data-focus-key="back">‹</button><h2 id="rd-title" tabindex="-1">299</h2></div>
      <ol class="rd-stops">${Array.from({ length: ROWS }, (_, i) => `<li><button class="rd-stop" data-occurrence="${i}" data-focus-key="stop:${i}">${i}</button></li>`).join('')}</ol>
    </div></div>`;
  height = 300;
  scrolls = [];
  layout();
});
afterEach(() => {
  HTMLElement.prototype.getClientRects = originalRects;
  HTMLElement.prototype.getBoundingClientRect = originalBox;
});

function setup() {
  const clock = new VirtualClock();
  const s = {
    peek: false,
    epoch: 1,
    mounted: 'tpe:R1' as string | null,
    nav: 'tpe:R1' as string | null,
    settling: false,
    dragging: false,
    saved: [] as number[],
    programmatic: 0,
  };
  const deps: RouteListDeps = {
    scope: () => document.getElementById('route-sheet')!,
    peek: () => s.peek,
    epoch: () => s.epoch,
    mountedRoute: () => s.mounted,
    navRoute: () => s.nav,
    listScrolled: top => s.saved.push(top),
    noteProgrammaticScroll: () => s.programmatic++,
    settling: () => s.settling,
    dragging: () => s.dragging,
    scheduler: clock,
  };
  const ctl = new RouteListController(deps);
  const list = () => document.querySelector<HTMLElement>('.rd-stops')!;
  const row = (o: number) => document.querySelector<HTMLElement>(`.rd-stop[data-occurrence="${o}"]`)!;
  return { ctl, clock, s, list, row };
}
/** Where a row is in the list's box. */
const offset = (list: HTMLElement, o: number) => o * ROW_H - list.scrollTop;

describe('RouteListController: reading the list', () => {
  it('reads a live offset only from a list with a layout box (a peek list reports none)', () => {
    const t = setup();
    t.list().scrollTop = 120;
    expect(t.ctl.liveScroll()).toBe(120);
    height = 0;
    expect(t.ctl.liveScroll()).toBeUndefined();
  });

  it('writes a programmatic offset to the frame at once and marks the top', () => {
    const t = setup();
    t.ctl.syncScroll(0);
    expect(t.list().hasAttribute('data-at-top')).toBe(true);
    t.ctl.syncScroll(80);
    expect(t.list().hasAttribute('data-at-top')).toBe(false);
    expect(t.s.saved).toEqual([0, 80]);
    t.s.nav = null; // not a route any more: nothing is written
    t.ctl.syncScroll(10);
    expect(t.s.saved).toEqual([0, 80]);
  });

  it('brings an occurrence into the list, near the top, and saves the offset', () => {
    const t = setup();
    t.ctl.scrollOccurrenceIntoView(20);
    const at = offset(t.list(), 20);
    expect(at).toBe(Math.min(64, Math.round(height * 0.2))); // 60 px from the top of a 300 px list
    expect(t.s.saved.at(-1)).toBe(t.list().scrollTop);
    expect(t.s.programmatic).toBe(1);
    // Already in view: no scroll, the offset is still saved.
    t.ctl.scrollOccurrenceIntoView(21);
    expect(t.s.programmatic).toBe(1);
    expect(t.s.saved).toHaveLength(2);
  });
});

describe('RouteListController: the parked entry reveal', () => {
  it('waits at peek, counting each look, and reveals your stop once the sheet is raised', () => {
    const t = setup();
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: 25, frameScrollTop: 0 };
    t.s.peek = true;
    t.ctl.revealPendingEntry();
    t.ctl.revealPendingEntry();
    expect(t.ctl.revealTicks).toBe(2);
    expect(t.ctl.entryReveal).not.toBeNull();
    t.s.peek = false;
    t.ctl.revealPendingEntry();
    expect(t.ctl.entryReveal).toBeNull();
    expect(offset(t.list(), 25)).toBe(60);
  });

  it('is dropped for another navigation or route, and gives way to the person’s own scroll', () => {
    const t = setup();
    t.ctl.entryReveal = { epoch: 0, routeId: 'tpe:R1', occurrence: 25, frameScrollTop: 0 };
    t.ctl.revealPendingEntry();
    expect(t.ctl.entryReveal).toBeNull();
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R2', occurrence: 25, frameScrollTop: 0 };
    t.ctl.revealPendingEntry();
    expect(t.ctl.entryReveal).toBeNull();
    t.list().scrollTop = 200;
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: 25, frameScrollTop: 0 };
    t.ctl.revealPendingEntry();
    expect(t.ctl.entryReveal).toBeNull();
    expect(t.list().scrollTop).toBe(200); // the person scrolled: their offset wins
    // With no occurrence, the frame's offset is put back.
    t.list().scrollTop = 101;
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: null, frameScrollTop: 100 };
    t.ctl.revealPendingEntry();
    expect(t.list().scrollTop).toBe(100);
  });

  it('a list with no height yet is tried once more on the next frame, then dropped', () => {
    const t = setup();
    height = 0;
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: 25, frameScrollTop: 0 };
    t.ctl.revealPendingEntry();
    expect(t.ctl.entryReveal).not.toBeNull();
    t.clock.advance(FRAME_MS);
    expect(t.ctl.entryReveal).toBeNull();
    expect(t.ctl.revealTicks).toBe(2);
    // Laid out by the next frame: revealed then.
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: 25, frameScrollTop: 0 };
    t.ctl.revealPendingEntry();
    height = 300;
    t.clock.advance(FRAME_MS);
    expect(offset(t.list(), 25)).toBe(60);
  });
});

describe('RouteListController: the restore at expand', () => {
  it('restores the saved offset and the row’s focus once the sheet is raised', () => {
    const t = setup();
    t.ctl.restoreAtExpand = { epoch: 1, routeId: 'tpe:R1', key: 'stop:12', scrollTop: 500 };
    t.s.peek = true;
    t.ctl.restorePendingAtExpand();
    expect(t.ctl.restoreTicks).toBe(1);
    t.s.peek = false;
    t.ctl.restorePendingAtExpand();
    expect(t.list().scrollTop).toBe(500);
    expect(t.s.saved.at(-1)).toBe(500);
    expect(document.activeElement).toBe(t.row(12));
    expect(t.ctl.restoreAtExpand).toBeNull();
  });

  it('clamps the offset, and focuses the heading when the saved row is out of view', () => {
    const t = setup();
    t.ctl.restoreAtExpand = { epoch: 1, routeId: 'tpe:R1', key: 'stop:2', scrollTop: 99_999 };
    t.ctl.restorePendingAtExpand();
    expect(t.list().scrollTop).toBe(ROWS * ROW_H - height);
    expect(document.activeElement?.id).toBe('rd-title');
  });
});

describe('RouteListController: a marker’s reveal', () => {
  it('waits for a settled, undragged, raised sheet, then puts the row in the top third', () => {
    const t = setup();
    t.ctl.markerReveal = { occurrence: 30, behavior: 'auto' } as RouteListController['markerReveal'];
    for (const k of ['settling', 'dragging', 'peek'] as const) {
      t.s[k] = true;
      t.ctl.revealMarker();
      expect(t.ctl.markerReveal).toBeDefined();
      t.s[k] = false;
    }
    t.ctl.revealMarker();
    expect(t.ctl.markerReveal).toBeUndefined();
    expect(offset(t.list(), 30)).toBe(100); // a third of 300 px
    expect(t.s.saved.at(-1)).toBe(t.list().scrollTop);
  });

  it('a smooth reveal is stopped where it is by a touch; cancelling drops all parked work', () => {
    const t = setup();
    t.ctl.markerReveal = { occurrence: 30, behavior: 'smooth' } as RouteListController['markerReveal'];
    t.ctl.revealMarker();
    t.ctl.stopMarkerScroll();
    expect(scrolls.at(-1)).toEqual({ top: t.list().scrollTop, behavior: 'auto' });
    t.ctl.stopMarkerScroll(); // only once
    expect(scrolls).toHaveLength(2);
    t.ctl.entryReveal = { epoch: 1, routeId: 'tpe:R1', occurrence: 1, frameScrollTop: 0 };
    t.ctl.restoreAtExpand = { epoch: 1, routeId: 'tpe:R1', key: null, scrollTop: 0 };
    t.ctl.markerReveal = { occurrence: 3, behavior: 'auto' } as RouteListController['markerReveal'];
    t.ctl.pendingFocus = { routeId: 'tpe:R1', key: 'stop:3', fallbackKey: 'back', epoch: 1 };
    t.ctl.cancelPending();
    expect([t.ctl.entryReveal, t.ctl.restoreAtExpand, t.ctl.markerReveal]).toEqual([null, null, undefined]);
    expect(t.ctl.pendingFocus).not.toBeNull();
    t.ctl.cancelPending(true);
    expect(t.ctl.pendingFocus).toBeNull();
  });
});

describe('RouteListController: focus across detents', () => {
  it('a settled detent brings a clipped focused row back into the list, or moves focus to Back when it cannot fit', () => {
    const t = setup();
    t.row(20).focus();
    t.ctl.ensureSettledRowFocus();
    expect(offset(t.list(), 20)).toBe(60);
    expect(document.activeElement).toBe(t.row(20));
    height = 40; // shorter than a row
    t.list().scrollTop = 0;
    t.ctl.ensureSettledRowFocus();
    expect(document.activeElement?.className).toBe('rd-back');
  });

  it('lowering to peek moves a clipped row’s focus to Back and remembers it; the settled raise gives it back', () => {
    const t = setup();
    t.row(25).focus();
    t.s.peek = true;
    t.ctl.peekChanged(true, t.row(25));
    expect(document.activeElement?.className).toBe('rd-back');
    expect(t.ctl.pendingFocus).toEqual({ routeId: 'tpe:R1', key: 'stop:25', fallbackKey: 'back', epoch: 1 });
    t.s.peek = false;
    t.ctl.peekChanged(false, null); // focus is on Back, not lost: it stays
    expect(document.activeElement?.className).toBe('rd-back');
    t.ctl.settled(false);
    expect(t.ctl.pendingFocus).toBeNull();
    expect(document.activeElement?.className).toBe('rd-back'); // two frames later (a frame boundary may fall just short of 2×)
    t.clock.advance(3 * FRAME_MS);
    expect(document.activeElement).toBe(t.row(25));
    expect(offset(t.list(), 25)).toBe(60);
  });

  it('a row still in view at peek keeps focus; a raise with focus lost to the body moves it to Back', () => {
    const t = setup();
    t.row(1).focus();
    t.ctl.peekChanged(true, t.row(1));
    expect(document.activeElement).toBe(t.row(1));
    expect(t.ctl.pendingFocus).toBeNull();
    (document.activeElement as HTMLElement).blur();
    t.ctl.peekChanged(false, null);
    expect(document.activeElement?.className).toBe('rd-back');
  });

  it('a lost-focus fallback to Back is marked for this navigation only, so a fresh entry can still focus its heading', () => {
    const t = setup();
    (document.activeElement as HTMLElement | null)?.blur();
    t.ctl.peekChanged(false, null);
    const back = document.activeElement;
    expect((back as HTMLElement).className).toBe('rd-back');
    expect(t.ctl.isLostFallback(1, back)).toBe(true);
    expect(t.ctl.isLostFallback(2, back)).toBe(false); // another navigation
    expect(t.ctl.isLostFallback(1, t.row(3))).toBe(false); // another control
  });

  it('the focus given back is dropped after another navigation, or if the person moved focus meanwhile', () => {
    const t = setup();
    t.ctl.pendingFocus = { routeId: 'tpe:R1', key: 'stop:25', fallbackKey: 'back', epoch: 0 };
    t.ctl.settled(false);
    t.clock.advance(3 * FRAME_MS);
    expect(document.activeElement).not.toBe(t.row(25));
    t.row(3).focus();
    t.ctl.pendingFocus = { routeId: 'tpe:R1', key: 'stop:25', fallbackKey: 'back', epoch: 1 };
    t.ctl.settled(false);
    t.clock.advance(3 * FRAME_MS);
    expect(document.activeElement).toBe(t.row(3));
  });

  it('Back’s restore, or a marker’s reveal, skips the settled focus check once; a moving camera skips it too', () => {
    const t = setup();
    t.row(20).focus();
    t.ctl.suppressEnsureOnce = true;
    t.ctl.settled(false);
    expect(t.list().scrollTop).toBe(0);
    expect(t.ctl.suppressEnsureOnce).toBe(false);
    t.ctl.settled(true);
    expect(t.list().scrollTop).toBe(0);
    t.ctl.settled(false);
    expect(offset(t.list(), 20)).toBe(60);
  });
});
