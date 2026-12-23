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
 * Focus rings follow the last input, for the whole page (#menubtn ring, owner 2026-12-02 and 2026-12-12). WebKit draws :focus-visible on
 * any programmatic focus when nothing was focused by a key before, and an iOS tap never focuses the button it hits, so every focus move
 * the app makes for keyboard and screen reader users (opening ⋯ focuses its first item; closing a sheet hands focus back to ⋯; a
 * rerender restores the focused row) lit a thick ring for touch users. A per-element class was not enough: it was dropped on blur, and
 * leaving the app (to the App Store, say) blurs the focused control, so coming back the restored focus showed its ring.
 *
 * So after a touch or a click the root carries `no-focus-ring` (style.css hides every :focus-visible outline under it) until a key that
 * moves or acts on focus is pressed. Typing into a text field does not count: the iOS on-screen keyboard sends keydown for each letter,
 * which used to turn rings back on for the next focus move. Screen readers draw their own focus, so they are not affected.
 *
 * Every page starts with rings off, not only a touch-only one (owner 2026-12-12, the route title ring): before any input there is no
 * keyboard user to show them to, and a laptop, an iPad with a trackpad or a phone with a stylus otherwise lit a ring on whatever the app
 * focused first (a route opened from a link or a restored state). The first Tab turns them on before focus moves, so a keyboard user
 * never misses one.
 */
export const RING_OFF_CLASS = 'no-focus-ring';
let pointerInput = true; // rings start off (index.html's <html> carries the class too, before this module runs)
type KeyLike = { key?: string; isComposing?: boolean; keyCode?: number; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };
/** Keys that move or act on focus. Anything else (volume and media keys, shortcuts, letters) leaves the rings as they are. */
const NAV_KEYS = new Set([
  'Tab',
  'Escape',
  'Enter',
  ' ',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'F6',
]);
/** In a text field only keys that leave it or move through results count: the on-screen keyboard never sends them. */
const FIELD_NAV_KEYS = new Set(['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'F6']);

/** Whether the focused element takes typed text (where the on-screen keyboard sends a keydown per letter). */
export function isTextEntry(el: EventTarget | null): boolean {
  const e = el as (HTMLElement & { type?: string }) | null;
  if (!e || typeof e.tagName !== 'string') return false;
  if (e.isContentEditable) return true;
  const tag = e.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag !== 'input') return false;
  return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset', 'submit'].includes((e.type ?? 'text').toLowerCase());
}

/**
 * Whether a key press means someone is using a keyboard to get around, so focus rings should show again. Enter in a text field counts
 * only on a device with a mouse or trackpad: on a touch-only one it is the on-screen keyboard's Search/Go key.
 */
export function keyShowsRing(e: KeyLike, inTextEntry: boolean, touchOnlyDevice = false): boolean {
  if (isImeKey(e)) return false;
  const key = e.key ?? '';
  if (key !== 'Tab' && (e.ctrlKey || e.metaKey || e.altKey)) return false; // a shortcut (Cmd+C, Ctrl+F), not navigation
  if (!inTextEntry) return NAV_KEYS.has(key);
  return FIELD_NAV_KEYS.has(key) || (key === 'Enter' && !touchOnlyDevice);
}

/** A phone or tablet with no mouse or trackpad, where Enter in a text field is the on-screen keyboard's Search/Go key. */
const touchOnly = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

export function trackInputModality(
  target: Pick<EventTarget, 'addEventListener'> = document,
  root: { classList: Pick<DOMTokenList, 'toggle'> } = document.documentElement,
  touchOnlyDevice = touchOnly(),
): void {
  const set = (pointer: boolean) => {
    pointerInput = pointer;
    root.classList.toggle(RING_OFF_CLASS, pointer);
  };
  set(true);
  target.addEventListener('pointerdown', () => set(true), { capture: true, passive: true });
  target.addEventListener(
    'keydown',
    e => {
      const k = e as KeyboardEvent;
      if (keyShowsRing(k, isTextEntry(k.target), touchOnlyDevice)) set(false);
    },
    { capture: true },
  );
}

/**
 * focusControl for a focus move the user did not ask for (the control a closed sheet hands focus to). The page-wide `no-focus-ring`
 * already hides the ring after a touch; `focusVisible: false` tells engines that take it not to draw one either.
 */
export function focusQuietly(el: HTMLElement | null | undefined, preventScroll = true): boolean {
  if (!pointerInput) return focusControl(el, preventScroll);
  if (!isVisible(el)) return false;
  el.focus({ preventScroll, focusVisible: false } as FocusOptions);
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

/** Escape closes the stop sheet only when no modal dialog is open: a dialog consumes its own Escape. */
export const escapeClosesStop = (hasStop: boolean, dialogOpen: boolean): boolean => hasStop && !dialogOpen;

/**
 * A key press that belongs to an input method, not to the app: Enter confirming a Zhuyin or Cangjie candidate, Escape cancelling one.
 * `isComposing` covers most browsers; Safari fires the confirming keydown after compositionend with isComposing false, and only the
 * legacy keyCode 229 marks it.
 */
export const isImeKey = (e: { isComposing?: boolean; keyCode?: number }): boolean => e.isComposing === true || e.keyCode === 229;

/** What an input method is composing: nothing (0), plain text (1), or half a character (2: 注音, 倉頡, "tai'bei"). Half a character is not
 *  searched. With TalkBack on, Gboard composes plain words too, and ends them only at Enter: those are searched as they stand, after a
 *  longer pause. 拼音 letters without a mark (' or a thin space) between them look the same, and match English names until the characters
 *  are chosen; after chosen characters (士林ye) they match nothing, so there only digits are plain (台北101). */
export type Composing = 0 | 1 | 2;
export const composingIn = ({ isComposing, data, target }: Event & { isComposing?: boolean; data?: string | null }): Composing =>
  !isComposing
    ? 0
    : // `data`, the composed part, is null when it was deleted, which tests as the word: plain.
      /\D/.test(data!) && (/['\u2006]/.test(data!) || /[\u2e80-\uffff]/.test((target as HTMLInputElement).value))
      ? 2
      : 1;
