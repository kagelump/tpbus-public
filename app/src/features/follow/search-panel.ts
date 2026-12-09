// features/follow/search-panel: search while riding (Phase 2 step 2.4b). 🔍 opens an opaque full-screen panel over the ride (style.css
// `body.riding.ride-search`). The ride goes on underneath, paused or not, so Cancel has nothing to restore; picking a result ends the ride.
// The panel is not a history frame: Back, Escape and Cancel close it before anything else. Moved from main.ts with the bodies unchanged;
// the search box, its results list and the keypad stay with search (features/search), and bootstrap.ts wires their events here.

import { tr, type Lang } from '../../core/i18n';

/** bootstrap.ts's objects and free functions, under the names the moved bodies use. */
export interface RideSearchDeps {
  /** A ride is on (features/follow's controller). */
  riding(): boolean;
  /** The search box and its results list. */
  readonly qi: HTMLInputElement;
  readonly res: HTMLElement;
  /** The bus layer: covered while the panel is up, so it may sleep. */
  buses(): { setRideCovered(v: boolean): void } | null | undefined;
  searchCtl: { closeTransient(): void };
  /** Keep the results inside the visible part of the screen (search's own fit). */
  fitResults(): void;
  syncBrowserBackArmed(): void;
  announce(text: string): void;
  uiLang(): Lang;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class RideSearchPanel {
  constructor(private readonly d: RideSearchDeps) {}

  /** The panel is up over a ride. */
  active() {
    return this.d.riding() && document.body.classList.contains('ride-search');
  }
  open() {
    const d = this.d;
    if (!d.riding()) return;
    document.body.classList.add('ride-search');
    $('map').inert = true;
    $('sheet').inert = true;
    d.buses()?.setRideCovered(true);
    d.qi.focus(); // synchronously, inside the tap: iOS raises the keyboard only then
    this.fitResults();
    d.syncBrowserBackArmed();
    d.announce(tr(d.uiLang(), '搜尋站牌或路線，跟車仍在進行', 'Search stops or routes. Still following the bus.'));
  }
  /** Leave the panel. `back`: a cancel, which clears the query and returns focus to 🔍; otherwise (a result picked) only the panel goes. */
  close(back = true) {
    const d = this.d;
    if (!document.body.classList.contains('ride-search')) return;
    document.body.classList.remove('ride-search');
    $('map').inert = false;
    $('sheet').inert = false;
    d.buses()?.setRideCovered(false);
    d.res.style.maxHeight = '';
    if (!back) return;
    d.searchCtl.closeTransient();
    d.qi.value = '';
    if (!d.riding()) return;
    $('ride-search').focus({ preventScroll: true });
    const title = $('ride-title').textContent ?? '';
    d.announce(tr(d.uiLang(), `回到跟車視角：${title}`, `Back to following: ${title}`));
  }
  /** iOS overlays the keyboard without resizing the layout: keep the result list inside the visible part of the screen. */
  fitResults() {
    if (this.active()) this.d.fitResults();
  }
}
