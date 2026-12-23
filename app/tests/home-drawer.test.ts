// @vitest-environment happy-dom
// ui/home-drawer: the zero-state sheet's drag and settle on a real element. Pointer (mouse) drags are driven with synthetic events;
// the sizes and scroller come in through the hooks, so no layout is needed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeDrawer } from '../src/ui/home-drawer';

const SIZES = { peek: 150, main: 480, full: 800 };

let el: HTMLElement, handle: HTMLElement, track: HTMLElement, scroller: HTMLElement, rows: HTMLElement;
let moves: Array<{ h: number; p: number; settled: boolean }>, holds: boolean[];
let drawer: HomeDrawer, bound: ReturnType<HomeDrawer['bind']>;

// happy-dom dispatches by the event's type string, so build the pointer event the module listens for with the fields it reads.
const ptr = (target: EventTarget, type: string, x: number, y: number, extra: { button?: number } = {}) => {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
  Object.assign(e, { clientX: x, clientY: y, button: 0, pointerType: 'mouse', pointerId: 1, ...extra });
  target.dispatchEvent(e);
  return e;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<div id="sheet"><div id="handle"></div><div id="track"><span id="slide"></span></div><div id="scroller"><p id="rows"></p></div></div>';
  el = document.getElementById('sheet')!;
  handle = document.getElementById('handle')!;
  track = document.getElementById('track')!;
  scroller = document.getElementById('scroller')!;
  rows = document.getElementById('rows')!;
  el.hasPointerCapture = () => false;
  el.setPointerCapture = vi.fn();
  moves = [];
  holds = [];
  drawer = new HomeDrawer(el, {
    sizes: () => SIZES,
    scroller: () => scroller,
    onMove: (h, p, settled) => moves.push({ h, p, settled }),
    onHold: h => holds.push(h),
  });
  bound = drawer.bind(handle, () => track);
});
afterEach(() => vi.useRealTimers());

describe('HomeDrawer layout and settle', () => {
  it('starts at peek and lays the sheet out translated down from its full height', () => {
    expect(drawer.detent).toBe(1);
    drawer.layout();
    expect(el.style.height).toBe('800px');
    expect(el.style.transform).toBe('translate3d(0, 650px, 0)'); // full - peek
    expect(moves.at(-1)).toEqual({ h: 150, p: 1, settled: true });
  });

  it('settles without animation straight to the stop', () => {
    drawer.settle(0, false);
    expect(drawer.detent).toBe(0);
    expect(drawer.height()).toBe(480);
    expect(el.style.transform).toBe('translate3d(0, 320px, 0)');
    drawer.settle(-1, false);
    expect(el.style.transform).toBe('translate3d(0, 0px, 0)');
  });

  it('says when a settle of the person’s own to another detent starts, with its height and the spring’s length (0 for a jump)', () => {
    const settles: unknown[][] = [];
    const d = new HomeDrawer(el, {
      sizes: () => SIZES,
      scroller: () => scroller,
      onMove: () => {},
      onHold: () => {},
      onSettle: (...a) => void settles.push(a),
    });
    d.settle(0); // the app's own settle (showing the sheet, Back): the map is the app's to move
    d.cancel();
    d.settle(0, false);
    expect(settles).toEqual([]);
    d.settle(1, true, 0, true);
    expect(settles).toEqual([[1, expect.any(Number), 150]]);
    expect(settles[0]![1]).toBeGreaterThan(0);
    d.cancel(); // no frame ran: still at mid
    d.settle(1, false, 0, true); // the sheet jumps: so does what moves with it
    expect(settles[1]).toEqual([1, 0, 150]);
    d.settle(1, true, 0, true); // already there: nothing moves
    expect(settles).toHaveLength(2);
    // A drag's release is the person's own.
    const b = d.bind(handle, () => track);
    ptr(handle, 'pointerdown', 100, 700);
    ptr(handle, 'pointermove', 100, 400);
    ptr(handle, 'pointerup', 100, 400);
    expect(b.isDragging()).toBe(false);
    expect(settles).toHaveLength(3);
    expect(settles[2]![0]).toBe(0);
  });

  it('animates in frames and reports settled only on the last one', () => {
    let t = 0;
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => {
      setTimeout(() => cb((t += 100)), 0);
      return 1;
    });
    vi.spyOn(performance, 'now').mockReturnValue(0);
    drawer.settle(0);
    expect(drawer.detent).toBe(0); // the target is known at once
    vi.runAllTimers();
    const mid = moves.filter(m => !m.settled);
    expect(mid.length).toBeGreaterThan(0);
    expect(mid.every(m => m.h > 150 && m.h < 480)).toBe(true);
    expect(moves.at(-1)).toEqual({ h: 480, p: 0, settled: true });
    raf.mockRestore();
  });

  it('cancel stops a settle in progress', () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame');
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(7);
    drawer.settle(0);
    drawer.cancel();
    expect(cancel).toHaveBeenCalledWith(7);
  });
});

