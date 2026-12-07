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
  <div id="menu"><button id="themebtn"></button><button id="labsbtn"></button><button id="aboutbtn"></button></div>
  <button id="elsewhere"></button>
  <dialog id="about"><h2 id="abouttitle" tabindex="-1"></h2><div id="aboutbody"></div></dialog>
  <dialog id="labs"><h2 id="labstitle" tabindex="-1"></h2>
    <div id="labstabs" role="tablist"><button id="labstab-features" aria-selected="true"></button><button id="labstab-debug"></button></div>
    <div id="labs-features"></div><div id="labs-debug" hidden></div></dialog>
  <dialog id="themes"><h2 id="themestitle" tabindex="-1"></h2><fieldset id="maptheme"></fieldset><fieldset id="stoptheme"></fieldset></dialog>`;

function view(lang: Lang = 'en') {
  document.body.innerHTML = MARKUP;
  const s: Settings = { ...DEFAULT_SETTINGS, mapTheme: 'grey' };
  const { ctl, calls, tick } = controller();
  const spies = {
    paintLabSwitches: vi.fn(),
    restoreDialogFocus: vi.fn(),
    syncBrowserBackArmed: vi.fn(),
    toggleLanguage: vi.fn(),
    aboutExtras: vi.fn(),
  };
  const v = new SettingsView(ctl, {
    el: <T extends HTMLElement>(id: string) => document.getElementById(id) as T,
    lang: () => lang,
    settings: () => s,
    appVersion: '1.1.3+42',
    ...spies,
  });
  v.mount();
  const $ = (id: string) => document.getElementById(id)!;
  return { v, ctl, calls, tick, spies, $ };
}

describe('SettingsView', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('Experiments opens on Features with the switches painted, arrows swap tabs, close returns focus to ⋯', () => {
    const { spies, $ } = view();
    $('labstab-debug').click();
    expect($('labs-debug').hidden).toBe(false);
    $('labsbtn').focus();
    $('labsbtn').click();
    expect(spies.paintLabSwitches).toHaveBeenCalledOnce();
    expect(($('labs') as HTMLDialogElement).open).toBe(true);
    expect($('labs-features').hidden).toBe(false); // always opens on the features
    expect($('labs-debug').hidden).toBe(true);
    expect(spies.syncBrowserBackArmed).toHaveBeenCalledOnce();
    $('labstabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect($('labstab-debug').getAttribute('aria-selected')).toBe('true');
    expect($('labstab-debug').tabIndex).toBe(0);
    expect(document.activeElement).toBe($('labstab-debug'));
    ($('labs') as HTMLDialogElement).close(); // fires 'close'
    expect(spies.restoreDialogFocus).toHaveBeenLastCalledWith($('menubtn')); // opened from the menu: ⋯
  });

  it('Map colours paints the saved choices and saves a radio change', () => {
    const { v, calls, spies, $ } = view();
    v.paintThemePicker();
    expect($('maptheme').querySelector<HTMLInputElement>('input[value="grey"]')!.checked).toBe(true);
    $('elsewhere').focus();
    $('themebtn').click();
    expect(($('themes') as HTMLDialogElement).open).toBe(true);
    const radio = $('stoptheme').querySelector<HTMLInputElement>('input[value="classic"]')!;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    expect(calls).toContain('stopTheme=classic');
    $('themes').dispatchEvent(new Event('close'));
    expect(spies.restoreDialogFocus).toHaveBeenLastCalledWith($('elsewhere')); // not from the menu: the focus it had
  });

  it('About loads, renders with the extras, and opens; version taps switch the channel; its language button toggles', async () => {
    const { v, ctl, tick, spies, $ } = view();
    $('aboutbtn').focus();
    await v.showAbout();
    expect(($('about') as HTMLDialogElement).open).toBe(true);
    expect($('abouttitle').textContent).toBe('About Dabala!');
    expect(spies.aboutExtras).toHaveBeenCalledWith($('aboutbody'));
    const ver = () => $('aboutbody').querySelector<HTMLElement>('[data-about-action="ver"]')!;
    expect(ver().textContent).not.toMatch(/beta/);
    for (let i = 0; i < 7; i++) {
      tick(200);
      ver().click();
    }
    expect(ctl.channel).toBe('beta');
    expect(ver().textContent).toMatch(/beta channel/); // re-rendered on the switch
    $('aboutbody').querySelector<HTMLElement>('[data-about-action="lang"]')!.click();
    expect(spies.toggleLanguage).toHaveBeenCalledOnce();
    $('about').dispatchEvent(new Event('close'));
    expect(spies.restoreDialogFocus).toHaveBeenLastCalledWith($('menubtn'), undefined); // ⋯, with its focus key (none)
  });
});
