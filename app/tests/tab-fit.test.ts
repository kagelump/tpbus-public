// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitTabs, watchTabs } from '../src/features/stop/tab-fit';

const tabs = (...names: string[]) => {
  const el = document.createElement('div');
  el.innerHTML = names.map(n => `<button class="tab"><i>${n}</i><span class="t">–</span></button>`).join('');
  document.body.replaceChildren(el);
  return el;
};
const drawn = (el: HTMLElement) => ({
  step: Number(el.style.getPropertyValue('--tab-step')),
  rows: el.hasAttribute('data-rows'),
  fit: el.hasAttribute('data-fit'),
});

afterEach(() => vi.unstubAllGlobals());

describe('side tab names (features/stop/tab-fit)', () => {
  it('leaves tabs alone when no word breaks, and undoes an earlier fit', () => {
    const el = tabs('North to Zhongxiao', 'South to Zhongxiao');
    fitTabs(el, () => true);
    fitTabs(el, () => false);
    expect(drawn(el)).toEqual({ step: 1, rows: false, fit: false });
  });

  it('takes the largest size that holds every word, in one row before two', () => {
    const el = tabs('a', 'b', 'c', 'd', 'e');
    fitTabs(el, t => drawn(t).step > 0.85);
    expect(drawn(el)).toEqual({ step: 0.82, rows: false, fit: true });
    fitTabs(el, t => !drawn(t).rows);
    expect(drawn(el)).toEqual({ step: 1, rows: true, fit: true });
    expect(el.style.getPropertyValue('--tab-cols')).toBe('3');
    const seven = tabs('a', 'b', 'c', 'd', 'e', 'f', 'g');
    fitTabs(seven, () => false);
    expect(drawn(seven)).toEqual({ step: 1, rows: true, fit: true });
  });

  it('looks again when a name or the size changes, not when only a time does', async () => {
    let resized = () => {};
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => f());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(f: () => void) {
          resized = f;
        }
        observe() {}
      },
    );
    const el = tabs('North to A', 'South to B');
    let width = 0;
    Object.defineProperty(el, 'clientWidth', { get: () => width });
    const looks = vi.spyOn(el, 'toggleAttribute');
    watchTabs(el);
    resized(); // peeked: nothing to measure
    expect(looks).not.toHaveBeenCalled();
    width = 340;
    resized();
    expect(looks).toHaveBeenCalled();
    looks.mockClear();
    el.querySelector('.t')!.textContent = '3 min';
    await new Promise(r => setTimeout(r, 0));
    expect(looks).not.toHaveBeenCalled();
    el.querySelector('i')!.textContent = 'North to C';
    await new Promise(r => setTimeout(r, 0));
    expect(looks).toHaveBeenCalled();
  });
});
