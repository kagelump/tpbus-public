// Small DOM focus helpers shared by rerendered lists and dialogs. The app re-renders from pure HTML
// strings, so the active element is replaced; these helpers put focus back on the same logical
// control, or on a meaningful nearby control when that row no longer exists.
export interface FocusSnapshot {
  key?: string;
  stop?: string;
  action?: string;
  route?: string;
  routeText?: string;
}

export function snapshotFocus(scope: HTMLElement, active: Element | null = document.activeElement): FocusSnapshot | null {
  if (!(active instanceof HTMLElement) || !scope.contains(active)) return null;
  return {
    key: active.dataset.focusKey,
    stop: active.dataset.focusStop,
    action: active.dataset.focusAction,
    route: active.dataset.focusRoute,
    routeText:
      active.querySelector<HTMLElement>('.route, .home-route-name')?.textContent?.trim() || active.textContent?.trim() || undefined,
  };
}

export function byFocusKey(scope: ParentNode, key: string | undefined): HTMLElement | null {
  if (!key) return null;
  return [...scope.querySelectorAll<HTMLElement>('[data-focus-key]')].find(el => el.dataset.focusKey === key) ?? null;
}

export function isVisible(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && el.getClientRects().length > 0;
}

/** Focus a control if it is still in the document. Returns whether focus actually moved. */
export function focusControl(el: HTMLElement | null | undefined, preventScroll = true): boolean {
  if (!isVisible(el)) return false;
  el.focus({ preventScroll });
  return document.activeElement === el;
}

/**
 * Whether the last input was a touch or a mouse rather than a key (trackInputModality). WebKit draws :focus-visible on a programmatic focus
 * after a tap, so moving focus for keyboard and screen reader users lit up the ⋯ button after a stop was dragged closed (owner, 2026-12-02).
 */
let pointerInput = false;
const quiet = new Set<HTMLElement>();
const QUIET_CLASS = 'quiet-focus';
export function trackInputModality(target: Pick<EventTarget, 'addEventListener'> = document): void {
  target.addEventListener('pointerdown', () => (pointerInput = true), { capture: true, passive: true });
  target.addEventListener(
    'keydown',
    () => {
      pointerInput = false;
      for (const el of quiet) el.classList.remove(QUIET_CLASS); // the ring is back for the key that comes next
      quiet.clear();
    },
    { capture: true },
  );
}
/**
 * focusControl for a focus move the user did not ask for (the control a closed sheet hands focus to): after a touch or a click it lands
 * without a ring (`.quiet-focus` until it blurs or a key is pressed); after a key it shows one as usual. Screen readers draw their own.
 */
export function focusQuietly(el: HTMLElement | null | undefined, preventScroll = true): boolean {
  if (!pointerInput) return focusControl(el, preventScroll);
  if (!isVisible(el)) return false;
  el.classList.add(QUIET_CLASS);
  quiet.add(el);
  el.addEventListener(
    'blur',
    () => {
      el.classList.remove(QUIET_CLASS);
      quiet.delete(el);
    },
    { once: true },
  );
  el.focus({ preventScroll, focusVisible: false } as FocusOptions); // focusVisible where the engine takes it; the class covers the rest
  return document.activeElement === el;
}

/** First candidate that is really visible (e.g. a fallback control that is not hidden by the current layout). */
export function firstVisible(...els: (HTMLElement | null | undefined)[]): HTMLElement | null {
  for (const el of els) if (isVisible(el)) return el;
  return null;
}

/** Restore an exact logical control, then a caller-provided fallback. */
export function restoreFocus(
  scope: HTMLElement,
  snap: FocusSnapshot,
  fallback: () => HTMLElement | null,
  preventScroll = true,
): HTMLElement | null {
  const exact = byFocusKey(scope, snap.key);
  if (focusControl(exact, preventScroll)) return exact;
  const next = fallback();
  return focusControl(next, preventScroll) ? next : null;
}

/** Where focus should land after a list/dialog choice opens a stop. With the side tabs on it is the selected tab (retry while the opening animation still hides it);
 *  with them off the tabs never appear, so it is the ⇄ side switch, else the refresh button, else close, immediately. */
export function stopSideTarget(o: {
  tabsEnabled: boolean;
  tab: HTMLElement | null;
  switcher: HTMLElement | null;
  refresh: HTMLElement | null;
  close: HTMLElement | null;
}): { el: HTMLElement | null; retry: boolean } {
  if (o.tabsEnabled) return { el: o.tab, retry: true };
  const el = firstVisible(o.switcher, o.refresh, o.close);
  return { el, retry: el === null }; // header not laid out yet (sheet still opening): try again shortly
}

/** Escape closes the stop sheet only when no modal dialog is open: a dialog consumes its own Escape. */
export const escapeClosesStop = (hasStop: boolean, dialogOpen: boolean): boolean => hasStop && !dialogOpen;

/**
 * A key press that belongs to an input method, not to the app: Enter confirming a Zhuyin or Cangjie candidate, Escape cancelling one.
 * `isComposing` covers most browsers; Safari fires the confirming keydown after compositionend with isComposing false, and only the
 * legacy keyCode 229 marks it.
 */
export const isImeKey = (e: { isComposing?: boolean; keyCode?: number }): boolean => e.isComposing === true || e.keyCode === 229;
