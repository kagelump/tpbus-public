// features/home/chrome: the bottom chrome that rides on the zero-state sheet (step 6.2): the `--home-h` and `--sheet-h` heights the FABs,
// the map card and the attribution stand on, and the FABs' fade between mid and full. The stop/route sheet's own ResizeObserver in
// main.ts owns them while that sheet is up.
//
// Moved from main.ts (`homeHeight`) with the body unchanged; main.ts's functions come in through `HomeChromeDeps` under their old names.

import { homeFabFade } from './model';

export interface HomeChromeDeps {
  /** The stop sheet is leaving for the free map (main.ts `sheetLeaving`). */
  sheetLeaving(): boolean;
  /** Re-arm browser Back: a raised sheet is something Back lowers (browser Back needs its spare history entry). */
  syncBrowserBackArmed(): void;
  /** Tell the map where the chrome now stands (main.ts `pushMapChrome`). */
  pushMapChrome(): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class HomeChrome {
  constructor(private readonly d: HomeChromeDeps) {}

  /** The sheet moved: FABs, the map card and the attribution ride on it; the FABs fade out between mid and full. */
  height(h: number, p: number, settled = true): void {
    const d = this.d;
    if (settled) d.syncBrowserBackArmed(); // a raised sheet is something Back lowers (browser Back needs its spare history entry)
    const root = document.documentElement.style;
    root.setProperty('--home-h', `${Math.round(h)}px`);
    if (!$('sheet').hidden && !d.sheetLeaving()) return; // the stop/route sheet owns --sheet-h and the FABs while it is up
    root.setProperty('--sheet-h', `${Math.round(h)}px`);
    const t = homeFabFade(h, p),
      fabs = $('fabs');
    fabs.style.opacity = t ? String(1 - t) : '';
    fabs.classList.toggle('covered', t >= 0.98);
    d.pushMapChrome();
  }
}
