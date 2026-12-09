// features/settings/view: the DOM binding of the ⋯ menu's dialogs (Phase 2 step 2.1a): Experiments with its Features and Debug tabs,
// Map colours, and About (with the hidden version-line taps that switch the update channel). It renders with ui/ and turns DOM events
// into the controller's actions. Listeners are added by `mount`, which bootstrap.ts calls where they were registered before.
//
// Deviation from the feature anatomy (docs/architecture/app-shell.md#anatomy-of-a-feature-module): the view keeps each dialog's
// opener, the element focus returns to when it closes. Openers are DOM elements and only the DOM binding can use them; a React Native
// view would keep its own. Everything else it shows comes from the controller and the injected getters. `mount` has no `unmount`: the
// dialogs live as long as the page (recorded in the migration plan, with the controller's methods in place of `dispatch`).

import type { Lang } from '../../core/i18n';
import { tr } from '../../core/i18n';
import type { Settings } from '../../core/settings';
import { renderAboutHtml } from '../../ui/about';
import { focusControl, restoreFocus, snapshotFocus } from '../../ui/focus';
import { themeGroupHtml } from '../../ui/theme-picker';
import type { SettingsController } from './controller';
import { LABS_TABS, otherLabsTab, type LabsTab } from './model';

export interface SettingsViewDeps {
  /** The element with this id (bootstrap.ts's `$`). */
  el<T extends HTMLElement = HTMLElement>(id: string): T;
  lang(): Lang;
  settings(): Readonly<Settings>;
  appVersion: string;
  /** The Experiments switches' names, descriptions and states (bootstrap.ts paints them with the live-bus state). */
  paintLabSwitches(): void;
  /** Return focus to a dialog's opener when it closes (or to the screen's best control). */
  restoreDialogFocus(opener: HTMLElement | null, key?: string): void;
  /** An open dialog is a Back target: keep the spare browser history entry. */
  syncBrowserBackArmed(): void;
  toggleLanguage(): void;
  /** Developer-only panels About shows after its links (the telemetry preview and QA build). */
  aboutExtras(body: HTMLElement): void;
}

export class SettingsView {
  private labsOpener: HTMLElement | null = null;
  private themesOpener: HTMLElement | null = null;
  private aboutOpener: HTMLElement | null = null;
  private aboutOpenerKey: string | undefined;

  constructor(
    private readonly ctl: SettingsController,
    private readonly deps: SettingsViewDeps,
  ) {}

  private get labs() {
    return this.deps.el<HTMLDialogElement>('labs');
  }
  private get themes() {
    return this.deps.el<HTMLDialogElement>('themes');
  }
  private get aboutDialog() {
    return this.deps.el<HTMLDialogElement>('about');
  }

  /** The element focus returns to: ⋯ when the dialog was opened from the menu (which closes as the dialog opens), else the focus. */
  private opener(doc: Document): HTMLElement | null {
    const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    return active?.closest('#menu') ? this.deps.el('menubtn') : active;
  }

  /** Map colours' two radio groups, in the current language, with the saved choices checked. localizeStatic runs it too. */
  paintThemePicker(): void {
    const s = this.deps.settings();
    this.deps.el('maptheme').innerHTML = themeGroupHtml(this.deps.lang(), 'maptheme', s.mapTheme);
    this.deps.el('stoptheme').innerHTML = themeGroupHtml(this.deps.lang(), 'stoptheme', s.stopTheme);
  }

  /** Re-render About's body in place, keeping the focused control. */
  refreshAbout(): void {
    const body = this.deps.el('aboutbody'),
      snap = snapshotFocus(body),
      lang = this.deps.lang(),
      info = this.ctl.about.get();
    this.deps.el('abouttitle').textContent = tr(lang, '關於搭巴啦！', 'About Dabala!');
    body.innerHTML = renderAboutHtml(lang, info.platforms, this.deps.appVersion, this.ctl.channel, info.native);
    this.deps.aboutExtras(body);
    if (snap) restoreFocus(body, snap, () => body.querySelector<HTMLElement>('button'), true);
  }

