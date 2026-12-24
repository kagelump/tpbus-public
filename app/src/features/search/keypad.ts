// features/search/keypad (moved from ui/route-keypad-controller.ts in step 6.3): the bus route keypad's DOM side: shows it while the
// search box has focus, turns key taps into queries, and switches between the keypad and the standard keyboard. What keys do and show
// is core/route-keys.ts; drawing is ui/route-keypad.ts.
//
// The keypad behaves like a software keyboard: it is up while focus is in the search box (or on one of its keys) and the input is in
// keypad mode, and focus never leaves the search box when a key is tapped. `inputmode="none"` keeps the system keyboard down meanwhile;
// a hardware keyboard still types into the box. A search session starts when the box gains focus with no search up; it resets the mode to
// the device default and freezes the context (nearby routes), so no key moves while the session lasts. A session started before the
// route data is in keeps the system keyboard: the keys never come up over it when the data arrives, only its switch (off until then)
// offers them. Leaving the box empty and coming back to it is a new search.
//
// It slides up and down like the system keyboard. Put away (⌄, a results drag, Back) while search is still in use, it leaves a bar at the
// bottom that brings it back. In keypad mode the caret is drawn (a thick blinking bar): the cursor is always at the end of the query there.
import { DUR } from '../../ui/motion';
import type { Lang } from '../../core/i18n';
import { tr } from '../../core/i18n';
import {
  backspace,
  buildRouteKeyCatalog,
  EMPTY_CONTEXT,
  pressDigit,
  pressHead,
  pressSuffix,
  type KeypadContext,
  type RouteKeyCatalog,
} from '../../core/route-keys';
import type { KeypadSide } from '../../core/settings';
import { renderRouteKeypadHtml, type KeyAction, type KeypadPanel } from '../../ui/route-keypad';
import { setButtonName } from '../../ui/button-name';
import type { Route } from '../../core/types';
import { work } from '../../measurement/work';

export type { RouteKeyCatalog };
/** The keypad's catalog of every route in `lang`, named as `route_keys` work (tens of ms on a slow phone: `ui_stall`'s work). */
export const buildRouteKeys = (routes: Iterable<Route>, lang: Lang): RouteKeyCatalog =>
  work('route_keys', () => buildRouteKeyCatalog(routes, lang));

export type KeypadMode = 'keys' | 'os';
/** Where the keypad is: up, put away to its bar at the bottom, or off the screen. */
export type KeypadState = 'up' | 'docked' | 'off';
/** The longest slide (style.css #routekeys: up is --dur-l, down --dur-m); the keypad settles after it even when no transitionend comes. */
const SLIDE_MS = DUR.l;

export interface RouteKeypadDeps {
  input: HTMLInputElement;
  /** The keypad container (#routekeys), a top-level element so the native map's touch rects include it. */
  root: HTMLElement;
  /** The search box's keypad/keyboard switch (#q-keys). */
  toggle: HTMLButtonElement;
  /** The results list: dragging it puts the keypad away, as it would the system keyboard. */
  results: HTMLElement;
  /** The drawn caret (#q-caret, positioned inside the search box). */
  caret?: HTMLElement;
  lang(): Lang;
  side(): KeypadSide;
  /** The route data is in (cheap: it never builds the catalog). Until then the system keyboard is used. */
  ready(): boolean;
  /** Built on first use (the first focus), not when the data arrives; null until the data is in. */
  catalog(): RouteKeyCatalog | null;
  /** Context for a new session (distances from a usable fix, the empty-query trunks). Called once per session. */
  sessionContext(): KeypadContext;
  /** Search is already up (results, a search destination, ride search): a focus continues it rather than starting a session. */
  searchActive(): boolean;
  /** Search is in use (the full-screen search panel or ride search): the put-away keypad leaves its bar at the bottom. */
  engaged(): boolean;
  /** The default input for a new session: the keypad on touch screens, the system keyboard otherwise. */
  preferKeys(): boolean;
  /** A key changed the query: search for it now (no input debounce). */
  onQuery(): void;
  /** The keypad went up or down (or changed height): the results list makes room. */
  onLayout(): void;
  /** A key was pressed: a light haptic tap where the device has one. */
  feedback?(): void;
}

