// features/settings/view: the DOM binding of the Settings page and its pages (first moved out of bootstrap.ts in Phase 2
// step 2.1a): Settings (language, keypad side, Map colours, low-power follow, Experiments, Privacy, and the Developer options row in dev
// and debug builds), Developer options, and About (with the hidden version-line taps that switch the update channel). Each is a
// full-screen modal <dialog> with Back at the top; changes apply at once. It renders with ui/ and turns DOM events into the controller's
// actions. Listeners are added by `mount`, which bootstrap.ts calls where they were registered before.
//
// Deviation from the feature anatomy (docs/architecture/app-shell.md#anatomy-of-a-feature-module): the view keeps each page's opener,
// the element focus returns to when it closes. Openers are DOM elements and only the DOM binding can use them; a React Native view would
// keep its own. Everything else it shows comes from the controller and the injected getters. `mount` has no `unmount`: the pages live
// as long as the page (recorded in the migration plan, with the controller's methods in place of `dispatch`).

import { animateDialog } from '../../ui/motion';
import { isLang, type Lang } from '../../core/i18n';
import { tr } from '../../core/i18n';
import type { Settings } from '../../core/settings';
import { focusControl, restoreFocus, snapshotFocus } from '../../ui/focus';
import { themeGroupHtml } from '../../ui/theme-picker';
import type { SettingsController } from './controller';
import { isKeypadSide, type KeypadSide } from '../../core/settings';

export interface SettingsViewDeps {
  /** The element with this id (bootstrap.ts's `$`). */
  el<T extends HTMLElement = HTMLElement>(id: string): T;
  lang(): Lang;
  settings(): Readonly<Settings>;
  appVersion: string;
  /** The switches' names, descriptions and states (bootstrap.ts paints them with the live-bus state). */
  paintLabSwitches(): void;
  /** Settings → Privacy: the sharing switch and, in dev and QA builds, the preview and test controls (app/telemetry-wiring). */
  paintPrivacy(): void;
  /** What the sharing switch sends in this build (null: neither usage nor diagnostic data): About's privacy wording names it. */
  telemetryOffered(): { analytics: boolean; diagnostics: boolean } | null;
  /** Return focus to a dialog's opener when it closes (or to the screen's best control). */
  restoreDialogFocus(opener: HTMLElement | null, key?: string): void;
  /** An open dialog is a Back target: keep the spare browser history entry. */
  syncBrowserBackArmed(): void;
  setLanguage(lang: Lang): void;
  setKeypadSide(side: KeypadSide): void;
  /** When to fetch About's renderer ahead of the first open, in ms after mount (default WARM_ABOUT_MS); null: only on open. */
  warmAboutMs?: number | null;
}
/** About's renderer is fetched this long after launch, once launch work is done, so About opens offline and at once. */
const WARM_ABOUT_MS = 8000;

export class SettingsView {
  private settingsOpener: HTMLElement | null = null;
  private aboutOpener: HTMLElement | null = null;
  private aboutOpenerKey: string | undefined;

  constructor(
    private readonly ctl: SettingsController,
    private readonly deps: SettingsViewDeps,
  ) {}

  private get settingsPage() {
    return this.deps.el<HTMLDialogElement>('settings');
  }
  private get devPage() {
    return this.deps.el<HTMLDialogElement>('devtools');
  }
  private get aboutDialog() {
    return this.deps.el<HTMLDialogElement>('about');
  }

  /** The element focus returns to: ⋯ when the page was opened from the menu (which closes as the page opens), else the focus. */
  private opener(doc: Document): HTMLElement | null {
    const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    return active?.closest('#menu') ? this.deps.el('menubtn') : active;
  }

  /** Map colours' two radio groups, in the current language, with the saved choices checked. localizeStatic runs it too. Re-rendering
   * them while one has focus would drop it, so the focused choice is restored by its name and value. */
  paintThemePicker(): void {
    const s = this.deps.settings(),
      doc = this.deps.el('maptheme').ownerDocument,
      a = doc.activeElement instanceof HTMLInputElement && doc.activeElement.closest('.theme-set') ? doc.activeElement : null,
      focused = a ? { name: a.name, value: a.value } : null;
    this.deps.el('maptheme').innerHTML = themeGroupHtml(this.deps.lang(), 'maptheme', s.mapTheme);
    this.deps.el('stoptheme').innerHTML = themeGroupHtml(this.deps.lang(), 'stoptheme', s.stopTheme);
    if (focused) doc.querySelector<HTMLInputElement>(`.theme-set input[name="${focused.name}"][value="${focused.value}"]`)?.focus();
  }

