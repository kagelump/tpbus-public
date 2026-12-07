// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import { SettingsMenu } from '../src/features/settings';

// features/settings' ⋯ menu (Phase 2 step 2.1c) on happy-dom, through its Deps.
function menu(hasReport = false) {
  document.body.innerHTML = `
    <button id="menubtn" aria-expanded="false"></button>
    <div id="menu" hidden>
      <button id="a">A</button><button id="keysidebtn"></button><button class="report-entry" id="report"></button>
      <button id="tabsbtn"></button><button id="busesbtn"></button><button id="lowpowerbtn"></button><button id="bus3dbtn"></button>
    </div>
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
    expect(document.activeElement).toBe($('keysidebtn'));
    key('ArrowDown');
    expect(document.activeElement).toBe($('tabsbtn')); // not the report entry
    key('Escape');
    expect(m.isOpen).toBe(false);
    expect(document.activeElement).toBe($('menubtn'));
  });

  it('with a report sheet the arrows reach its item', () => {
    const { m, $ } = menu(true);
    m.set(true);
    $('keysidebtn').focus();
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

  it('the switches flip their settings; 3D buses wait for live buses', () => {
    const { $, settings } = menu();
    $('keysidebtn').click();
    expect(settings().keypadSide).toBe('left');
    $('bus3dbtn').click();
    expect(settings().bus3d).toBe(false); // greyed out
    $('busesbtn').click();
    $('bus3dbtn').click();
    expect(settings()).toMatchObject({ showBuses: true, bus3d: true });
    const tabs = settings().showSideTabs,
      low = settings().lowPowerRide;
    $('tabsbtn').click();
    $('lowpowerbtn').click();
    expect(settings()).toMatchObject({ showSideTabs: !tabs, lowPowerRide: !low });
  });
});
