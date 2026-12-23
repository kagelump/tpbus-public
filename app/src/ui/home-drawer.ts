// Drag and settle for the zero-state sheet. It never moves the camera: the sheet only slides over the map, so it is a plain
// element translated down from its full height (no per-frame height or layout). Progress uses core/drawer's convention: -1 full,
// 0 mid, 1 peek, and carries on to 2, put away below the screen's edge (#465, `HomeStop`). Horizontal swipes on the carousel and scrolls of a list that can still scroll stay native.
import { homeDrawerHeight, homeDrawerProgress, homeDrawerTarget, type DrawerSizes, type HomeStop } from '../core/drawer';
import { EXIT_SPRING, SHEET_SPRING, springRun } from '../core/spring';
import { reduced } from './motion';

export interface HomeDrawerHooks {
  sizes(): DrawerSizes;
  /** The element that scrolls vertically at this detent (the glance at peek/mid, the tab panel at full). */
  scroller(): HTMLElement | null;
  /** Every frame the visible height changes (drag or settle). `settled` on the frame it comes to rest. */
  onMove(heightPx: number, p: number, settled: boolean): void;
  /** A finger (or mouse) is on the sheet, or has just left it. Re-ranking waits for false. */
  onHold(holding: boolean): void;
  /**
   * A settle of the person's own (a drag's release, `settle(…, byHand)`) to another detent (`px` tall) starts, over `ms` (the sheet
   * spring's own length; 0 when the sheet jumps there): what moves with the sheet starts with it.
   */
  onSettle?(stop: HomeStop, ms: number, px: number): void;
}

export class HomeDrawer {
  p = 1;
  private anim = 0;
  private settleTo: HomeStop = 1;
  /** Reduced motion, read as each settle starts (ui/motion). */
  get reduced(): boolean {
    return reduced();
  }
  constructor(
    private el: HTMLElement,
    private hooks: HomeDrawerHooks,
  ) {}