  /** The language and keypad-side choices, checked from the current language and settings. localizeStatic runs it too. */
  paintChoices(): void {
    const lang = this.deps.lang(),
      side = this.deps.settings().keypadSide;
    for (const input of this.deps.el('langchoice').querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === lang;
    for (const input of this.deps.el('keysidechoice').querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === side;
  }

  /** Everything the Settings page shows, in the current language and state. */
  paintSettings(): void {
    this.deps.paintLabSwitches();
    this.paintThemePicker();
    this.paintChoices();
    this.deps.paintPrivacy();
  }

  /** ⋯ → 設定. */
  showSettings(): void {
    const page = this.settingsPage;
    this.settingsOpener = this.opener(page.ownerDocument);
    this.paintSettings();
    if (!page.open) {
      page.showModal();
      page.scrollTop = 0;
      focusControl(this.deps.el('settingstitle'), true);
      this.deps.syncBrowserBackArmed(); // the open page is a consumable Back target
    }
  }

  /** Settings → 開發者選項 (dev and debug builds): a page over Settings; closing it returns to its row. */
  showDeveloper(): void {
    const page = this.devPage;
    if (page.open) return;
    page.showModal();
    focusControl(this.deps.el('devtitle'), true);
    this.deps.syncBrowserBackArmed();
  }

  /** About's renderer, loaded the first time About opens: it is not part of the launch bundle (launch budget). */
  private aboutHtml: typeof import('../../ui/about').renderAboutHtml | null = null;

  /** About's renderer, fetched ahead of the first tap (once the app is idle), so About opens offline and without a wait. */
  private loadAboutHtml(): Promise<void> {
    return (this.aboutLoading ??= import('../../ui/about').then(
      m => void (this.aboutHtml = m.renderAboutHtml),
      () => void (this.aboutLoading = null), // tried again on the next open
    ));
  }
  private aboutLoading: Promise<void> | null = null;

  /** Re-render About's body in place, keeping the focused control. Before About's renderer is in, only a line that it did not load. */
  refreshAbout(): void {
    const renderAboutHtml = this.aboutHtml;
    const body = this.deps.el('aboutbody'),
      snap = snapshotFocus(body),
      lang = this.deps.lang(),
      info = this.ctl.about.get();
    this.deps.el('abouttitle').textContent = tr(lang, '關於搭巴啦！', 'About Dabala!');
    if (!renderAboutHtml) {
      body.textContent = tr(lang, '無法載入關於頁面，請稍後再試。', "Couldn't load this page. Try again later.");
      return;
    }
    body.innerHTML = renderAboutHtml(
      lang,
      info.platforms,
      this.deps.appVersion,
      this.ctl.channel,
      info.native,
      this.deps.telemetryOffered(),
    );
    if (snap) restoreFocus(body, snap, () => this.deps.el('aboutclose'), true);
  }

  /** ⋯ → 關於: load what About shows, then open it. */
  async showAbout(): Promise<void> {
    this.aboutOpener = this.opener(this.aboutDialog.ownerDocument);
    this.aboutOpenerKey = this.aboutOpener?.dataset.focusKey;
    await Promise.all([this.loadAboutHtml(), this.ctl.loadAbout()]);
    this.refreshAbout();
    if (!this.aboutDialog.open) {
      this.aboutDialog.showModal();
      this.aboutDialog.scrollTop = 0;
      focusControl(this.deps.el('abouttitle'), true);
      this.deps.syncBrowserBackArmed(); // PR 59 review: the open dialog is a consumable Back target
    }
  }

  /** Add the pages' listeners (once). */
  mount(): void {
    const win = this.aboutDialog.ownerDocument.defaultView;
    if (this.deps.warmAboutMs !== null) win?.setTimeout(() => void this.loadAboutHtml(), this.deps.warmAboutMs ?? WARM_ABOUT_MS);
    const { el } = this.deps,
      settings = this.settingsPage,
      dev = this.devPage,
      about = this.aboutDialog;
    for (const page of [settings, dev, about]) animateDialog(page); // they push in from the trailing edge and leave the same way
    el('aboutbtn').addEventListener('click', () => void this.showAbout());
    el('settingsbtn').addEventListener('click', () => this.showSettings());
    el('devbtn').addEventListener('click', () => this.showDeveloper());
    // Back at the top of each page closes it, as Android's Back and Escape do.
    for (const [btn, page] of [
      ['settingsclose', settings],
      ['devclose', dev],
      ['aboutclose', about],
    ] as const)
      el(btn).addEventListener('click', () => page.close());
    el('langchoice').addEventListener('change', e => {
      const v = (e.target as HTMLInputElement).value;
      if (isLang(v)) this.deps.setLanguage(v); // re-labels in place: the checked radio keeps focus
    });
    el('keysidechoice').addEventListener('change', e => {
      const v = (e.target as HTMLInputElement).value;
      if (isKeypadSide(v)) this.deps.setKeypadSide(v);
    });
    // ---- Map colours: a preset basemap theme for the map (and route) view and one for the stop detail view
    el('themes').addEventListener('change', e => {
      const input = e.target as HTMLInputElement;
      this.ctl.chooseTheme(input.name, input.type, input.value);
    });
    let closingWithSettings = false;
    settings.addEventListener('close', () => {
      if (dev.open) {
        closingWithSettings = true; // its own close handler must not move focus after Settings hands it back
        dev.close();
      }
      this.deps.restoreDialogFocus(this.settingsOpener);
      this.settingsOpener = null;
    });
    dev.addEventListener('close', () => {
      if (closingWithSettings) closingWithSettings = false;
      else if (settings.open) focusControl(el('devbtn'), false);
      else this.deps.restoreDialogFocus(null);
    });
    // ---- About. Hidden: seven taps on the version line switch between the production and beta update channels (kept on this device
    // only; the server never learns it).
    about.addEventListener('click', e => {
      if (!(e.target as HTMLElement).closest('[data-about-action="ver"]')) return;
      if (this.ctl.tapVersion()) this.refreshAbout();
    });
    about.addEventListener('close', () => {
      this.deps.restoreDialogFocus(this.aboutOpener, this.aboutOpenerKey);
      this.aboutOpener = null;
      this.aboutOpenerKey = undefined;
    });
  }
}
