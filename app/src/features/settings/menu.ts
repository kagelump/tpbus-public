// features/settings/menu: the ⋯ menu on the search bar (Phase 2 step 2.1c): opening and closing it, its keyboard, an outside tap, and
// the Settings page's switches (live buses, 3D buses, low-power follow). The items that open something elsewhere (規劃路線, 收藏站牌,
// Settings, About, the report sheet) have their own listeners; the menu only closes as they act. Listeners are added by `mount`, which bootstrap.ts
// calls where they were registered before. The DOM binding holds no state: the menu's open state is its `hidden` attribute.

import { onOutsideTouch } from '../../ui/outside-touch';
import { cancelLeave, isLeaving, playLeave } from '../../ui/motion';
import type { Settings } from '../../core/settings';
import { menuStep, toggledSetting, type MenuToggle } from './model';

export interface SettingsMenuDeps {
  /** The element with this id (bootstrap.ts's `$`). */
  el<T extends HTMLElement = HTMLElement>(id: string): T;
  doc: Document;
  settings: { get(): Readonly<Settings>; set<K extends keyof Settings>(k: K, v: Settings[K]): void };
  /** Opening the menu closes search's transient panels (the keypad picker). */
  closeTransient(): void;
  /** An open menu is a Back target: keep the spare browser history entry. */
  syncBrowserBackArmed(): void;
  /** Focus without a focus ring after a pointer (ui/focus' `focusQuietly`). */
  focusQuietly(el: HTMLElement): void;
  /** Whether the report entry is offered: without a report sheet its hidden item is skipped by the arrow keys. */
  hasReport(): boolean;
  /** The next animation frame (requestAnimationFrame). */
  frame(f: () => void): void;
}

/** The switch buttons and the setting each flips. */
const TOGGLES: readonly [string, MenuToggle][] = [
  ['busesbtn', 'showBuses'],
  ['lowpowerbtn', 'lowPowerRide'],
  ['bus3dbtn', 'bus3d'],
  ['metrobtn', 'showMetro'],
];

export class SettingsMenu {
  constructor(private readonly deps: SettingsMenuDeps) {}

  private get menu() {
    return this.deps.el('menu');
  }
  private get button() {
    return this.deps.el<HTMLButtonElement>('menubtn');
  }

  get isOpen(): boolean {
    return !this.menu.hidden && !isLeaving(this.menu);
  }

  /** Open or close the menu; closing with `focusButton` (Escape, Back) returns focus to ⋯. */
  set(open: boolean, focusButton = false): void {
    // It grows out of ⋯ as it opens and shrinks back as it closes (style.css #menu); closing, it takes no taps while it goes.
    if (open) {
      cancelLeave(this.menu);
      this.menu.hidden = false;
    } else if (this.isOpen) playLeave(this.menu, () => (this.menu.hidden = true));
    this.button.setAttribute('aria-expanded', String(open));
    if (open) {
      this.deps.closeTransient();
      this.menu.querySelector<HTMLElement>('button')?.focus();
      this.deps.syncBrowserBackArmed();
    } else if (focusButton) this.button.focus();
  }

  /** Flip a switch's setting (the settings subscription applies it). 3D buses do nothing until live buses are on. */
  toggle(key: MenuToggle): void {
    const s = this.deps.settings;
    const next = toggledSetting(key, s.get());
    if (next !== undefined) s.set(key, next);
  }

  /** The menu's own listeners. */
  mountMenu(): void {
    const { doc } = this.deps,
      menu = this.menu,
      btn = this.button;
    btn.addEventListener('click', () => this.set(!this.isOpen));
    menu.addEventListener('menuclose', () => this.set(false));
    menu.addEventListener('click', e => {
      if (!(e.target as HTMLElement).closest('button')) return;
      this.set(false);
      // When the item moved focus nowhere (收藏站牌 after a tap), focus must not stay on the hidden item, i.e. <body>:
      // it goes back to ⋯, as Escape does. An item that put focus somewhere (a page, the 收藏 tab) keeps it there.
      this.deps.frame(() => {
        const a = doc.activeElement;
        if (!a || a === doc.body || menu.contains(a)) this.deps.focusQuietly(btn);
      });
    });
    menu.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.set(false, true);
        return;
      }
      const items = [...menu.querySelectorAll<HTMLElement>('button')].filter(
          item => this.deps.hasReport() || !item.classList.contains('report-entry'),
        ),
        next = menuStep(items.indexOf(doc.activeElement as HTMLElement), items.length, e.key);
      if (next === null) return;
      e.preventDefault();
      items[next]?.focus();
    });
    onOutsideTouch(doc, t => {
      if (this.isOpen && !t.closest('#menu, #menubtn')) this.set(false);
    });
  }

  /** The switches' listeners (registered where the old ones were, after the menu items'). */
  mountToggles(): void {
    for (const [id, key] of TOGGLES) this.deps.el(id).addEventListener('click', () => this.toggle(key));
  }
}
