// shell/back-chain and shell/back-handlers: every Back press in every state. `spec` below is the rule written out step by step over the
// same recorded state: one stack for every source, topmost layer first (#639), so the page's Escape, Android's Back and the browser's
// Back close the same layer. The chain, its handler table and its bindings (the page's Escape, popstate and Android's
// `tpbus:android-back`) must do exactly that: the same calls in the same order, the same preventDefault, the same cancelled Android
// event and the same spare history entry, in every combination of the overlays and screens. The deliberate differences by source are
// the ones shell/back-handlers lists (the search box's own Escape, the keys, Escape on the free map, the dropdown's debounce).
// The browser flows are route-keypad, back-vs-close, back-restore, stop-route-back, keyboard-journey and back-escape-parity.
import { describe, expect, it } from 'vitest';
import { bindEscape, createBackChain, installSystemBack, type BackChain, type BackWindow } from '../src/shell/back-chain';
import { BACK_PRIORITY, installBackHandlers, type BackHandlerDeps } from '../src/shell/back-handlers';
import { systemBackConsumable, type NavigationFrame } from '../src/core/navigation';

type Screen = NavigationFrame['kind'];
interface State {
  dialog: boolean; // a native <dialog> is open (favourites, About, or the report sheet)
  report: boolean; // the report sheet (a <dialog>: implies `dialog`)
  cardRoute: boolean; // a stop card's route entry is pending
  routeLoading: boolean; // a route asked for before the data was in
  mapCard: boolean;
  keypad: boolean; // the keys are up
  panel: boolean; // the 幹線 picker or 更多 is open over them (implies `keypad`)
  rideSearch: boolean;
  menu: boolean;
  engaged: boolean; // the full-screen search panel
  results: boolean; // the results list is shown (engaged search, as in SearchController)
  pinCard: boolean; // a dropped pin's card
  homeRaised: boolean;
  mounted: Screen;
  stack: number;
}
const ROOT: State = {
  dialog: false,
  report: false,
  cardRoute: false,
  routeLoading: false,
  mapCard: false,
  keypad: false,
  panel: false,
  rideSearch: false,
  menu: false,
  engaged: false,
  results: false,
  pinCard: false,
  homeRaised: false,
  mounted: 'map',
  stack: 0,
};

/** The page's side effects, in order. `dismiss` always records (it drops the input debounce even with no list to close). */
function world(s: State) {
  const calls: string[] = [];
  // bootstrap.ts's keypadEscape and keypadBack, for the rule (the keypad handler does their steps)
  const keypadEscape = () => {
    if (!s.panel) return false;
    calls.push('keypad.closePanel');
    return true;
  };
  const keypadBack = () => {
    if (keypadEscape()) return true;
    if (!s.keypad) return false;
    calls.push('keypad.collapse');
    return true;
  };
  const dismiss = (focusInput = false) => {
    calls.push(`searchCtl.dismiss(${focusInput})`);
    return s.results;
  };
  const deps: BackHandlerDeps = {
    openDialog: () => (s.dialog ? { close: () => calls.push('dialog.close') } : null),
    pendingCardRoute: () => s.cardRoute,
    cancelCardRouteEntry: () => calls.push('cancelCardRouteEntry'),
    routeLoading: () => s.routeLoading,
    dismissRouteLoading: () => calls.push('routeScreen.dismissLoading'),
    mapCard: () => ({ isOpen: () => s.mapCard, close: () => calls.push('mapCard.close') }),
    keypad: {
      get visible() {
        return s.keypad;
      },
      get panelOpen() {
        return s.panel;
      },
      closePanel: () => calls.push('keypad.closePanel'),
      collapse: () => calls.push('keypad.collapse'),
    },
    reportSheet: () => ({ isOpen: s.report, close: () => calls.push('reportSheet.close') }),
    rideSearchActive: () => s.rideSearch,
    closeRideSearch: () => calls.push('closeRideSearch'),
    settingsMenu: {
      get isOpen() {
        return s.menu;
      },
    },
    setMenu: (open, focusBtn) => calls.push(`setMenu(${open}, ${focusBtn})`),
    searchCtl: {
      // As SearchController's: an open list is engaged search.
      get engaged() {
        return s.engaged || s.results;
      },
      dismiss,
    },
    exitSearch: () => calls.push('exitSearch'),
    pinCard: {
      get open() {
        return s.pinCard;
      },
      hide: () => (calls.push('pinCard.hide'), true),
    },
    homeRaised: () => s.homeRaised,
    home: { settle: stop => calls.push(`home.settle(${stop})`) },
    router: {
      get mounted() {
        return s.mounted;
      },
      nav: {
        stack: {
          get length() {
            return s.stack;
          },
        },
      },
    },
    goBack: () => calls.push('goBack'),
  };
  return { calls, deps, keypadEscape, keypadBack, dismiss };
}

