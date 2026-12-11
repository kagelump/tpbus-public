// shell/back-chain: the one way into Back (step 6.3, docs/architecture/app-shell.md#the-back-chain). Every Back press, whatever
// gesture or key made it, is a `BackPress` handed to one ordered chain of handlers: each overlay or screen registers what it closes
// (shell/back-handlers holds the app's table) and the highest active handler takes the press. It replaced main.ts's global Escape block,
// its system-Back block (the browser's spare history entry and Android's `tpbus:android-back`) and the search box's own Escape chain.
//
// The sources: `escape` (a hardware Escape: the page's listener here, or the search box's own, which marks its press with `search`),
// `system` (Android's Back, which MainActivity asks the page about first) and `browser` (popstate: the browser's or WebView's Back, which
// consumed the spare entry). The handlers answer `system` and `browser` alike. A native gesture plugs in as another caller of the same two
// methods: `peek` says whether the app owns the press, so the platform is told it ahead of the gesture (`installSystemBack` keeps Android's
// Back callback enabled only while `peek('system')` finds something, so its predictive Back previews going home otherwise), and `back`
// runs it. An iOS edge swipe would be a `system` press.
//
// The chain is pure over what it is given: the bindings at the bottom take the window and document they listen on.

export type BackSource = 'escape' | 'system' | 'browser';

export interface BackPress {
  readonly source: BackSource;
  /** Escape from the search box's own listener: in its input (`focusInput` false) or its results list (true). */
  readonly search?: { readonly focusInput: boolean };
}

export interface BackHandler {
  readonly id: string;
  /** Higher runs first. */
  readonly priority: number;
  /** Whether this handler has something to close for this press. Cheap and without side effects: `peek` asks it. */
  active(press: BackPress): boolean;
  /** Take the press. `false` passes it on (a step that tried and found nothing to close); `'quiet'` takes it but leaves the key's
   *  default action alone (the native dialog's own Escape, the map card's). */
  handle(press: BackPress): boolean | 'quiet';
}

/** Which handler took a press, and whether the key's default action is left alone. */
export interface BackTaken {
  readonly id: string;
  readonly quiet: boolean;
}

export interface BackChain {
  /** Add a handler; the returned function removes it. */
  register(h: BackHandler): () => void;
  /** The handler that would take this press, without running anything, or null when the app has nothing to close (Android then
   *  leaves the app). Exact for `system` and `browser` presses, whose handlers never pass a press on once active. */
  peek(press: BackPress): BackHandler | null;
  /** Run the press down the chain: the first active handler that takes it, or null when none did. */
  back(press: BackPress): BackTaken | null;
}

export function createBackChain(): BackChain {
  const handlers: BackHandler[] = [];
  return {
    register(h) {
      if (handlers.some(x => x.id === h.id)) throw new Error(`back-chain: duplicate handler ${h.id}`);
      // Stable: equal priorities keep their registration order.
      const at = handlers.findIndex(x => x.priority < h.priority);
      handlers.splice(at < 0 ? handlers.length : at, 0, h);
      return () => {
        const i = handlers.indexOf(h);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    peek(press) {
      return handlers.find(h => h.active(press)) ?? null;
    },
    back(press) {
      for (const h of [...handlers]) {
        if (!h.active(press)) continue;
        const r = h.handle(press);
        if (r !== false) return { id: h.id, quiet: r === 'quiet' };
      }
      return null;
    },
  };
}

/** The page's hardware Escape. `isImeKey` (ui/focus) leaves an input method's own Escape to it. */
export function bindEscape(doc: Pick<Document, 'addEventListener'>, chain: BackChain, isImeKey: (e: KeyboardEvent) => boolean) {
  doc.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || isImeKey(e)) return;
    const taken = chain.back({ source: 'escape' });
    if (taken && !taken.quiet) e.preventDefault();
  });
}

/** The window a system Back reaches: its history (for the spare entry), its location and its events. */
export type BackWindow = Pick<Window, 'addEventListener'> & {
  readonly history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'back'>;
  readonly location: Pick<Location, 'href' | 'pathname' | 'search'>;
};

export interface SystemBack {
  /** Keep the spare browser history entry while Back has something in the app to close (a new destination or overlay re-arms it), and
   *  tell the native shell whether the app owns its Back. */
  sync(): void;
  /** Whether the spare entry is in place. */
  readonly armed: boolean;
}

