// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import { SettingsMenu } from '../src/features/settings';

// features/settings' ⋯ menu (Phase 2 step 2.1c) on happy-dom, through its Deps.
function menu(hasReport = false) {
  document.body.innerHTML = `
    <button id="menubtn" aria-expanded="false"></button>
    <div id="menu" hidden>
      <button id="a">A</button><div role="separator"></div><button id="settingsbtn"></button><button class="report-entry" id="report"></button>
    </div>
    <dialog id="settings"><button id="busesbtn"></button><button id="lowpowerbtn"></button><button id="bus3dbtn"></button><button id="metrobtn"></button></dialog>
    <button id="outside"></button>`;
  let s: Settings = { ...DEFAULT_SETTINGS, keypadSide: 'right', showBuses: false, bus3d: false };
  const frames: (() => void)[] = [];
  const spies = { closeTransient: vi.fn(), syncBrowserBackArmed: vi.fn(), focusQuietly: vi.fn() };
  const m = new SettingsMenu({
    el: <T extends HTMLElement>(id: string) => document.getElementById(id) as T,
    doc: document,
    settings: { get: () => s, set: (k, v) => (s = { ...s, [k]: v }) },
    hasReport: () => hasReport,
    frame: f => frames.push(f),
    ...spies,
  });
  m.mountMenu();
  m.mountToggles();
  const $ = (id: string) => document.getElementById(id)!;
  return { m, $, spies, frames, settings: () => s };
}

describe('SettingsMenu', () => {
  it('⋯ opens and closes the menu; opening focuses the first item and closes search panels', () => {
    const { m, $, spies } = menu();
    $('menubtn').click();
    expect(m.isOpen).toBe(true);
    expect($('menubtn').getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe($('a'));
    expect(spies.closeTransient).toHaveBeenCalledOnce();
    expect(spies.syncBrowserBackArmed).toHaveBeenCalledOnce();
    $('menubtn').click();
    expect(m.isOpen).toBe(false);
  });

  it('Escape closes it and returns focus to ⋯; arrows skip the hidden report item without a report sheet', () => {
    const { m, $ } = menu();
    m.set(true);
    const key = (k: string) => $('menu').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('ArrowDown');
    expect(document.activeElement).toBe($('settingsbtn')); // over the separator
    key('ArrowDown');
    expect(document.activeElement).toBe($('a')); // wraps: not the report entry
    key('Escape');
    expect(m.isOpen).toBe(false);
    expect(document.activeElement).toBe($('menubtn'));
  });

  it('with a report sheet the arrows reach its item', () => {
    const { m, $ } = menu(true);
    m.set(true);
    $('settingsbtn').focus();
    $('menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe($('report'));
  });

  it('an item closes the menu and, if focus went nowhere, hands it to ⋯ on the next frame', () => {
    const { m, $, spies, frames } = menu();
    m.set(true);
    $('a').click();
    expect(m.isOpen).toBe(false);
    (document.activeElement as HTMLElement | null)?.blur();
    frames.forEach(f => f());
    expect(spies.focusQuietly).toHaveBeenCalledWith($('menubtn'));
  });

  it('a press outside closes it; inside does not', () => {
    const { m, $ } = menu();
    m.set(true);
    $('a').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(m.isOpen).toBe(true);
    $('outside').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(m.isOpen).toBe(false);
  });

  it("a touch at the screen's side closes it when the finger lifts, not as Android's Back swipe takes the touch over", () => {
    const { m, $ } = menu();
    m.set(true);
    vi.stubGlobal('innerWidth', 390);
    const touch = (type: string, clientX: number) =>
      $('outside').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'touch', clientX }));
    for (const x of [2, 388]) {
      touch('pointerdown', x);
      touch('pointercancel', x + 20);
      touch('pointerup', x);
      expect(m.isOpen).toBe(true);
    }
    touch('pointerdown', 2);
    expect(m.isOpen).toBe(true);
    touch('pointerup', 2);
    expect(m.isOpen).toBe(false);
    m.set(true);
    touch('pointerdown', 200);
    expect(m.isOpen).toBe(false);
    vi.unstubAllGlobals();
  });

  it('the Settings page switches flip their settings; 3D buses wait for live buses', () => {
    const { $, settings } = menu();
    $('bus3dbtn').click();
    expect(settings().bus3d).toBe(false); // greyed out
    $('busesbtn').click();
    $('bus3dbtn').click();
    expect(settings()).toMatchObject({ showBuses: true, bus3d: true });
    const low = settings().lowPowerRide;
    $('lowpowerbtn').click();
    expect(settings()).toMatchObject({ lowPowerRide: !low });
    expect(settings().showMetro).toBe(true); // on until turned off
    $('metrobtn').click();
    expect(settings().showMetro).toBe(false);
  });
});
