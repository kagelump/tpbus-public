// shell/back-handlers: what each Back press closes, in order: the app's table for shell/back-chain. Moved from main.ts's global Escape
// block, its `consumeSystemBack` and `hasSystemBackTarget`, and the search box's Escape callback (step 6.3). One order for every source,
// topmost layer first (#639): an open dialog is above everything, so every Back reaches it first; Android's Back and the browser's are
// the same press. What still differs by source is which layers a press answers (the dashes below), not their order.
//
//   priority  handler          Escape (page)            Escape (search box)   system (Android) and browser Back
//   100       dialog           open dialog: left to it  —                     closes the report sheet or the open dialog
//    95       card-route       cancels the card entry   —                     —
//    90       route-loading    dismisses its loading    —                     —
//    85       map-card         closes it (quietly)      —                     —
//    80       keypad           closes 幹線/更多          closes 幹線/更多       closes 幹線/更多, else puts the keys away
//    70       ride-search      closes it                closes it             closes it
//    60       menu             —                        —                     closes the ⋯ menu
//    50       search           leaves search            leaves search         leaves search (the full-screen panel)
//    40       search-results   closes the dropdown      closes the dropdown   —
//    10       home-raised      —                        —                     lowers the zero-state sheet to peek, or brings
//                                                                                it back to peek from put away (#465)
//     0       router           goBack on search/route/  goBack on search/      goBack while not at the root
//                              stop                     route/stop
//
// bootstrap.ts's objects and functions come in through `BackHandlerDeps` under their old names; read lazily, so the table can be installed
// before the objects it reads exist.

import { systemBackConsumable, type NavigationFrame } from '../core/navigation';
import type { BackChain, BackHandler, BackPress } from './back-chain';

export interface BackHandlerDeps {
  /** The open native `<dialog>` (favourites, About, the report sheet), if any: `document.querySelector('dialog[open]')`. */
  openDialog(): { close(): void } | null;
  /** A stop card's route entry is pending (bootstrap.ts `pendingCardRoute`), and cancelling it. */
  pendingCardRoute(): boolean;
  cancelCardRouteEntry(): void;
  /** features/route's route asked for before the stop data was in (`routeScreen.pendingEntry`), and dismissing its loading. */
  routeLoading(): boolean;
  dismissRouteLoading(): void;
  /** The map card (the ⋯ menu's), once built. */
  mapCard(): { isOpen(): boolean; close(): void } | null;
  /** The bus route keypad (features/search's `RouteKeypad`, by shape): its keys, and the 幹線 picker or 更多 over them. */
  keypad: { readonly visible: boolean; readonly panelOpen: boolean; closePanel(): void; collapse(): void };
  reportSheet(): { readonly isOpen: boolean; close(): void } | null | undefined;
  rideSearchActive(): boolean;
  closeRideSearch(): void;
  settingsMenu: { readonly isOpen: boolean };
  setMenu(open: false, focusBtn: true): void;
  /** features/search's search box controller, by shape. */
  searchCtl: { readonly engaged: boolean; dismiss(focusInput?: boolean): boolean };
  exitSearch(): void;
  /** The zero-state sheet is off peek on the free map (raised, or put away below it), and bringing it to peek. */
  homeRaised(): boolean;
  home: { settle(stop: 1): void };
  router: { readonly mounted: NavigationFrame['kind']; readonly nav: { readonly stack: { readonly length: number } } };
  goBack(): void;
}

export const BACK_PRIORITY = {
  dialog: 100,
  cardRoute: 95,
  routeLoading: 90,
  mapCard: 85,
  keypad: 80,
  rideSearch: 70,
  menu: 60,
  search: 50,
  searchResults: 40,
  homeRaised: 10,
  router: 0,
} as const;

/** The page's own Escape (not the search box's, which never reached the page-level steps). */
const pageEscape = (p: BackPress) => p.source === 'escape' && !p.search;
/** Android's and the browser's Back. */
const systemBack = (p: BackPress) => p.source !== 'escape';

