// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import type { Lang } from '../src/core/i18n';
import { SettingsController, SettingsView, type SettingsControllerDeps, type UpdateChannel } from '../src/features/settings';

// features/settings' view (Phase 2 step 2.1a) on happy-dom, through its Deps.

function controller(over: Partial<SettingsControllerDeps> = {}) {
  let channel: UpdateChannel = 'production',
    now = 0;
  const calls: string[] = [];
  const deps: SettingsControllerDeps = {
    loadPlatforms: async () => (calls.push('platforms'), { snapshot: '2026-12-01' } as never),
    nativeVersion: async () => (calls.push('native'), '1.1.3'),
    platform: () => (calls.push('platform'), 'android'),
    channel: { get: () => channel, set: c => (calls.push(`channel:${c}`), (channel = c)) },
    setTheme: (k, v) => calls.push(`${k}=${v}`),
    now: () => now,
    ...over,
  };
  return { ctl: new SettingsController(deps), calls, tick: (ms: number) => (now += ms), channel: () => channel };
}

const MARKUP = `
  <button id="menubtn"></button>
  <div id="menu"><button id="settingsbtn"></button><button id="aboutbtn"></button></div>
  <button id="elsewhere"></button>
  <dialog id="about"><button id="aboutclose"></button><h2 id="abouttitle" tabindex="-1"></h2><div id="aboutbody"></div></dialog>
  <dialog id="settings"><button id="settingsclose"></button><h2 id="settingstitle" tabindex="-1"></h2>
    <div id="langchoice"><label lang="zh-Hant"><input type="radio" name="lang" value="zh-Hant" /></label><label lang="en"><input type="radio" name="lang" value="en" /></label></div>
    <div id="keysidechoice"><label><input type="radio" name="keypadside" value="left" /></label><label><input type="radio" name="keypadside" value="right" /></label></div>
    <div id="themes"><fieldset id="maptheme" class="theme-set"></fieldset><fieldset id="stoptheme" class="theme-set"></fieldset></div>
    <button id="devbtn"></button></dialog>
  <dialog id="devtools"><button id="devclose"></button><h2 id="devtitle" tabindex="-1"></h2><div id="labs-debug"></div></dialog>`;

function view(lang: Lang = 'en', telemetry: { analytics: boolean; diagnostics: boolean } | null = null) {
  document.body.innerHTML = MARKUP;
  const s: Settings = { ...DEFAULT_SETTINGS, mapTheme: 'grey', keypadSide: 'left' };
  const { ctl, calls, tick } = controller();
  const spies = {
    paintLabSwitches: vi.fn(),
    paintPrivacy: vi.fn(),
    restoreDialogFocus: vi.fn(),
    syncBrowserBackArmed: vi.fn(),
    setLanguage: vi.fn(),
    setKeypadSide: vi.fn(),
  };
  const v = new SettingsView(ctl, {
    el: <T extends HTMLElement>(id: string) => document.getElementById(id) as T,
    lang: () => lang,
    settings: () => s,
    appVersion: '1.1.3+42',
    telemetryOffered: () => telemetry,
    ...spies,
  });
  v.mount();
  const $ = (id: string) => document.getElementById(id)!;
  const input = (group: string, value: string) => $(group).querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  return { v, ctl, calls, tick, spies, $, input };
}

