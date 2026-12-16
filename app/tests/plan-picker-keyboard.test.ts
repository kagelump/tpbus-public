// @vitest-environment happy-dom
// features/plan/picker and the iOS keyboard (tpbus native QA): the box is focused without scrolling the page, the page is held at the
// top while the picker is open (iOS scrolls a fixed page to reveal a focused box and kept the offset after the keyboard closed), the list
// ends above the keyboard (--pk-keyboard), and the box neither corrects nor capitalizes what is typed (place names, route numbers).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanPicker } from '../src/features/plan/picker';

const open: PlanPicker[] = [];
afterEach(() => {
  open.splice(0).forEach(p => p.hide());
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'visualViewport');
  document.body.innerHTML = '';
});

function picker() {
  const el = document.createElement('div');
  el.hidden = true;
  document.body.append(el);
  const p = new PlanPicker(el, {
    lang: () => 'zh-Hant',
    stops: () => [],
    storage: null,
    pick: () => {},
    mapMode: () => {},
    cancel: () => {},
    center: () => ({ lat: 25, lon: 121.5 }),
    nameAt: () => ({ name: '', sub: '' }),
  });
  open.push(p);
  return { el, p };
}

describe('plan picker and the keyboard', () => {
  it('turns off autocorrect, capitals and spell check in the box', () => {
    const { el, p } = picker();
    p.show('to', true);
    const input = el.querySelector<HTMLInputElement>('.pk-input')!;
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
  });

  it('focuses the box without scrolling the page', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { el, p } = picker();
    p.show('from', true);
    expect(document.activeElement).toBe(el.querySelector('.pk-input'));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('holds the page at the top while open, and lets go when it closes', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { p } = picker();
    p.show('to', true);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(380);
    window.dispatchEvent(new Event('scroll'));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockClear();
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    p.hide(); // no keyboard up: let go at once
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(380);
    window.dispatchEvent(new Event('scroll'));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('after it closes, holds the page at the top until the keyboard is gone', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const vv = Object.assign(new EventTarget(), { height: 508, offsetTop: 0 }); // keyboard up
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
    const { p } = picker();
    p.show('to', true);
    p.hide(); // a row was picked: the keyboard starts going down
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(120);
    scrollTo.mockClear();
    vv.dispatchEvent(new Event('resize')); // still going down, iOS scrolled the page
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    vv.height = 844; // gone
    vv.dispatchEvent(new Event('resize'));
    scrollTo.mockClear();
    window.dispatchEvent(new Event('scroll'));
    expect(scrollTo).not.toHaveBeenCalled(); // let go
  });

  it('ends the list above the keyboard, and drops the inset when it closes', () => {
    const vv = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
    const { el, p } = picker();
    p.show('to', true);
    expect(el.style.getPropertyValue('--pk-keyboard')).toBe('0px');
    vv.height = 508; // the keyboard is up
    vv.dispatchEvent(new Event('resize'));
    expect(el.style.getPropertyValue('--pk-keyboard')).toBe('336px');
    vv.offsetTop = 188; // iOS shifts the visual viewport while the list is dragged: the inset stays
    vv.dispatchEvent(new Event('scroll'));
    expect(el.style.getPropertyValue('--pk-keyboard')).toBe('336px');
    p.hide();
    expect(el.style.getPropertyValue('--pk-keyboard')).toBe('');
  });
});
