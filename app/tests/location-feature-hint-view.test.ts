// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { NearbyHintView } from '../src/features/location/hint-view';

describe('NearbyHintView', () => {
  let said: string[], compass: number, view: NearbyHintView;
  beforeEach(() => {
    document.body.innerHTML = `<button id="locate"></button><div id="maphint" hidden><p id="maphinttext"></p>
      <button id="maphintaction"></button><button id="maphintclose"></button></div>`;
    said = [];
    compass = 0;
    view = new NearbyHintView({
      el: <T extends HTMLElement>(id: string) => document.getElementById(id) as T,
      doc: document,
      lang: () => 'en',
      announce: t => said.push(t),
      placeCompass: () => compass++,
    });
  });

  it('shows a failure with its action, announces it, and hides it again', () => {
    view.show({ kind: 'error', reason: 'denied', repeat: 0, native: false }, true);
    const card = document.getElementById('maphint')!,
      action = document.getElementById('maphintaction')!;
    expect(card.hidden).toBe(false);
    expect(document.getElementById('maphinttext')!.textContent).not.toBe('');
    expect(said).toHaveLength(1);
    expect(compass).toBe(1);
    view.show({ kind: 'error', reason: 'timeout', repeat: 1 }, false);
    expect(said).toHaveLength(1); // not announced
    expect(action.dataset.action).toBe('locate');
    action.focus();
    expect(view.hasFocus()).toBe(true);
    view.show(null, true);
    expect(card.hidden).toBe(true);
    expect(document.activeElement?.id).toBe('locate'); // focus leaves the hidden card for ◎
  });

  it('marks ◎ busy and focuses the hint action', () => {
    view.busy(true);
    const b = document.getElementById('locate')!;
    expect([b.classList.contains('busy'), b.getAttribute('aria-busy')]).toEqual([true, 'true']);
    view.busy(false);
    expect([b.classList.contains('busy'), b.getAttribute('aria-busy')]).toEqual([false, 'false']);
    view.show({ kind: 'error', reason: 'timeout', repeat: 0 }, false);
    view.focusAction();
    expect(document.activeElement?.id).toBe('maphintaction');
  });
});