describe('SettingsView', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('Settings opens painted (switches, colours, choices, privacy); Back closes it and returns focus to ⋯', () => {
    const { spies, $, input } = view();
    $('settingsbtn').focus();
    $('settingsbtn').click();
    expect(($('settings') as HTMLDialogElement).open).toBe(true);
    expect(spies.paintLabSwitches).toHaveBeenCalledOnce();
    expect(spies.paintPrivacy).toHaveBeenCalledOnce();
    expect(spies.syncBrowserBackArmed).toHaveBeenCalledOnce();
    expect(input('maptheme', 'grey').checked).toBe(true);
    expect(input('langchoice', 'en').checked).toBe(true);
    expect(input('langchoice', 'zh-Hant').checked).toBe(false);
    expect(input('keysidechoice', 'left').checked).toBe(true);
    expect(document.activeElement).toBe($('settingstitle'));
    $('settingsclose').click(); // fires 'close'
    expect(($('settings') as HTMLDialogElement).open).toBe(false);
    expect(spies.restoreDialogFocus).toHaveBeenLastCalledWith($('menubtn')); // opened from the menu: ⋯
  });

  it('language, keypad side and colour choices save at once', () => {
    const { spies, input } = view();
    input('langchoice', 'zh-Hant').dispatchEvent(new Event('change', { bubbles: true }));
    expect(spies.setLanguage).toHaveBeenCalledWith('zh-Hant');
    input('keysidechoice', 'right').dispatchEvent(new Event('change', { bubbles: true }));
    expect(spies.setKeypadSide).toHaveBeenCalledWith('right');
  });

  it('Map colours saves a radio change; re-painting keeps the focused choice', () => {
    const { v, calls, $ } = view();
    v.paintThemePicker();
    const radio = $('stoptheme').querySelector<HTMLInputElement>('input[value="classic"]')!;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    expect(calls).toContain('stopTheme=classic');
    radio.focus();
    v.paintThemePicker(); // a language change re-renders the groups
    expect(document.activeElement).toBe($('stoptheme').querySelector('input[value="classic"]'));
    expect(document.activeElement).not.toBe(radio); // a new element
  });

  it('Developer options opens over Settings and hands focus back to its row; closing Settings closes it too', () => {
    const { $, spies } = view();
    $('settingsbtn').click();
    $('devbtn').click();
    expect(($('devtools') as HTMLDialogElement).open).toBe(true);
    expect(document.activeElement).toBe($('devtitle'));
    $('devclose').click();
    expect(document.activeElement).toBe($('devbtn'));
    $('devbtn').click();
    ($('settings') as HTMLDialogElement).close();
    expect(($('devtools') as HTMLDialogElement).open).toBe(false);
    expect(spies.restoreDialogFocus).toHaveBeenCalledTimes(1); // Settings' own hand-back only: Developer options does not move focus after it
  });

  it('About loads, renders and opens; version taps switch the channel; Back at the top closes it', async () => {
    const { v, ctl, tick, spies, $ } = view();
    $('aboutbtn').focus();
    await v.showAbout();
    expect(($('about') as HTMLDialogElement).open).toBe(true);
    expect($('abouttitle').textContent).toBe('About Dabala!');
    expect($('aboutbody').textContent).toContain('No accounts, analytics or ads');
    expect($('aboutbody').querySelector('[data-about-action="lang"]')).toBeNull(); // language lives in Settings
    const ver = () => $('aboutbody').querySelector<HTMLElement>('[data-about-action="ver"]')!;
    expect(ver().textContent).not.toMatch(/beta/);
    for (let i = 0; i < 7; i++) {
      tick(200);
      ver().click();
    }
    expect(ctl.channel).toBe('beta');
    expect(ver().textContent).toMatch(/beta channel/); // re-rendered on the switch
    $('aboutclose').click();
    expect(spies.restoreDialogFocus).toHaveBeenLastCalledWith($('menubtn'), undefined); // ⋯, with its focus key (none)
  });

  it('About names the sharing switch where this build offers it', async () => {
    const { v, $ } = view('zh-Hant', { analytics: true, diagnostics: true });
    await v.showAbout();
    expect($('aboutbody').textContent).toContain('本應用沒有帳號或廣告');
    expect($('aboutbody').textContent).toContain('「設定 → 隱私權」');
    expect($('aboutbody').textContent).toContain('App 會傳送使用情況與診斷資料，');
    expect($('aboutbody').textContent).not.toContain('分析');
  });

  it("About names only what this build's switch sends", async () => {
    const { v, $ } = view('en', { analytics: false, diagnostics: true });
    await v.showAbout();
    expect($('aboutbody').textContent).toContain('the app sends diagnostic data, without');
    expect($('aboutbody').textContent).not.toContain('usage data');
  });
});