/** Register the app's Back handlers on `chain`. Returns a function that removes them. */
export function installBackHandlers(chain: BackChain, d: BackHandlerDeps): () => void {
  const handlers: BackHandler[] = [
    // An open native <dialog> (favourites, About, the report sheet) is modal, so it is the topmost layer for every press. It handles its
    // own Escape (the page leaves the key alone); Android's and the browser's Back close it, the report sheet through its own close.
    {
      id: 'dialog',
      priority: BACK_PRIORITY.dialog,
      active: p => !p.search && !!d.openDialog(),
      handle: p => {
        if (p.source === 'escape') return 'quiet';
        const report = d.reportSheet();
        if (report?.isOpen) report.close();
        else d.openDialog()?.close();
        return true;
      },
    },
    {
      id: 'card-route',
      priority: BACK_PRIORITY.cardRoute,
      active: p => pageEscape(p) && d.pendingCardRoute(),
      handle: () => (d.cancelCardRouteEntry(), true),
    },
    {
      id: 'route-loading',
      priority: BACK_PRIORITY.routeLoading,
      active: p => pageEscape(p) && d.routeLoading(),
      handle: () => (d.dismissRouteLoading(), true),
    },
    // priority: dialog (its own handler) > map card > overlays/destinations; the key's default is left alone, as before
    {
      id: 'map-card',
      priority: BACK_PRIORITY.mapCard,
      active: p => pageEscape(p) && !!d.mapCard()?.isOpen(),
      handle: () => (d.mapCard()?.close(), 'quiet'),
    },
    // Escape closes the 幹線 picker or 更多 only (a hardware Escape never put a system keyboard away first); system Back closes them,
    // then puts the keypad away, as Back does a system keyboard. (The panel is open only over the keys; an open dialog is above both.)
    {
      id: 'keypad',
      priority: BACK_PRIORITY.keypad,
      active: p => (p.source === 'escape' ? d.keypad.panelOpen : d.keypad.visible),
      handle: () => {
        if (d.keypad.panelOpen) d.keypad.closePanel();
        else d.keypad.collapse();
        return true;
      },
    },
    // Search while riding: not a history frame, so Back, Escape and Cancel close it before anything else under it.
    {
      id: 'ride-search',
      priority: BACK_PRIORITY.rideSearch,
      active: () => d.rideSearchActive(),
      handle: () => (d.closeRideSearch(), true),
    },
    {
      id: 'menu',
      priority: BACK_PRIORITY.menu,
      active: p => systemBack(p) && d.settingsMenu.isOpen,
      handle: () => (d.setMenu(false, true), true),
    },
    // Back and Escape leave the full-screen panel, as ‹ does.
    { id: 'search', priority: BACK_PRIORITY.search, active: () => d.searchCtl.engaged, handle: () => (d.exitSearch(), true) },
    // Escape closes the results dropdown (a wide screen's, not engaged). It always runs: with no list up it still drops the input's
    // pending debounce and ends the search attempt, then passes the press on.
    {
      id: 'search-results',
      priority: BACK_PRIORITY.searchResults,
      active: p => p.source === 'escape',
      handle: p => d.searchCtl.dismiss(p.search?.focusInput ?? false),
    },
    // Back brings the zero-state sheet to peek before it leaves the app: lowers a raised one, and brings a put-away one back (#465), so
    // the next Back from the root leaves with the sheet where the app starts.
    {
      id: 'home-raised',
      priority: BACK_PRIORITY.homeRaised,
      active: p => systemBack(p) && d.homeRaised(),
      handle: () => (d.home.settle(1), true),
    },
    // One destination back. Escape only on a destination; Android's and the browser's Back only while there is one to go back to (else
    // the press leaves the app or the page: shell/back-chain passes an unowned browser Back on).
    {
      id: 'router',
      priority: BACK_PRIORITY.router,
      active: p => {
        const screen = d.router.mounted;
        if (p.source === 'escape') return screen === 'search' || screen === 'route' || screen === 'stop';
        return systemBackConsumable({ screen, stackDepth: d.router.nav.stack.length });
      },
      handle: () => (d.goBack(), true),
    },
  ];
  const removers = handlers.map(h => chain.register(h));
  return () => removers.forEach(r => r());
}
