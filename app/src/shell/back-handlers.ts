// shell/back-handlers: what each Back press closes, in order: the app's table for shell/back-chain. Moved from main.ts's global Escape
// block, its `consumeSystemBack` and `hasSystemBackTarget`, and the search box's Escape callback (step 6.3). One stack for every source,
// topmost layer first (#639): the page's Escape, Android's Back and the browser's Back walk the same layers in the same order and close
// the same one. What still differs by source is narrow and on purpose (the notes below the table).
//
//   priority  handler          closes
//   100       dialog           the report sheet or the open dialog (a dialog closes on its own Escape: the page leaves the key alone)
//    95       card-route       a stop card's pending route entry
//    90       route-loading    a route's loading
//    85       map-card         the map card (Escape leaves the key alone, as before)
//    80       keypad           幹線/更多 over the keys; Back (not Escape) then puts the keys away
//    70       ride-search      search while riding
//    60       menu             the ⋯ menu
//    50       search           the full-screen search panel
//    40       search-results   the results dropdown's pending debounce (Escape only; an open list is engaged search, above)
//    30       pin-card         a dropped pin's card (with focus in it, its own Escape closes it first)
//    10       home-raised      lowers the zero-state sheet to peek, or brings it back to peek from put away (#465)
//     0       router           goBack: Escape on search/route/stop; Back while not at the root
//
// Where sources differ:
// - Escape in the search box (its own listener, `press.search`) is the focused layer's key: it answers only the search layers (keypad,
//   ride search, the panel, the dropdown) and the router, never the page's overlays it is not in (a dialog, the map card, the menu, the
//   home sheet, a pending card entry or loading route).
// - Escape never puts the keys away (a hardware Escape never put a system keyboard away first); Back does, as it does a system keyboard.
// - Escape on the free map does nothing, even with history (#639 item 3): on the web, Escape leaving the page's history is unexpected.
//   Back goes back there, and at the root leaves the app or the page.
// - Escape always reaches the dropdown's step: with no list up it still drops the input's pending debounce and ends the search attempt,
//   then passes the press on. Back has no debounce to drop, so `peek` stays exact for system presses.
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
  /** The dropped pin's card (features/plan's `PinCard`, by shape). */
  pinCard: { readonly open: boolean; hide(): boolean };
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
  pinCard: 30,
  homeRaised: 10,
  router: 0,
} as const;

/** Any press but the search box's own Escape, which answers only the search layers and the router. */
const page = (p: BackPress) => !p.search;

/** Register the app's Back handlers on `chain`. Returns a function that removes them. */
export function installBackHandlers(chain: BackChain, d: BackHandlerDeps): () => void {
  const handlers: BackHandler[] = [
    // An open native <dialog> (favourites, About, the report sheet) is modal, so it is the topmost layer for every press. It handles its
    // own Escape (the page leaves the key alone); Android's and the browser's Back close it, the report sheet through its own close.
    {
      id: 'dialog',
      priority: BACK_PRIORITY.dialog,
      active: p => page(p) && !!d.openDialog(),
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
      active: p => page(p) && d.pendingCardRoute(),
      handle: () => (d.cancelCardRouteEntry(), true),
    },
    {
      id: 'route-loading',
      priority: BACK_PRIORITY.routeLoading,
      active: p => page(p) && d.routeLoading(),
      handle: () => (d.dismissRouteLoading(), true),
    },
    // Escape's default is left alone, as before.
    {
      id: 'map-card',
      priority: BACK_PRIORITY.mapCard,
      active: p => page(p) && !!d.mapCard()?.isOpen(),
      handle: p => (d.mapCard()?.close(), p.source === 'escape' ? 'quiet' : true),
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
      // Escape with focus in the menu never gets here: features/settings closes it and stops the key.
      active: p => page(p) && d.settingsMenu.isOpen,
      handle: () => (d.setMenu(false, true), true),
    },
    // Back and Escape leave the full-screen panel, as ‹ does.
    { id: 'search', priority: BACK_PRIORITY.search, active: () => d.searchCtl.engaged, handle: () => (d.exitSearch(), true) },
    // The results dropdown. Escape always runs this step (see the notes above). Back never needs it: search is engaged while the list is
    // up, so the search step above closes it first (for Escape too, as before).
    {
      id: 'search-results',
      priority: BACK_PRIORITY.searchResults,
      active: p => p.source === 'escape',
      handle: p => d.searchCtl.dismiss(p.search?.focusInput ?? false),
    },
    // Below the menu and search, which open over it; above the home sheet and the screen it was dropped on. Not a history frame.
    {
      id: 'pin-card',
      priority: BACK_PRIORITY.pinCard,
      active: p => page(p) && d.pinCard.open,
      handle: () => d.pinCard.hide(),
    },
    // Back and Escape bring the zero-state sheet to peek before anything goes back or leaves: lower a raised one, and bring a put-away one
    // back (#465), so the next Back from the root leaves with the sheet where the app starts.
    {
      id: 'home-raised',
      priority: BACK_PRIORITY.homeRaised,
      active: p => page(p) && d.homeRaised(),
      handle: () => (d.home.settle(1), true),
    },
    // One destination back. Escape only on a destination (never the free map: see the notes above); Android's and the browser's Back only
    // while there is one to go back to (else the press leaves the app or the page: shell/back-chain passes an unowned browser Back on).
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
