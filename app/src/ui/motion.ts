// ui/motion: the motion tokens for script-driven motion, the same values as style.css's --dur-* and --ease-* (docs/motion.md).
// An exit is one duration step shorter than its enter. Reduced motion is read live, when a motion starts, never cached at startup.

/** Durations (ms): xs state changes and crossfades, s small exits, m standard exits and small enters, l standard enters. */
export const DUR = { xs: 120, s: 180, m: 260, l: 360 } as const;
/** Every duration under reduced motion: what would have moved fades in this instead. */
export const REDUCED_MS = DUR.xs;

export { SETTLE_BEZIER, settleEase } from '../core/spring';

const SETTLE_LINEAR = 'linear(0, 0.08, 0.239, 0.408, 0.557, 0.677, 0.77, 0.839, 0.889, 0.925, 0.95, 0.968, 0.98, 0.988, 0.994, 0.997, 1)';
/** The settle curve as a CSS easing for script animations (Element.animate), as style.css's --ease-settle: linear() where supported. */
export function settleEasingCss(): string {
  const linear =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('transition-timing-function', 'linear(0, 1)');
  return linear ? SETTLE_LINEAR : 'cubic-bezier(0.25, 0.26, 0.12, 1)';
}

let mq: MediaQueryList | null = null;
/** Reduced motion now (the system setting). Read it as a motion starts. */
export function reduced(): boolean {
  if (typeof matchMedia !== 'function') return false;
  mq ??= matchMedia('(prefers-reduced-motion: reduce)');
  return mq.matches;
}

const leaving = new WeakMap<Element, () => void>();
/** An element's leave time: its CSS `--leave-ms` (a duration token), 0 when it has none (no stylesheet, as in unit tests). */
function leaveMs(el: Element): number {
  if (typeof getComputedStyle !== 'function') return 0;
  const v = getComputedStyle(el).getPropertyValue('--leave-ms').trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return /[^m]s$/.test(v) ? n * 1000 : n;
}
/**
 * Play an element's leaving, then run `done` (which hides it): the class `is-leaving` for its `--leave-ms` (style.css animates it).
 * With no leave time, `done` runs at once. A leave already running carries on (`done` is not run twice).
 */
export function playLeave(el: HTMLElement, done: () => void): void {
  if (leaving.has(el)) return;
  const ms = leaveMs(el);
  if (!ms) return done();
  el.classList.add('is-leaving');
  const t = setTimeout(() => {
    leaving.delete(el);
    el.classList.remove('is-leaving');
    done();
  }, ms);
  leaving.set(el, () => {
    clearTimeout(t);
    leaving.delete(el);
    el.classList.remove('is-leaving');
  });
}
/** Stop a leave (the element is shown again): it stays, and its entrance plays again. */
export function cancelLeave(el: Element): void {
  leaving.get(el)?.();
}
/** True while the element plays its leaving. */
export function isLeaving(el: Element): boolean {
  return leaving.has(el);
}

/**
 * Give a <dialog> its leaving: every `close()` (Back, ✕, Escape) plays it first, then closes it. It stays `open` meanwhile, so the
 * dialog's own close listeners (focus back to the opener) run once it has gone. Opening it again cancels the leave.
 */
export function animateDialog(dialog: HTMLDialogElement): void {
  const nativeClose = HTMLDialogElement.prototype.close;
  const nativeShow = HTMLDialogElement.prototype.showModal;
  dialog.close = function (this: HTMLDialogElement, rv?: string) {
    if (!this.open) return;
    playLeave(this, () => nativeClose.call(this, rv));
  };
  dialog.showModal = function (this: HTMLDialogElement) {
    cancelLeave(this);
    if (!this.open) nativeShow.call(this);
  };
  dialog.addEventListener('cancel', e => {
    if (!e.cancelable) return; // the browser closes it now whatever we do (Chrome's close-watcher rule): no leaving to play
    e.preventDefault(); // Escape: the same leaving as Back
    dialog.close();
  });
  dialog.addEventListener('close', () => cancelLeave(dialog)); // closed by any other way mid-leave: nothing left to play
}