  /** ⋯ → 關於: load what About shows, then open it. */
  async showAbout(): Promise<void> {
    this.aboutOpener = this.opener(this.aboutDialog.ownerDocument);
    this.aboutOpenerKey = this.aboutOpener?.dataset.focusKey;
    await this.ctl.loadAbout();
    this.refreshAbout();
    if (!this.aboutDialog.open) {
      this.aboutDialog.showModal();
      focusControl(this.deps.el('abouttitle'), true);
      this.deps.syncBrowserBackArmed(); // PR 59 review: the open dialog is a consumable Back target
    }
  }

  /** Features / Debug tabs (the tab row shows only in dev and debug builds). Arrow keys move between tabs, as for any tablist. */
  selectLabsTab(which: LabsTab, focus = false): void {
    for (const t of LABS_TABS) {
      const tab = this.deps.el(`labstab-${t}`),
        on = t === which;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      this.deps.el(`labs-${t}`).hidden = !on;
      if (on && focus) tab.focus();
    }
  }

  /** Add the dialogs' listeners (once). */
  mount(): void {
    const { el } = this.deps,
      labs = this.labs,
      themes = this.themes,
      about = this.aboutDialog;
    el('aboutbtn').addEventListener('click', () => void this.showAbout());
    // ---- Experiments: switches for features still being tried out
    el('labsbtn').addEventListener('click', () => {
      this.labsOpener = this.opener(labs.ownerDocument);
      this.deps.paintLabSwitches();
      if (!labs.open) {
        this.selectLabsTab('features'); // always open on the features; Debug is one tap away
        labs.showModal();
        focusControl(el('labstitle'), true);
        this.deps.syncBrowserBackArmed(); // the open dialog is a consumable Back target
      }
    });
    el('labstab-features').addEventListener('click', () => this.selectLabsTab('features'));
    el('labstab-debug').addEventListener('click', () => this.selectLabsTab('debug'));
    el('labstabs').addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      this.selectLabsTab(otherLabsTab(el('labstab-features').getAttribute('aria-selected') === 'true' ? 'features' : 'debug'), true);
    });
    labs.addEventListener('close', () => {
      this.deps.restoreDialogFocus(this.labsOpener);
      this.labsOpener = null;
    });
    // ---- Map colours: a preset basemap theme for the map (and route) view and one for the stop detail view
    el('themebtn').addEventListener('click', () => {
      this.themesOpener = this.opener(themes.ownerDocument);
      this.paintThemePicker();
      if (!themes.open) {
        themes.showModal();
        focusControl(el('themestitle'), true);
        this.deps.syncBrowserBackArmed(); // the open dialog is a consumable Back target
      }
    });
    themes.addEventListener('change', e => {
      const input = e.target as HTMLInputElement;
      this.ctl.chooseTheme(input.name, input.type, input.value); // the map behind the dialog recolours at once
    });
    themes.addEventListener('close', () => {
      this.deps.restoreDialogFocus(this.themesOpener);
      this.themesOpener = null;
    });
    // ---- About. Hidden: seven taps on the version line switch between the production and beta update channels (kept on this device
    // only; the server never learns it).
    about.addEventListener('click', e => {
      if (!(e.target as HTMLElement).closest('[data-about-action="ver"]')) return;
      if (this.ctl.tapVersion()) this.refreshAbout();
    });
    about.addEventListener('click', e => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-about-action="lang"]');
      if (btn) this.deps.toggleLanguage();
    });
    about.addEventListener('close', () => {
      this.deps.restoreDialogFocus(this.aboutOpener, this.aboutOpenerKey);
      this.aboutOpener = null;
      this.aboutOpenerKey = undefined;
    });
  }
}