  /** The detent it rests at (or is settling to). */
  get detent(): HomeStop {
    return this.settleTo;
  }
  height(): number {
    return homeDrawerHeight(this.p, this.hooks.sizes());
  }
  /** Lay out for the current sizes (call after a resize or a content change that alters the peek height). */
  layout() {
    const s = this.hooks.sizes();
    this.el.style.height = `${s.full}px`;
    this.apply(!this.anim);
  }
  private apply(settled: boolean) {
    const s = this.hooks.sizes(),
      h = homeDrawerHeight(this.p, s);
    this.el.style.transform = `translate3d(0, ${Math.round(s.full - h)}px, 0)`;
    this.hooks.onMove(h, this.p, settled);
  }
  cancel() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = 0;
  }
  /**
   * Settle to `stop` on the sheet spring (core/spring, as the stop sheet), carrying `v0` over: the finger's release speed (px/s,
   * positive growing the sheet). Put away is a leaving: the quicker exit spring. It stops at full and at put away rather than passing.
   * `byHand`: the person moved it (a drag or the handle; not the Nearby FAB, which only brings it back), so `onSettle` hears of it.
   */
  settle(stop: HomeStop, animate = true, v0 = 0, byHand = false) {
    this.cancel();
    this.settleTo = stop;
    const from = this.p,
      to = stop as number;
    const s = this.hooks.sizes(),
      px = homeDrawerHeight(to, s);
    const run = springRun(homeDrawerHeight(from, s), px, v0, stop === 2 ? EXIT_SPRING : SHEET_SPRING, to !== 0 && to !== 1);
    const jump = !animate || this.reduced || from === to || run.ms === 0;
    if (byHand && from !== to) this.hooks.onSettle?.(stop, jump ? 0 : run.ms, px);
    if (jump) {
      this.p = to;
      this.apply(true);
      return;
    }
    const t0 = performance.now();
    const step = (t: number) => {
      const { x, done } = run.at(t - t0);
      if (done) {
        this.anim = 0;
        this.p = to;
        this.apply(true);
        return;
      }
      this.p = Math.max(-1, Math.min(2, homeDrawerProgress(x, s)));
      this.apply(false);
      this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  /** Touch and mouse drags on the sheet. Returns whether a drag is in progress, and a way to drop one. */
  bind(handle: HTMLElement, track: () => HTMLElement | null) {
    type Drag = {
      x: number;
      y: number;
      h: number;
      lastY: number;
      lastT: number;
      v: number;
      on: boolean;
      pass: boolean;
      target: Node | null;
    };
    let drag: Drag | null = null;
    let suppressClick = false;
    this.el.addEventListener(
      'click',
      e => {
        if (!suppressClick || e.detail === 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true,
    );
    const begin = (x: number, y: number, t: number, target: EventTarget | null) => {
      suppressClick = false;
      drag = { x, y, h: this.height(), lastY: y, lastT: t, v: 0, on: false, pass: false, target: target as Node | null };
      this.hooks.onHold(true);
    };
    const move = (x: number, y: number, t: number): boolean => {
      if (!drag) return false;
      const dx = x - drag.x,
        dy = y - drag.y;
      if (!drag.on && !drag.pass && Math.hypot(dx, dy) >= 6) {
        const onHandle = handle.contains(drag.target),
          onTrack = !!track()?.contains(drag.target),
          sc = this.hooks.scroller(),
          inScroller = !!sc?.contains(drag.target);
        if (!onHandle && onTrack && Math.abs(dx) > Math.abs(dy))
          drag.pass = true; // a carousel swipe
        else if (!onHandle && inScroller && this.p <= -0.995 && (sc!.scrollTop > 0 || dy < 0))
          drag.pass = true; // scrolling the full list
        else if (!onHandle && inScroller && this.p > -0.995 && sc!.scrollTop > 0 && dy > 0)
          drag.pass = true; // scroll back to the top first
        else {
          this.cancel();
          drag.on = true;
          suppressClick = true;
        }
      }
      if (!drag.on) return false;
      const s = this.hooks.sizes();
      this.p = homeDrawerProgress(Math.max(0, Math.min(s.full, drag.h - dy)), s); // down to nothing: below peek it puts the sheet away
      this.apply(false);
      const dt = Math.max(1, t - drag.lastT);
      drag.v = 0.7 * drag.v + 0.3 * (((y - drag.lastY) / dt) * 1000);
      drag.lastY = y;
      drag.lastT = t;
      return true;
    };
    const finish = (v: number) => {
      const was = drag;
      drag = null;
      this.hooks.onHold(false);
      if (was?.on) this.settle(homeDrawerTarget(Math.max(-1, Math.min(2, this.p)), v), true, -v, true); // v: down the screen; the sheet grows up
      if (suppressClick) setTimeout(() => (suppressClick = false), 0);
    };
    this.el.addEventListener(
      'touchstart',
      e => {
        if (e.touches.length !== 1) return;
        const t = e.target as HTMLElement;
        begin(e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp, t);
        // A touch ends on the element it began on: one a repaint has removed since no longer reaches the sheet.
        t.ontouchend = t.ontouchcancel = () => this.el.contains(t) || finish(0);
      },
      { passive: true },
    );
    this.el.addEventListener(
      'touchmove',
      e => {
        if (e.touches.length !== 1 || !drag) return;
        if (move(e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp) && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    this.el.addEventListener('touchend', () => finish(drag?.v ?? 0));
    this.el.addEventListener('touchcancel', () => finish(0));
    this.el.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'touch' && e.button === 0) begin(e.clientX, e.clientY, e.timeStamp, e.target);
    });
    this.el.addEventListener('pointermove', e => {
      if (e.pointerType !== 'touch' && move(e.clientX, e.clientY, e.timeStamp)) {
        if (!this.el.hasPointerCapture(e.pointerId)) this.el.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });
    this.el.addEventListener('pointerup', e => {
      if (e.pointerType !== 'touch') finish(drag?.v ?? 0);
    });
    this.el.addEventListener('pointercancel', e => {
      if (e.pointerType !== 'touch') finish(0);
    });
    window.addEventListener('pointerup', e => {
      if (e.pointerType !== 'touch' && drag) finish(drag.v);
    });
    return {
      isDragging: () => drag?.on === true,
      cancel: () => {
        if (drag) finish(0);
      },
    };
  }
}
