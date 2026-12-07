import { describe, it, expect, vi, afterEach } from 'vitest';
import { firstVisible, isVisible, stopSideTarget, escapeClosesStop, focusQuietly, trackInputModality } from '../src/ui/focus';

/** Minimal stand-ins for the two facts isVisible checks; no DOM implementation is needed for this order rule. */
const control = (name: string, { connected = true, laidOut = true } = {}) =>
  ({
    name,
    isConnected: connected,
    getClientRects: () => (laidOut ? [{}] : []),
  }) as unknown as HTMLElement;

describe('focus fallback ordering (issue #10)', () => {
  it('treats detached and layout-hidden controls as unusable', () => {
    expect(isVisible(control('detached', { connected: false }))).toBe(false);
    expect(isVisible(control('hidden', { laidOut: false }))).toBe(false);
    expect(isVisible(control('visible'))).toBe(true);
    expect(isVisible(null)).toBe(false);
  });

  it('returns the first usable fallback, so a hidden side tab cannot strand focus on the body', () => {
    const detached = control('detached', { connected: false });
    const hidden = control('hidden', { laidOut: false });
    const selected = control('selected');
    expect((firstVisible(detached, hidden, selected) as unknown as { name: string }).name).toBe('selected');
    expect(firstVisible(detached, hidden)).toBe(null);
  });
});

describe('stop side focus with the bottom tabs off, and Escape with a dialog open', () => {
  const hidden = control('hidden', { laidOut: false });
  it('tabs on: the selected tab, retrying while it is hidden', () => {
    const tab = control('tab');
    expect(
      stopSideTarget({ tabsEnabled: true, tab, switcher: control('switch'), refresh: control('refresh'), close: control('close') }),
    ).toEqual({ el: tab, retry: true });
    expect(stopSideTarget({ tabsEnabled: true, tab: hidden, switcher: null, refresh: null, close: null }).retry).toBe(true);
  });
  it('tabs off: the visible side switch, else the header, never a retry loop on the hidden tab', () => {
    const sw = control('switch'),
      refresh = control('refresh'),
      close = control('close');
    expect(stopSideTarget({ tabsEnabled: false, tab: hidden, switcher: sw, refresh, close })).toEqual({ el: sw, retry: false });
    expect(stopSideTarget({ tabsEnabled: false, tab: hidden, switcher: hidden, refresh, close })).toEqual({ el: refresh, retry: false }); // single-sided stop: no switch
    expect(stopSideTarget({ tabsEnabled: false, tab: hidden, switcher: hidden, refresh: hidden, close: hidden })).toEqual({
      el: null,
      retry: true,
    });
  });
  it('Escape closes Favorites (or any dialog) without closing the stop underneath', () => {
    expect(escapeClosesStop(true, false)).toBe(true);
    expect(escapeClosesStop(true, true)).toBe(false);
    expect(escapeClosesStop(false, false)).toBe(false);
  });
});

describe('input-method keys', () => {
  it('knows a key press that belongs to the input method', async () => {
    const { isImeKey } = await import('../src/ui/focus');
    expect(isImeKey({ isComposing: true, keyCode: 13 })).toBe(true); // Chrome, Firefox: Enter choosing a candidate
    expect(isImeKey({ isComposing: false, keyCode: 229 })).toBe(true); // Safari: after compositionend, only keyCode 229 says so
    expect(isImeKey({ isComposing: false, keyCode: 13 })).toBe(false); // a plain Enter
    expect(isImeKey({})).toBe(false);
  });
});

describe('focus moved for the user after a touch (the ⋯ ring after a stop was dragged closed)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const focusable = () => {
    const cls = new Set<string>();
    const el = {
      isConnected: true,
      getClientRects: () => [{}],
      classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) },
      addEventListener: () => {},
      opts: undefined as FocusOptions | undefined,
      focus(o?: FocusOptions) {
        el.opts = o;
        (globalThis.document as { activeElement: unknown }).activeElement = el;
      },
    };
    return { el, cls, h: el as unknown as HTMLElement };
  };
  it('lands without a ring after a touch, and with one after a key', () => {
    vi.stubGlobal('document', { activeElement: null });
    const input = new EventTarget();
    trackInputModality(input);
    input.dispatchEvent(new Event('pointerdown'));
    const a = focusable();
    expect(focusQuietly(a.h, false)).toBe(true);
    expect(a.cls.has('quiet-focus')).toBe(true);
    expect(a.el.opts).toMatchObject({ preventScroll: false, focusVisible: false });
    input.dispatchEvent(new Event('keydown')); // a key brings the ring back on what has focus
    expect(a.cls.has('quiet-focus')).toBe(false);
    const b = focusable();
    expect(focusQuietly(b.h)).toBe(true);
    expect(b.cls.has('quiet-focus')).toBe(false);
    expect(b.el.opts).toEqual({ preventScroll: true });
  });
});