/** The rule, step by step: what each press closes in state `s`. */
const spec = {
  /** The page's keydown listener. Returns whether it called preventDefault. */
  pageEscape(s: State, w: ReturnType<typeof world>): boolean {
    if (s.dialog) return false; // native <dialog> (favorites, about) handles its own Escape
    if (s.cardRoute) return (w.deps.cancelCardRouteEntry(), true);
    if (s.routeLoading) return (w.deps.dismissRouteLoading(), true);
    if (s.mapCard) return (w.deps.mapCard()!.close(), false);
    if (w.keypadEscape()) return true;
    if (s.rideSearch) return (w.deps.closeRideSearch(), true);
    if (s.menu) return (w.deps.setMenu(false, true), true);
    if (s.engaged || s.results) return (w.deps.exitSearch(), true);
    w.dismiss(); // no list up (that is engaged search): drops the debounce and passes on
    if (s.pinCard) return (w.deps.pinCard.hide(), true);
    if (s.homeRaised) return (w.deps.home.settle(1), true);
    if (s.mounted === 'search' || s.mounted === 'route' || s.mounted === 'stop') return (w.deps.goBack(), true);
    return false;
  },
  /** SearchController's `escape` dep (its own listener already called preventDefault and stopPropagation): the search layers only. */
  searchEscape(s: State, w: ReturnType<typeof world>, focusInput: boolean) {
    if (w.keypadEscape()) return;
    if (s.rideSearch) return w.deps.closeRideSearch();
    if (s.engaged || s.results) return w.deps.exitSearch();
    w.dismiss(focusInput);
    if (s.mounted === 'search' || s.mounted === 'route' || s.mounted === 'stop') w.deps.goBack();
  },
  /** Whether Android's or the browser's Back has something in the app to close. */
  hasSystemBackTarget(s: State): boolean {
    return (
      s.dialog ||
      s.cardRoute ||
      s.routeLoading ||
      s.mapCard ||
      s.keypad ||
      s.rideSearch ||
      s.menu ||
      s.engaged ||
      s.results ||
      s.pinCard ||
      s.homeRaised ||
      systemBackConsumable({ screen: s.mounted, stackDepth: s.stack })
    );
  },
  /** Android's or the browser's Back, once it has a target: the page's Escape's order, and the keys go away. */
  systemBack(s: State, w: ReturnType<typeof world>) {
    if (s.report) return w.deps.reportSheet()!.close();
    if (s.dialog) return w.deps.openDialog()!.close();
    if (s.cardRoute) return w.deps.cancelCardRouteEntry();
    if (s.routeLoading) return w.deps.dismissRouteLoading();
    if (s.mapCard) return w.deps.mapCard()!.close();
    if (w.keypadBack()) return;
    if (s.rideSearch) return w.deps.closeRideSearch();
    if (s.menu) return w.deps.setMenu(false, true);
    if (s.engaged || s.results) return w.deps.exitSearch();
    if (s.pinCard) return void w.deps.pinCard.hide();
    if (s.homeRaised) return w.deps.home.settle(1);
    w.deps.goBack();
  },
};