export class RouteKeypad {
  mode: KeypadMode;
  panel: KeypadPanel = 'keys';
  /** Put away by ⌄, a results drag or Back; the next tap on the search box (or its bar) brings it back. */
  collapsed = false;
  ctx: KeypadContext = EMPTY_CONTEXT;
  private switching = false;
  private state: KeypadState = 'off';
  private settleTm: ReturnType<typeof setTimeout> | undefined;
  private measure: CanvasRenderingContext2D | null = null;
  constructor(private d: RouteKeypadDeps) {
    this.mode = d.preferKeys() ? 'keys' : 'os';
    this.applyInputMode();
    const { input, root, toggle, results } = d;
    // Keep focus in the search box: a key is pressed without taking focus (a keyboard user's Tab still reaches the keys).
    const keepFocus = (e: Event) => e.preventDefault();
    for (const el of [root, toggle]) {
      el.addEventListener('pointerdown', keepFocus);
      el.addEventListener('mousedown', keepFocus);
    }
    root.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-k]');
      if (b) this.act(b.dataset.k as KeyAction, b.dataset.v ?? '');
    });
    root.addEventListener('transitionend', e => {
      if (e.target === root && e.propertyName === 'transform') this.settle();
    });
    toggle.addEventListener('click', () => this.setMode(this.mode === 'keys' ? 'os' : 'keys'));
    input.addEventListener('focus', () => this.onFocus());
    input.addEventListener('blur', e => this.onBlur(e));
    root.addEventListener('focusout', e => this.onBlur(e));
    toggle.addEventListener('blur', e => this.onBlur(e));
    // A tap on the box brings a put-away keypad back (focus is already there, so no focus event comes).
    input.addEventListener('click', () => {
      if (this.collapsed) this.expand();
    });
    // Typed (hardware keyboard, paste) or cleared (✕): the adaptive keys and the caret follow the text.
    input.addEventListener('input', () => {
      this.render();
      this.syncCaret(true);
    });
    document.addEventListener('selectionchange', () => this.syncCaret());
    addEventListener('resize', () => this.syncCaret());
    results.addEventListener('touchmove', () => this.visible && this.collapse(), { passive: true });
    this.sync();
  }
  /** Whether focus is in the search box or on a key. */
  private focusInside(): boolean {
    const a = document.activeElement;
    return a === this.d.input || a === this.d.toggle || (!!a && this.d.root.contains(a));
  }
  /** The keys are up. */
  get visible(): boolean {
    return this.mode === 'keys' && !this.collapsed && this.d.ready() && this.focusInside() && !!this.d.catalog();
  }
  /** Put away while search is in use: only its bar shows, at the bottom. */
  get docked(): boolean {
    return this.mode === 'keys' && !this.visible && this.d.ready() && this.d.engaged() && !!this.d.catalog();
  }
  /** The 幹線 picker or 更多 is open over the keys: Back closes it first. */
  get panelOpen(): boolean {
    return this.visible && this.panel !== 'keys';
  }
  /** How much of the bottom of the screen the keypad (or its bar) covers once it comes to rest. */
  get coverPx(): number {
    if (this.state === 'up') return this.beside ? 0 : this.d.root.offsetHeight;
    if (this.state === 'docked') return this.d.root.querySelector<HTMLElement>('.rk-dock')?.offsetHeight ?? 0;
    return 0;
  }
  /** The keys stand in a column beside the results (a phone on its side, style.css) rather than across the bottom. Layout width, so a
   *  slide in progress does not change the answer. */
  private get beside(): boolean {
    return this.d.root.offsetWidth < document.documentElement.clientWidth - 1;
  }
  /** For the app's own blur handlers: this blur is the keypad keeping or moving focus, not the user leaving search. */
  holdsFocus(e: FocusEvent): boolean {
    return this.holds(e.relatedTarget as Node | null);
  }
  /** Focus on `node` is still the search's: the keypad, its switch, or a switch in progress. */
  holds(node: Node | null): boolean {
    return this.switching || (!!node && (this.d.root.contains(node) || node === this.d.toggle));
  }
  /** The keypad replaces the system keyboard only once it can be shown (the route data is in). */
  private wantsNone(): boolean {
    return this.mode === 'keys' && this.d.ready();
  }
  private applyInputMode() {
    if (this.wantsNone()) this.d.input.setAttribute('inputmode', 'none');
    else this.d.input.removeAttribute('inputmode');
  }
  /** The input a session starts or goes on with: the keys only once there are any to show. */
  private available(mode: KeypadMode): KeypadMode {
    return this.d.ready() ? mode : 'os';
  }
  private onFocus() {
    if (this.switching) return;
    if (!this.d.searchActive()) {
      // A new search: the device's default input, the keys, and a context frozen for this session.
      const mode = this.available(this.d.preferKeys() ? 'keys' : 'os');
      this.panel = 'keys';
      this.collapsed = false;
      this.ctx = this.d.ready() ? this.d.sessionContext() : EMPTY_CONTEXT;
      // Focus the box again only when the keyboard it asks for is the wrong one.
      if ((this.d.input.getAttribute('inputmode') === 'none') !== (mode === 'keys')) return this.setMode(mode);
      this.mode = mode;
    } else this.mode = this.available(this.mode);
    this.sync();
  }
  private onBlur(e: FocusEvent) {
    const to = e.relatedTarget;
    if (this.holdsFocus(e) || to === this.d.input || to === this.d.toggle) return;
    // Wait for focus to land: a key that re-renders under focus moves it within the keypad.
    queueMicrotask(() => {
      if (this.switching || this.focusInside()) return;
      this.panel = 'keys';
      this.sync();
    });
  }
  /** Switch between the keypad and the system keyboard, keeping focus (and the query) in the box. */
  setMode(mode: KeypadMode) {
    if (mode === 'keys' && !this.d.ready()) return; // no keys to show yet
    this.mode = mode;
    if (mode === 'keys' && this.ctx === EMPTY_CONTEXT) this.ctx = this.d.sessionContext(); // the search began before the data
    this.collapsed = false;
    this.applyInputMode();
    const input = this.d.input;
    // iOS and Android read inputmode when the box gains focus: focus it again (inside the tap) so the system keyboard comes up or goes.
    this.switching = true;
    try {
      if (document.activeElement === input) input.blur();
      input.focus({ preventScroll: true });
    } finally {
      this.switching = false;
    }
    this.sync();
  }
  collapse() {
    // A key that has focus (keyboard, screen reader) is about to be hidden: focus goes back to the box, not nowhere.
    if (this.d.root.contains(document.activeElement)) this.d.input.focus({ preventScroll: true });
    this.collapsed = true;
    this.panel = 'keys';
    this.sync();
  }
  expand() {
    this.collapsed = false;
    this.sync();
  }
  closePanel() {
    this.panel = 'keys';
    this.render();
  }
  /** Redraw for a new language, side, catalog, query or search state. */
  refresh() {
    if (document.activeElement !== this.d.input) this.applyInputMode(); // never swap keyboards under someone typing
    this.sync();
  }
  private act(k: KeyAction, v: string) {
    const cat = this.d.catalog();
    if (!cat) return;
    this.d.feedback?.();
    const input = this.d.input;
    const q = input.value;
    let next: string | null = null;
    switch (k) {
      case 'd':
        next = pressDigit(q, v);
        break;
      case 'h':
        next = pressHead(q, v, cat);
        this.panel = 'keys';
        break;
      case 's':
        next = pressSuffix(q, v);
        break;
      case 't':
        next = cat.trunks.find(r => r.id === v)?.label ?? null;
        this.panel = 'keys';
        break;
      case 'bs':
        next = backspace(q, cat);
        break;
      case 'more':
      case 'trunks':
        this.panel = k;
        return this.render(true);
      case 'back':
        this.panel = 'keys';
        return this.render(true);
      case 'os':
        return this.setMode('os');
      case 'hide':
        return this.collapse();
      case 'show':
        // The bar: synchronously inside the tap, so iOS lets the box take focus.
        this.collapsed = false;
        if (!this.focusInside()) input.focus({ preventScroll: true });
        return this.sync();
    }
    if (!this.focusInside()) input.focus({ preventScroll: true });
    if (next !== null && next !== q) {
      input.value = next;
      input.setSelectionRange(next.length, next.length);
      this.d.onQuery();
    }
    this.render();
    this.syncCaret(true);
  }
  /** Show, dock or put away the keypad to match the search state, sliding between them. */
  sync() {
    const up = this.visible;
    const state: KeypadState = up ? 'up' : this.docked ? 'docked' : 'off';
    this.d.toggle.setAttribute('aria-pressed', String(this.mode === 'keys'));
    this.d.toggle.setAttribute('aria-disabled', String(!this.d.ready()));
    this.d.toggle.style.opacity = this.d.ready() ? '' : '0.4';
    const l = this.d.lang();
    const label = this.mode === 'keys' ? tr(l, '改用一般鍵盤', 'Use the standard keyboard') : tr(l, '改用公車鍵盤', 'Use the bus keypad');
    setButtonName(this.d.toggle, label); // text, not aria-label: Android's WebView drops a pressed toggle's label (#449)
    this.d.toggle.title = label;
    this.d.root.setAttribute('aria-label', tr(l, '公車路線鍵盤', 'Bus route keypad'));
    const root = this.d.root;
    // Which side the column stands on when the phone is on its side (style.css): the side the digits are on.
    const left = this.d.side() === 'left';
    root.classList.toggle('rk-left', left);
    document.body.classList.toggle('keys-left', left);
    const moved = state !== this.state;
    if (moved && state !== 'off' && root.hidden) {
      root.hidden = false;
      void root.offsetHeight; // lay it out below the screen first, so it slides up from there
    }
    this.state = state;
    if (state !== 'off') this.render();
    this.syncCaret();
    if (!moved) return;
    clearTimeout(this.settleTm);
    root.classList.remove('is-settled');
    root.classList.toggle('is-up', state === 'up');
    root.classList.toggle('is-docked', state === 'docked');
    document.body.classList.toggle('keys-up', state === 'up');
    this.settleTm = setTimeout(() => this.settle(), SLIDE_MS + 80);
    this.d.onLayout();
  }
  /** The slide ended: off the screen it leaves the page (and the accessibility tree); the class change makes the page's touch areas
   *  be measured again where the keypad came to rest. */
  private settle() {
    clearTimeout(this.settleTm);
    const root = this.d.root;
    if (this.state === 'off') root.hidden = true;
    root.classList.add('is-settled');
  }
  /** Draw the keys. `focusPanel`: a panel opened or closed, so a keyboard user's focus moves to its first key. */
  private render(focusPanel = false) {
    const cat = this.d.catalog();
    if (!cat || this.state === 'off') return;
    const root = this.d.root;
    const a = document.activeElement as HTMLElement | null;
    const had = a && root.contains(a) ? { k: a.dataset.k, v: a.dataset.v } : null;
    root.innerHTML = renderRouteKeypadHtml({
      q: this.d.input.value,
      cat,
      ctx: this.ctx,
      side: this.d.side(),
      panel: this.panel,
      lang: this.d.lang(),
    });
    // Docked, the keys sit under the bar: out of reach of touch, Tab and screen readers until they come back up.
    const keys = root.querySelector<HTMLElement>('.rk-keys');
    if (keys) keys.inert = this.state !== 'up';
    const bar = root.querySelector<HTMLElement>('.rk-dock');
    if (bar) bar.inert = this.state !== 'docked';
    if (!had) return;
    const same = [...root.querySelectorAll<HTMLButtonElement>('button[data-k]')].find(b => b.dataset.k === had.k && b.dataset.v === had.v);
    (focusPanel ? root.querySelector<HTMLButtonElement>('.rk-body button') : same)?.focus({ preventScroll: true });
    if (!this.focusInside()) this.d.input.focus({ preventScroll: true });
  }
  /** The drawn caret: in keypad mode with focus in the box and the cursor at the end (always, unless a hardware keyboard moved it, when
   *  the system caret shows instead). `restart`: the text changed, so it shows solid before it blinks again, as a typing caret does. */
  private syncCaret(restart = false) {
    const c = this.d.caret;
    if (!c) return;
    const input = this.d.input;
    const end = input.value.length;
    const on =
      this.mode === 'keys' &&
      this.d.ready() &&
      document.activeElement === input &&
      input.selectionStart === end &&
      input.selectionEnd === end;
    input.classList.toggle('drawn-caret', on);
    c.hidden = !on;
    if (!on) return;
    const cs = getComputedStyle(input);
    this.measure ??= document.createElement('canvas').getContext('2d');
    let textW = 0;
    if (this.measure) {
      this.measure.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      textW = this.measure.measureText(input.value).width;
    }
    const padL = parseFloat(cs.paddingLeft) || 0;
    const room = input.clientWidth - padL - (parseFloat(cs.paddingRight) || 0);
    const x = input.offsetLeft + padL + Math.max(0, Math.min(textW - input.scrollLeft, room - 1));
    c.style.transform = `translate(${Math.round(x)}px, ${Math.round(input.offsetTop + (input.offsetHeight - c.offsetHeight) / 2)}px)`;
    if (restart) {
      c.classList.remove('is-blinking');
      void c.offsetWidth;
    }
    c.classList.add('is-blinking');
  }
}
