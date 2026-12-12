import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  firstVisible,
  isVisible,
  escapeClosesStop,
  focusQuietly,
  trackInputModality,
  keyShowsRing,
  isTextEntry,
  RING_OFF_CLASS,
} from '../src/ui/focus';

/** Minimal stand-ins for the two facts isVisible checks; no DOM implementation is needed for this order rule. */
const control = (name: string, { connected = true, laidOut = true } = {}) =>
  ({
    name,
    isConnected: connected,
    getClientRects: () => (laidOut ? [{}] : []),
  }) as unknown as HTMLElement;

describe('focus fallback ordering', () => {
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

describe('Escape with a dialog open', () => {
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

describe('focus rings follow the last input (the ⋯ ring after a menu or sheet closed)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const focusable = () => {
    const el = {
      isConnected: true,
      getClientRects: () => [{}],
      opts: undefined as FocusOptions | undefined,
      focus(o?: FocusOptions) {
        el.opts = o;
        (globalThis.document as { activeElement: unknown }).activeElement = el;
      },
    };
    return { el, h: el as unknown as HTMLElement };
  };
  const rootStub = () => {
    const cls = new Set<string>();
    return { cls, root: { classList: { toggle: (c: string, on?: boolean) => (on ? cls.add(c) : cls.delete(c), !!on) } } };
  };
  const key = (k: string) => Object.assign(new Event('keydown'), { key: k });
  const field = { tagName: 'INPUT', type: 'search', isContentEditable: false };
  const button = { tagName: 'BUTTON', isContentEditable: false };

  it('turns rings off page-wide on a touch, and back on for a key that moves focus', () => {
    vi.stubGlobal('document', { activeElement: null });
    const input = new EventTarget();
    const { cls, root } = rootStub();
    trackInputModality(input, root as never, false);
    input.dispatchEvent(key('Tab'));
    expect(cls.has(RING_OFF_CLASS)).toBe(false);
    input.dispatchEvent(new Event('pointerdown'));
    expect(cls.has(RING_OFF_CLASS)).toBe(true);
    const a = focusable();
    expect(focusQuietly(a.h, false)).toBe(true);
    expect(a.el.opts).toMatchObject({ preventScroll: false, focusVisible: false });
    // Blur and refocus (leaving the app and coming back) no longer matter: the page-wide class holds until a key.
    input.dispatchEvent(key('Tab'));
    expect(cls.has(RING_OFF_CLASS)).toBe(false);
    const b = focusable();
    expect(focusQuietly(b.h)).toBe(true);
    expect(b.el.opts).toEqual({ preventScroll: true });
  });

  it('starts with rings off on every device, until a key moves focus', () => {
    for (const touchOnlyDevice of [true, false]) {
      const input = new EventTarget();
      const { cls, root } = rootStub();
      trackInputModality(input, root as never, touchOnlyDevice);
      expect(cls.has(RING_OFF_CLASS)).toBe(true); // a laptop or an iPad with a trackpad too: no keyboard user yet
      input.dispatchEvent(key('a'));
      expect(cls.has(RING_OFF_CLASS)).toBe(true);
      input.dispatchEvent(key('Tab'));
      expect(cls.has(RING_OFF_CLASS)).toBe(false);
    }
  });

  it('ignores the on-screen keyboard typing into a field', () => {
    expect(keyShowsRing({ key: 'a' }, true)).toBe(false);
    expect(keyShowsRing({ key: 'Enter' }, true, true)).toBe(false); // iOS 搜尋/Go key on a phone
    expect(keyShowsRing({ key: 'Enter' }, true, false)).toBe(true); // a laptop's Enter in search
    expect(keyShowsRing({ key: 'Backspace' }, true)).toBe(false);
    expect(keyShowsRing({ key: 'Process', keyCode: 229 }, true)).toBe(false); // Zhuyin candidate
    expect(keyShowsRing({ key: 'Tab' }, true)).toBe(true);
    expect(keyShowsRing({ key: 'ArrowDown' }, true)).toBe(true);
    expect(keyShowsRing({ key: 'Escape' }, true)).toBe(true);
    expect(keyShowsRing({ key: 'Enter' }, false)).toBe(true); // a hardware key on a button
    expect(keyShowsRing({ key: 'Shift' }, false)).toBe(false);
    expect(keyShowsRing({ key: 'Meta' }, false)).toBe(false);
    expect(keyShowsRing({ key: 'AudioVolumeDown' }, false)).toBe(false); // Android volume rocker
    expect(keyShowsRing({ key: 'MediaPlayPause' }, false)).toBe(false); // headset button
    expect(keyShowsRing({ key: 'c', metaKey: true }, false)).toBe(false); // Cmd+C
    expect(keyShowsRing({ key: 'Tab', ctrlKey: true }, false)).toBe(true);
    expect(keyShowsRing({ key: ' ' }, false)).toBe(true);
    expect(keyShowsRing({ key: 'ArrowLeft' }, false)).toBe(true);
  });

  it('knows which controls take typed text', () => {
    expect(isTextEntry(field as never)).toBe(true);
    expect(isTextEntry({ tagName: 'TEXTAREA', isContentEditable: false } as never)).toBe(true);
    expect(isTextEntry({ tagName: 'INPUT', type: 'checkbox', isContentEditable: false } as never)).toBe(false);
    expect(isTextEntry(button as never)).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });

  it('keeps rings off while typing in the search box after a touch, and turns them on for Tab', () => {
    const searchBox = Object.assign(new EventTarget(), field); // the keydown's target is the field itself
    const { cls, root } = rootStub();
    trackInputModality(searchBox, root as never, true); // a phone: Enter is the on-screen Search key;
    searchBox.dispatchEvent(new Event('pointerdown'));
    for (const k of ['2', '0', '7', 'Enter']) searchBox.dispatchEvent(key(k));
    expect(cls.has(RING_OFF_CLASS)).toBe(true);
    searchBox.dispatchEvent(key('Tab'));
    expect(cls.has(RING_OFF_CLASS)).toBe(false);
  });
});
