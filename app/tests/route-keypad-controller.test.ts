// @vitest-environment happy-dom
// features/search/keypad: which keyboard a search gets. One started before the route data is in keeps the system keyboard for as long
// as it lasts: the keys must not come up over it. The keys' own behaviour is e2e/route-keypad.
import { beforeEach, describe, expect, it } from 'vitest';
import { RouteKeypad } from '../src/features/search/keypad';
import { buildRouteKeyCatalog, EMPTY_CONTEXT } from '../src/core/route-keys';

const catalog = buildRouteKeyCatalog([{ id: 'r', name: '307', departure: '', destination: '', operator: '' }], 'zh-Hant');
const NEARBY = { ...EMPTY_CONTEXT };

function harness() {
  document.body.innerHTML =
    '<input id="q"><button id="q-keys"></button><div id="results"></div><div id="routekeys" hidden></div><button id="other"></button>';
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = $<HTMLInputElement>('q');
  const s = { ready: false, active: false };
  const pad = new RouteKeypad({
    input,
    root: $('routekeys'),
    toggle: $<HTMLButtonElement>('q-keys'),
    results: $('results'),
    lang: () => 'zh-Hant',
    side: () => 'right',
    ready: () => s.ready,
    catalog: () => (s.ready ? catalog : null),
    sessionContext: () => NEARBY,
    searchActive: () => s.active,
    engaged: () => s.active,
    preferKeys: () => true,
    onQuery: () => {},
    onLayout: () => {},
  });
  const focus = () => (input.focus(), (s.active = true));
  const dataIn = () => ((s.ready = true), pad.refresh());
  return { s, pad, input, toggle: $('q-keys'), other: $('other'), focus, dataIn };
}
const system = (h: ReturnType<typeof harness>) => h.input.getAttribute('inputmode') !== 'none';

describe('features/search/keypad: one keyboard at a time', () => {
  beforeEach(() => void (document.body.innerHTML = ''));

  it('a search opened before the route data is in keeps the system keyboard, with neither the keys nor their bar', () => {
    const h = harness();
    h.focus();
    expect([system(h), h.pad.visible]).toEqual([true, false]);
    h.dataIn();
    expect([system(h), h.pad.visible, h.pad.docked]).toEqual([true, false, false]);
    expect(h.toggle.getAttribute('aria-pressed')).toBe('false');
    // Away and back within the same search: still the same keyboard.
    h.other.focus();
    h.input.focus();
    expect([system(h), h.pad.visible, h.pad.docked]).toEqual([true, false, false]);
  });
  it('its switch brings the keys, and the system keyboard goes', () => {
    const h = harness();
    h.focus();
    expect(h.toggle.getAttribute('aria-disabled')).toBe('true');
    h.toggle.click(); // no keys to show yet
    h.dataIn();
    expect(h.toggle.getAttribute('aria-disabled')).toBe('false');
    expect([system(h), h.pad.visible]).toEqual([true, false]);
    h.toggle.click();
    expect([system(h), h.pad.visible]).toEqual([false, true]);
    expect(document.activeElement).toBe(h.input);
    expect(h.pad.ctx).toBe(NEARBY); // the search began without the data: its nearby routes come with the keys
  });
  it('the next search gets the keys, as does one opened once the data is in', () => {
    const h = harness();
    h.focus();
    h.dataIn();
    h.input.blur();
    h.s.active = false;
    h.focus();
    expect([system(h), h.pad.visible]).toEqual([false, true]);
    const late = harness();
    late.dataIn();
    late.focus();
    expect([system(late), late.pad.visible]).toEqual([false, true]);
  });
  it('a search box focused with search already up before the data is in keeps the system keyboard too', () => {
    const h = harness();
    h.s.active = true;
    h.input.focus();
    h.dataIn();
    expect([system(h), h.pad.visible, h.pad.docked]).toEqual([true, false, false]);
  });
});