/** Inputs after which what Back would close may have changed: a tap, a key, a dialog's close (it does not bubble, so it is captured) and
 *  the end of an animated close. Each schedules one `sync`: the spare entry is re-armed for a layer the input opened (the map card, a
 *  pending card entry, a loading route) and the native shell is told. */
const CHANGE_EVENTS = ['click', 'pointerup', 'keyup', 'close', 'transitionend'] as const;

/**
 * The browser's and Android's Back: one `system` press, run down the same chain. One spare browser history entry makes a browser or
 * WebView Back land in the app (popstate) and run the chain; it is re-armed only while the chain still has something to close, so at the
 * true root (the free map, no history, no overlay) the spent entry is not replaced and the browser or WebView handles the next Back
 * (leaving the page). A browser Back that spends an entry the app no longer needs (armed for an overlay that has since closed another way,
 * such as ✕) owns nothing, so it is passed on to the browser: one press leaves, never a swallowed no-op. Android's Back asks the page
 * first (MainActivity's `tpbus:android-back`): the event is cancelled only when the chain takes it, and an uncancelled one leaves the app.
 * `nativeOwnsBack`, when the shell has one, is told whether the chain has anything to close, so the platform's own Back (Android's
 * predictive Back) is taken by the app only then and otherwise previews and performs going home. Both are brought up to date after a
 * transition (`sync`), a Back, or an input that may have opened or closed something; a layer that opens without an input must call
 * `sync`. Arms the entry now.
 */
export function installSystemBack(
  win: BackWindow,
  chain: BackChain,
  nativeOwnsBack?: (owns: boolean) => void | Promise<unknown>,
): SystemBack {
  /** Whether the spare entry is currently present: a system Back consumes it until a transition re-arms it. */
  let armed = win.history.state?.tpbusBack === true;
  const ensureArmed = () => {
    if (armed) return;
    try {
      win.history.pushState({ tpbusBack: true }, '', win.location.href);
      armed = true;
    } catch {
      /* file/native shells may refuse */
    }
  };
  const system: BackPress = { source: 'system' };
  /** What the native shell was last told (unknown until the first publish: the shell starts out owning Back, the safe default). */
  let published: boolean | undefined;
  const publish = () => {
    if (!nativeOwnsBack) return;
    const owns = !!chain.peek(system);
    if (owns === published) return;
    published = owns;
    // A shell that failed to take the answer is asked again at the next check.
    Promise.resolve(nativeOwnsBack(owns)).catch(() => {
      if (published === owns) published = undefined;
    });
  };
  const sync = () => {
    if (chain.peek(system)) ensureArmed();
    publish();
  };
  let pending: ReturnType<typeof setTimeout> | undefined;
  const syncSoon = () => {
    if (pending !== undefined) return;
    pending = setTimeout(() => {
      pending = undefined;
      sync();
    }, 0);
  };
  ensureArmed();
  publish();
  for (const type of CHANGE_EVENTS) win.addEventListener(type, syncSoon, true);
  win.addEventListener('popstate', () => {
    // A Back always leaves the spare entry. Arriving while it was already spent (or onto an entry still marked as it) is a Forward
    // onto it: it is in place again, and this was no Back. The marker alone cannot tell, as the app's own replaceState calls drop it.
    if (!armed || win.history.state?.tpbusBack === true) {
      armed = true;
      return;
    }
    armed = false; // this system Back consumed the spare entry
    const url = win.location.pathname + win.location.search; // never re-arm with a deep-link stop hash
    try {
      win.history.replaceState(null, '', url);
    } catch {
      /* ignore */
    }
    if (!chain.back({ source: 'browser' })) {
      // Nothing in the app to close: the entry was left armed after its overlay closed some other way. This press is the browser's.
      win.history.back();
      return;
    }
    // Re-arm only while Back still has an app-internal destination or overlay to consume. At the
    // true root (free map, empty history, no overlay) the spent entry is not replaced, so the
    // browser/WebView handles the next Back — leaving the page or exiting the app — instead of
    // every Back being swallowed and re-armed forever. The next navigation re-arms it.
    sync();
  });
  // MainActivity asks the page first; cancel only if it actually owns this Back press.
  win.addEventListener('tpbus:android-back', event => {
    if (chain.peek(system)) {
      event.preventDefault();
      chain.back(system);
    }
    publish();
  });
  return {
    sync,
    get armed() {
      return armed;
    },
  };
}