describe('HomeDrawer pointer drags', () => {
  it('a drag up from the handle follows the finger, holds re-ranking, and settles to the nearest stop', () => {
    drawer.settle(1, false);
    ptr(handle, 'pointerdown', 100, 700);
    expect(holds).toEqual([true]);
    expect(bound.isDragging()).toBe(false); // below the 6 px threshold
    ptr(handle, 'pointermove', 100, 697);
    expect(bound.isDragging()).toBe(false);
    ptr(handle, 'pointermove', 100, 400); // 300 px up: 150 + 300 = 450 high
    expect(bound.isDragging()).toBe(true);
    expect(el.setPointerCapture).toHaveBeenCalled();
    expect(Math.round(drawer.height())).toBe(450);
    ptr(handle, 'pointerup', 100, 400);
    expect(holds).toEqual([true, false]);
    expect(bound.isDragging()).toBe(false);
    expect(drawer.detent).toBe(0); // 450 is nearest the middle stop
  });

  it('never drags above full, and down past peek to nothing (#465)', () => {
    drawer.settle(1, false);
    ptr(handle, 'pointerdown', 100, 700);
    ptr(handle, 'pointermove', 100, 5000); // dragged far down
    expect(drawer.height()).toBe(0);
    expect(drawer.p).toBe(2);
    ptr(handle, 'pointermove', 100, -5000); // and far up
    expect(drawer.height()).toBe(SIZES.full);
    ptr(handle, 'pointerup', 100, -5000);
    expect(drawer.detent).toBe(-1);
  });

  it('a drag from peek most of its height down puts the sheet away; a short one comes back to peek (#465)', () => {
    drawer.settle(1, false);
    ptr(handle, 'pointerdown', 100, 700);
    ptr(handle, 'pointermove', 100, 730); // 30 px: a fifth of peek, short of a flick's quarter
    expect(Math.round(drawer.height())).toBe(120);
    ptr(handle, 'pointerup', 100, 730);
    expect(drawer.detent).toBe(1);

    drawer.settle(1, false);
    ptr(handle, 'pointerdown', 100, 700);
    ptr(handle, 'pointermove', 100, 800); // 100 px: two thirds
    ptr(handle, 'pointerup', 100, 800);
    expect(drawer.detent).toBe(2);
    drawer.settle(2, false);
    expect(drawer.height()).toBe(0);
    expect(el.style.transform).toBe('translate3d(0, 800px, 0)'); // the whole sheet below the bottom edge
  });

  it('a horizontal swipe on the carousel track passes through and does not drag the sheet', () => {
    drawer.settle(0, false);
    const slide = document.getElementById('slide')!;
    ptr(slide, 'pointerdown', 100, 500);
    ptr(slide, 'pointermove', 40, 505);
    expect(bound.isDragging()).toBe(false);
    ptr(slide, 'pointermove', 40, 300); // even a later vertical move stays a pass
    expect(bound.isDragging()).toBe(false);
    expect(drawer.height()).toBe(480);
    ptr(slide, 'pointerup', 40, 300);
    expect(drawer.detent).toBe(0);
  });

  it('scrolls a full-height list natively, but drags the sheet down once the list is at its top', () => {
    drawer.settle(-1, false);
    scroller.scrollTop = 50;
    ptr(rows, 'pointerdown', 100, 300);
    ptr(rows, 'pointermove', 100, 340); // down, but the list can scroll back up first
    expect(bound.isDragging()).toBe(false);
    ptr(rows, 'pointerup', 100, 340);

    scroller.scrollTop = 0;
    ptr(rows, 'pointerdown', 100, 300);
    ptr(rows, 'pointermove', 100, 340);
    expect(bound.isDragging()).toBe(true);
    ptr(rows, 'pointerup', 100, 340);
  });

  it('at full height an upward move on the list scrolls it instead of dragging', () => {
    drawer.settle(-1, false);
    ptr(rows, 'pointerdown', 100, 300);
    ptr(rows, 'pointermove', 100, 250);
    expect(bound.isDragging()).toBe(false);
  });

  it('below full height a list scrolled down yields to its own scroll until it is back at the top', () => {
    drawer.settle(0, false);
    scroller.scrollTop = 30;
    ptr(rows, 'pointerdown', 100, 300);
    ptr(rows, 'pointermove', 100, 340);
    expect(bound.isDragging()).toBe(false);
  });

  it('swallows the click that ends a drag, but not a real tap afterwards', () => {
    drawer.settle(1, false);
    const onClick = vi.fn();
    handle.addEventListener('click', onClick);
    ptr(handle, 'pointerdown', 100, 700);
    ptr(handle, 'pointermove', 100, 500);
    ptr(handle, 'pointerup', 100, 500);
    handle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).not.toHaveBeenCalled();
    vi.runAllTimers(); // the suppression lapses
    handle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a press with no movement is not a drag and leaves the detent alone', () => {
    drawer.settle(0, false);
    ptr(handle, 'pointerdown', 100, 500);
    ptr(handle, 'pointerup', 100, 500);
    expect(holds).toEqual([true, false]);
    expect(drawer.detent).toBe(0);
  });

  it('pointercancel and the returned cancel() drop a drag without settling it', () => {
    drawer.settle(0, false);
    ptr(handle, 'pointerdown', 100, 500);
    ptr(handle, 'pointermove', 100, 450);
    ptr(handle, 'pointercancel', 100, 450);
    expect(bound.isDragging()).toBe(false);
    expect(holds).toEqual([true, false]);

    ptr(handle, 'pointerdown', 100, 500);
    bound.cancel();
    expect(holds).toEqual([true, false, true, false]);
    bound.cancel(); // nothing to drop
    expect(holds).toHaveLength(4);
  });

  it('ignores a non-primary mouse button', () => {
    ptr(handle, 'pointerdown', 100, 500, { button: 2 });
    expect(holds).toEqual([]);
  });

  it('a pointerup outside the sheet still ends the drag', () => {
    ptr(handle, 'pointerdown', 100, 500);
    ptr(handle, 'pointermove', 100, 400);
    ptr(document.body, 'pointerup', 100, 400);
    expect(bound.isDragging()).toBe(false);
    expect(holds.at(-1)).toBe(false);
  });
});