/** A window and document that record their listeners, history and dispatched events. */
function fakeWindow(state: unknown = null) {
  const listeners = new Map<string, ((e: never) => void)[]>();
  const history = {
    state,
    pushes: 0,
    backs: 0,
    replaced: [] as string[],
    refuse: false,
    pushState(st: unknown) {
      if (this.refuse) throw new Error('refused');
      this.state = st;
      this.pushes++;
    },
    replaceState(st: unknown, _t: string, url: string) {
      this.state = st;
      this.replaced.push(url);
    },
    back() {
      this.backs++;
    },
  };
  const win = {
    history,
    location: { href: 'https://app.test/?a=1#stop=x', pathname: '/', search: '?a=1' },
    addEventListener: (type: string, fn: (e: never) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
  };
  const fire = (type: string, extra: object = {}) => {
    if (type === 'popstate' && !('forward' in extra)) history.state = null; // a Back has left the spare entry for the one under it
    if (type === 'popstate' && 'forward' in extra) history.state = { tpbusBack: true };
    let prevented = false;
    const e = { ...extra, preventDefault: () => (prevented = true) };
    for (const fn of listeners.get(type) ?? []) fn(e as never);
    return prevented;
  };
  return { win: win as unknown as BackWindow, history, fire };
}

/** The chain as bootstrap.ts builds it, over state `s`: the handler table, the page's Escape and system Back. */
function app(s: State, historyState: unknown = { tpbusBack: true }, nativeOwnsBack?: (owns: boolean) => void) {
  const w = world(s);
  const chain = createBackChain();
  installBackHandlers(chain, w.deps);
  const page = fakeWindow(historyState);
  bindEscape(page.win as unknown as Document, chain, e => e.isComposing === true);
  const system = installSystemBack(page.win, chain, nativeOwnsBack);
  return { w, chain, page, system };
}

const SCREENS: Screen[] = ['map', 'search', 'stop', 'route'];
const FLAGS = [
  'dialog',
  'report',
  'cardRoute',
  'routeLoading',
  'mapCard',
  'keypad',
  'panel',
  'rideSearch',
  'menu',
  'engaged',
  'results',
  'pinCard',
  'homeRaised',
] as const;
/** Every combination of the overlays on every screen, with and without history (the report sheet is a dialog; 幹線 sits on the keys). */
function* allStates(): Generator<State> {
  for (let bits = 0; bits < 1 << FLAGS.length; bits++) {
    const s = { ...ROOT };
    FLAGS.forEach((f, i) => (s[f] = !!(bits & (1 << i))));
    if (s.report && !s.dialog) continue;
    if (s.panel && !s.keypad) continue;
    for (const mounted of SCREENS) for (const stack of [0, 2]) yield { ...s, mounted, stack };
  }
}
const label = (s: State) => `${s.mounted}/${s.stack} ${FLAGS.filter(f => s[f]).join('+') || 'nothing open'}`;

describe('the Back chain follows the rule in every state', () => {
  it('the page Escape: the same calls and preventDefault', () => {
    let n = 0;
    for (const s of allStates()) {
      const was = world(s);
      const wasPrevented = spec.pageEscape(s, was);
      const now = app(s);
      const prevented = now.page.fire('keydown', { key: 'Escape' });
      expect([now.w.calls, prevented], label(s)).toEqual([was.calls, wasPrevented]);
      n++;
    }
    expect(n).toBeGreaterThan(10_000);
  });
  it("the search box's Escape, in the input and in the results", () => {
    for (const s of allStates())
      for (const focusInput of [false, true]) {
        const was = world(s);
        spec.searchEscape(s, was, focusInput);
        const now = app(s);
        now.chain.back({ source: 'escape', search: { focusInput } });
        expect(now.w.calls, `${label(s)} focusInput=${focusInput}`).toEqual(was.calls);
      }
  });
  it("Android's Back: cancelled exactly when the page owned it, with the same calls", () => {
    for (const s of allStates()) {
      const was = world(s);
      const owned = spec.hasSystemBackTarget(s);
      if (owned) spec.systemBack(s, was);
      const now = app(s);
      const cancelled = now.page.fire('tpbus:android-back');
      expect([now.w.calls, cancelled], label(s)).toEqual([was.calls, owned]);
    }
  });
  it("the browser's Back (popstate): Android's calls, the hash dropped, re-armed while Back has a target, else passed on", () => {
    for (const s of allStates()) {
      const was = world(s);
      const owned = spec.hasSystemBackTarget(s);
      if (owned) spec.systemBack(s, was);
      const now = app(s);
      const pushes = now.page.history.pushes;
      now.page.fire('popstate');
      expect(now.w.calls, label(s)).toEqual(was.calls);
      expect(now.page.history.replaced, label(s)).toEqual(['/?a=1']);
      // The re-arm reads the state after the press; the recorded state does not change, so it is the target check before the press.
      expect([now.page.history.pushes - pushes, now.system.armed, now.page.history.backs], label(s)).toEqual(
        owned ? [1, true, 0] : [0, false, 1],
      );
    }
  });
  it('syncBrowserBackArmed (a transition) re-arms a spent entry only while Back has a target', () => {
    for (const target of allStates()) {
      const s = { ...ROOT };
      const now = app(s, null);
      expect(now.page.history.pushes).toBe(1); // installing arms it
      now.page.fire('popstate'); // at the root: spent, not re-armed
      expect([now.page.history.pushes, now.system.armed]).toEqual([1, false]);
      Object.assign(s, target);
      now.system.sync();
      expect([now.page.history.pushes, now.system.armed], label(s)).toEqual(spec.hasSystemBackTarget(s) ? [2, true] : [1, false]);
      now.system.sync(); // armed: never a second entry
      expect(now.page.history.pushes, label(s)).toBe(spec.hasSystemBackTarget(s) ? 2 : 1);
    }
  });
});

/** The readable table: one row per step, with the press that reaches it and what it does. */
type Press = 'escape' | 'search-input' | 'search-results' | 'android' | 'browser';
const ROWS: [string, Partial<State>, Press, string[], { prevented?: boolean; cancelled?: boolean }?][] = [
  // the page's Escape
  ['a dialog handles its own Escape', { dialog: true, panel: true, keypad: true, mounted: 'stop' }, 'escape', [], { prevented: false }],
  ['Escape cancels a card → route entry first', { cardRoute: true, mapCard: true, mounted: 'stop' }, 'escape', ['cancelCardRouteEntry']],
  ["Escape dismisses a route's loading", { routeLoading: true, engaged: true }, 'escape', ['routeScreen.dismissLoading']],
  [
    'Escape closes the map card, leaving the key alone',
    { mapCard: true, panel: true, keypad: true },
    'escape',
    ['mapCard.close'],
    { prevented: false },
  ],
  ['Escape closes 幹線/更多 over the keys', { panel: true, keypad: true, engaged: true }, 'escape', ['keypad.closePanel']],
  ['Escape never puts the keys away', { keypad: true, engaged: true }, 'escape', ['exitSearch']],
  ['Escape closes search while riding', { rideSearch: true, engaged: true, mounted: 'route' }, 'escape', ['closeRideSearch']],
  ['Escape leaves the full-screen search panel', { engaged: true, mounted: 'search', stack: 1 }, 'escape', ['exitSearch']],
  ['Escape closes the results dropdown (engaged search)', { results: true, mounted: 'stop' }, 'escape', ['exitSearch']],
  ['Escape on a stop goes back', { mounted: 'stop', stack: 1 }, 'escape', ['searchCtl.dismiss(false)', 'goBack']],
  ['Escape on a route goes back', { mounted: 'route' }, 'escape', ['searchCtl.dismiss(false)', 'goBack']],
  ['Escape on the search destination goes back', { mounted: 'search' }, 'escape', ['searchCtl.dismiss(false)', 'goBack']],
  [
    'Escape on the free map does nothing, even with history',
    { mounted: 'map', stack: 2 },
    'escape',
    ['searchCtl.dismiss(false)'],
    { prevented: false },
  ],
  // #639 item 2: the layers Back closed and Escape ignored
  ['Escape closes the ⋯ menu', { menu: true, engaged: true, homeRaised: true }, 'escape', ['setMenu(false, true)']],
  ['Escape lowers a raised home sheet', { homeRaised: true, stack: 2 }, 'escape', ['searchCtl.dismiss(false)', 'home.settle(1)']],
  ["Escape closes a dropped pin's card", { pinCard: true, homeRaised: true }, 'escape', ['searchCtl.dismiss(false)', 'pinCard.hide']],
  // the search box's Escape
  ['in the box: 幹線/更多 first', { panel: true, keypad: true, cardRoute: true }, 'search-input', ['keypad.closePanel']],
  [
    'in the box: skips the page-only steps',
    { cardRoute: true, routeLoading: true, mapCard: true, dialog: true, engaged: true },
    'search-input',
    ['exitSearch'],
  ],
  ['in the results: leaves search', { results: true }, 'search-results', ['exitSearch']],
  [
    'in the box with no list: drops the debounce, refocusing from the list',
    { mounted: 'map' },
    'search-results',
    ['searchCtl.dismiss(true)'],
  ],
  ['in the box on a route with nothing open: back', { mounted: 'route', stack: 1 }, 'search-input', ['searchCtl.dismiss(false)', 'goBack']],
  // Android's Back
  ['Android: 幹線/更多 first', { panel: true, keypad: true, engaged: true }, 'android', ['keypad.closePanel'], { cancelled: true }],
  ['Android: then the keys go away', { keypad: true, engaged: true }, 'android', ['keypad.collapse'], { cancelled: true }],
  [
    'Android: a dialog over the keys closes the report sheet',
    { dialog: true, report: true, keypad: true },
    'android',
    ['reportSheet.close'],
    { cancelled: true },
  ],
  [
    'Android: a dialog over ride search closes first (#639)',
    { dialog: true, rideSearch: true, mounted: 'route' },
    'android',
    ['dialog.close'],
    { cancelled: true },
  ],
  [
    'Android: a dialog over 幹線/更多 closes first',
    { dialog: true, panel: true, keypad: true },
    'android',
    ['dialog.close'],
    { cancelled: true },
  ],
  ['Android: a dialog', { dialog: true, menu: true }, 'android', ['dialog.close'], { cancelled: true }],
  ['Android: the ⋯ menu', { menu: true, engaged: true }, 'android', ['setMenu(false, true)'], { cancelled: true }],
  ['Android: the full-screen search panel', { engaged: true, homeRaised: true }, 'android', ['exitSearch'], { cancelled: true }],
  ["Android: a dropped pin's card on the free map", { pinCard: true }, 'android', ['pinCard.hide'], { cancelled: true }],
  ["Android: a dropped pin's card before its stop", { pinCard: true, mounted: 'stop' }, 'android', ['pinCard.hide'], { cancelled: true }],
  ["Android: the menu over a pin's card first", { pinCard: true, menu: true }, 'android', ['setMenu(false, true)'], { cancelled: true }],
  ['Android: a raised home sheet goes to peek', { homeRaised: true }, 'android', ['home.settle(1)'], { cancelled: true }],
  ['Android: a stop goes back', { mounted: 'stop' }, 'android', ['goBack'], { cancelled: true }],
  ['Android: the free map with history goes back', { stack: 2 }, 'android', ['goBack'], { cancelled: true }],
  ['Android: the root leaves the app', {}, 'android', [], { cancelled: false }],
  // #639 item 1: the layers Escape closed and Back ignored
  [
    'Android: a card → route entry first',
    { cardRoute: true, routeLoading: true, mapCard: true, mounted: 'stop' },
    'android',
    ['cancelCardRouteEntry'],
    { cancelled: true },
  ],
  [
    "Android: a route's loading",
    { routeLoading: true, mapCard: true, engaged: true },
    'android',
    ['routeScreen.dismissLoading'],
    { cancelled: true },
  ],
  [
    'Android: the map card, before the keys',
    { mapCard: true, panel: true, keypad: true },
    'android',
    ['mapCard.close'],
    { cancelled: true },
  ],
  ['Android: the results dropdown (engaged search)', { results: true, homeRaised: true }, 'android', ['exitSearch'], { cancelled: true }],
  // the browser's Back
  ['browser: the root passes the press on (#639)', {}, 'browser', []],
  ['browser: a raised home sheet goes to peek', { homeRaised: true }, 'browser', ['home.settle(1)']],
  ['browser: a card → route entry', { cardRoute: true, mounted: 'stop' }, 'browser', ['cancelCardRouteEntry']],
  ["browser: a route's loading", { routeLoading: true }, 'browser', ['routeScreen.dismissLoading']],
  ["browser: a dropped pin's card", { pinCard: true }, 'browser', ['pinCard.hide']],
  ['browser: the map card', { mapCard: true }, 'browser', ['mapCard.close']],
  ['browser: the results dropdown (engaged search)', { results: true }, 'browser', ['exitSearch']],
  [
    'browser: a dialog over ride search closes first (#639)',
    { dialog: true, rideSearch: true, mounted: 'route' },
    'browser',
    ['dialog.close'],
  ],
];

describe('the Back table', () => {
  it.each(ROWS)('%s', (_name, partial, press, calls, expected = {}) => {
    const s = { ...ROOT, ...partial };
    const now = app(s);
    let prevented: boolean | undefined;
    if (press === 'escape') prevented = now.page.fire('keydown', { key: 'Escape' });
    else if (press === 'search-input' || press === 'search-results')
      now.chain.back({ source: 'escape', search: { focusInput: press === 'search-results' } });
    else if (press === 'android') prevented = now.page.fire('tpbus:android-back');
    else now.page.fire('popstate');
    expect(now.w.calls).toEqual(calls);
    if (expected.prevented !== undefined) expect(prevented).toBe(expected.prevented);
    if (expected.cancelled !== undefined) expect(prevented).toBe(expected.cancelled);
    if (press === 'escape' && expected.prevented === undefined) expect(prevented).toBe(true);
  });
});

describe('the chain', () => {
  const handler = (id: string, priority: number, take: boolean | 'quiet' = true, log: string[] = []) => ({
    id,
    priority,
    active: () => true,
    handle: () => (log.push(id), take),
  });
  it('runs the highest priority first, equal priorities in registration order, and passes on a declined press', () => {
    const log: string[] = [];
    const chain: BackChain = createBackChain();
    chain.register(handler('low', 1, true, log));
    chain.register(handler('b', 5, false, log));
    chain.register(handler('a', 5, false, log));
    chain.register(handler('high', 9, false, log));
    expect(chain.back({ source: 'system' })).toEqual({ id: 'low', quiet: false });
    expect(log).toEqual(['high', 'b', 'a', 'low']);
    expect(chain.peek({ source: 'system' })?.id).toBe('high');
  });
  it('unregisters, refuses a duplicate id and reports a quiet take', () => {
    const chain = createBackChain();
    const off = chain.register(handler('x', 1, 'quiet'));
    expect(() => chain.register(handler('x', 2))).toThrow(/duplicate/);
    expect(chain.back({ source: 'escape' })).toEqual({ id: 'x', quiet: true });
    off();
    expect(chain.back({ source: 'escape' })).toBeNull();
    expect(chain.peek({ source: 'escape' })).toBeNull();
  });
  it('the table is in the documented order', () => {
    const chain = createBackChain();
    installBackHandlers(chain, world({ ...ROOT, mounted: 'stop' }).deps);
    const order = Object.values(BACK_PRIORITY);
    expect([...order].sort((a, b) => b - a)).toEqual(order);
  });
});

describe('the bindings', () => {
  it('leave an input method’s Escape and other keys alone', () => {
    const now = app({ ...ROOT, mounted: 'stop' });
    expect(now.page.fire('keydown', { key: 'Escape', isComposing: true })).toBe(false);
    expect(now.page.fire('keydown', { key: 'Enter' })).toBe(false);
    expect(now.w.calls).toEqual([]);
  });
  it('arm the spare entry on install unless the page already has it, and survive a shell that refuses it', () => {
    expect(app(ROOT, { tpbusBack: true }).page.history.pushes).toBe(0);
    const fresh = app(ROOT, null);
    expect([fresh.page.history.pushes, fresh.system.armed]).toEqual([1, true]);
    const refusing = fakeWindow(null);
    refusing.history.refuse = true;
    const system = installSystemBack(refusing.win, createBackChain());
    expect(system.armed).toBe(false);
  });
});

describe('#639: one order for every Back', () => {
  it('a dialog over ride search: every source reaches the dialog first, and the next system Back closes ride search', () => {
    const s = { ...ROOT, dialog: true, rideSearch: true, mounted: 'route' as Screen };
    const escape = app(s);
    expect(escape.page.fire('keydown', { key: 'Escape' })).toBe(false); // left to the dialog, which closes on its own Escape
    expect(escape.w.calls).toEqual([]);
    for (const press of ['android', 'browser'] as const) {
      const now = app({ ...s });
      if (press === 'android') now.page.fire('tpbus:android-back');
      else now.page.fire('popstate');
      expect(now.w.calls, press).toEqual(['dialog.close']);
    }
    const after = app({ ...s, dialog: false });
    after.page.fire('tpbus:android-back');
    expect(after.w.calls).toEqual(['closeRideSearch']);
  });
  it('browser Back after ✕ leaves in one press: the entry armed for the stop owns nothing once the stop is closed', () => {
    const s: State = { ...ROOT, mounted: 'stop', stack: 0 };
    const now = app(s, null);
    expect(now.system.armed).toBe(true);
    Object.assign(s, { mounted: 'map' }); // ✕: no Back press, so the entry stays armed
    now.system.sync(); // a transition never disarms
    expect(now.system.armed).toBe(true);
    now.page.fire('popstate');
    expect(now.w.calls).toEqual([]); // no no-op goBack
    expect([now.page.history.backs, now.system.armed]).toEqual([1, false]); // passed on to the browser: the page is left
  });
  it('a tap that opens a layer (the map card) re-arms the spent entry, so the next browser Back closes it', async () => {
    const s: State = { ...ROOT };
    const now = app(s, null);
    now.page.fire('popstate'); // at the root: spent, passed on
    expect(now.system.armed).toBe(false);
    s.mapCard = true; // the tap's own handler opened the card
    now.page.fire('click');
    await new Promise(r => setTimeout(r, 0));
    expect(now.system.armed).toBe(true);
    now.page.fire('popstate');
    expect(now.w.calls).toEqual(['mapCard.close']);
  });
  it('Escape, Android Back and browser Back close the same layer in every state (Escape on the free map aside)', () => {
    for (const s of allStates()) {
      if (s.mounted === 'map' && !spec.hasSystemBackTarget({ ...s, stack: 0 })) continue; // item 3: Escape stays a no-op there
      if (s.dialog) continue; // a dialog closes on its own Escape
      if (s.keypad && !s.panel && !s.cardRoute && !s.routeLoading && !s.mapCard) continue; // Back puts the keys away; Escape never does
      const escape = app(s);
      escape.page.fire('keydown', { key: 'Escape' });
      const back = app(s);
      back.page.fire('tpbus:android-back');
      // Escape passes through the dropdown's step (a debounce drop, no list up) on its way down; Back has no such step.
      const strip = (c: string[]) => c.filter(x => x !== 'searchCtl.dismiss(false)');
      expect(strip(escape.w.calls), label(s)).toEqual(strip(back.w.calls));
    }
  });
  it('Forward onto a spare entry whose marker the app replaced is no Back either', () => {
    const s: State = { ...ROOT, mounted: 'stop' };
    const now = app(s, null);
    now.w.deps.goBack = () => (now.w.calls.push('goBack'), Object.assign(s, { mounted: 'map' }));
    now.page.fire('popstate'); // Back: spent, the stop goes, and at the root the entry is not re-armed
    expect([now.w.calls, now.system.armed]).toEqual([['goBack'], false]);
    now.page.fire('popstate'); // Forward onto the old spare entry, its state replaced with null by the stop screen
    expect(now.w.calls).toEqual(['goBack']);
    expect([now.system.armed, now.page.history.backs]).toEqual([true, 0]);
  });
  it('Forward onto the spare entry is no Back: nothing runs and the entry counts as armed again', () => {
    const now = app({ ...ROOT, mounted: 'stop' }, null);
    now.page.fire('popstate');
    expect(now.w.calls).toEqual(['goBack']);
    const pushes = now.page.history.pushes;
    now.page.fire('popstate', { forward: true });
    expect(now.w.calls).toEqual(['goBack']);
    expect([now.system.armed, now.page.history.pushes, now.page.history.backs]).toEqual([true, pushes, 0]);
  });
});

describe("the native shell's Back (#639)", () => {
  it('is told on install, on a transition and after each Android Back, only when the answer changes', () => {
    const told: boolean[] = [];
    const s: State = { ...ROOT };
    const now = app(s, null, owns => told.push(owns));
    expect(told).toEqual([false]); // the root: Android's predictive Back may preview going home
    now.system.sync();
    expect(told).toEqual([false]);
    Object.assign(s, { mounted: 'stop' });
    now.system.sync();
    expect(told).toEqual([false, true]);
    // The Back takes the stop; the recorded state is the page's, so model goBack's effect before the listener asks again.
    now.w.deps.goBack = () => Object.assign(s, { mounted: 'map' });
    expect(now.page.fire('tpbus:android-back')).toBe(true);
    expect(told).toEqual([false, true, false]);
  });
  it('is told after an input that closed something some other way (a tap on ✕, a dialog closing), once per burst', async () => {
    const told: boolean[] = [];
    const s: State = { ...ROOT, dialog: true };
    const now = app(s, null, owns => told.push(owns));
    expect(told).toEqual([true]);
    s.dialog = false;
    now.page.fire('close');
    now.page.fire('click');
    now.page.fire('pointerup');
    expect(told).toEqual([true]); // not yet: after the input's own handlers have run
    await new Promise(r => setTimeout(r, 0));
    expect(told).toEqual([true, false]);
  });
  it('is asked again after a failed call', async () => {
    const told: boolean[] = [];
    const s: State = { ...ROOT };
    let fail = true;
    const now = app(s, null, owns => (told.push(owns), fail ? Promise.reject(new Error('no')) : Promise.resolve()));
    await Promise.resolve();
    await Promise.resolve();
    fail = false;
    now.system.sync();
    expect(told).toEqual([false, false]);
    now.system.sync();
    expect(told).toEqual([false, false]);
  });
  it('is never told without a native shell', () => {
    const now = app({ ...ROOT });
    expect(() => now.page.fire('click')).not.toThrow();
  });
});