describe('HomeDrawer touch drags', () => {
  const touch = (type: string, y: number, target: EventTarget = handle, n = 1) => {
    const e = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
    e.touches = Array.from({ length: n }, () => ({ clientX: 100, clientY: y }));
    target.dispatchEvent(e);
    return e;
  };

  it('a touch drag moves the sheet, prevents the page scroll, and settles on release', () => {
    drawer.settle(1, false);
    touch('touchstart', 700);
    expect(holds).toEqual([true]);
    const e = touch('touchmove', 400);
    expect(e.defaultPrevented).toBe(true);
    expect(bound.isDragging()).toBe(true);
    touch('touchend', 400, handle, 0);
    expect(bound.isDragging()).toBe(false);
    expect(drawer.detent).toBe(0);
  });

  it('a second finger neither starts nor continues a drag; touchcancel releases the hold', () => {
    touch('touchstart', 700, handle, 2);
    expect(holds).toEqual([]);
    touch('touchstart', 700);
    touch('touchmove', 400, handle, 2);
    expect(bound.isDragging()).toBe(false);
    touch('touchcancel', 400, handle, 0);
    expect(holds).toEqual([true, false]);
  });
});

describe('HomeDrawer touches', () => {
  const touch = (target: EventTarget, type: string, touches: { clientX: number; clientY: number }[]) =>
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches }));
  it('lets go when the finger lifts, once, also when a repaint removed what it touched', () => {
    touch(rows, 'touchstart', [{ clientX: 10, clientY: 10 }]);
    touch(rows, 'touchend', []);
    expect(holds).toEqual([true, false]);
    touch(rows, 'touchstart', [{ clientX: 10, clientY: 10 }]);
    rows.remove();
    touch(rows, 'touchend', []);
    expect(holds).toEqual([true, false, true, false]);
  });
});
