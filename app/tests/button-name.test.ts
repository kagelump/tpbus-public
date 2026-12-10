// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { setButtonName } from '../src/ui/button-name';

describe('setButtonName', () => {
  it('names a toggle by hidden text inside it and drops its aria-label (Android drops it, #449)', () => {
    document.body.innerHTML = '<button id="b" aria-pressed="false" aria-label="Old"><svg aria-hidden="true"></svg></button>';
    const b = document.getElementById('b')!;
    setButtonName(b, 'Follow this bus');
    expect(b.hasAttribute('aria-label')).toBe(false);
    expect(b.firstElementChild!.className).toBe('sr-only');
    expect(b.textContent).toBe('Follow this bus');
    expect(b.querySelector('svg')).not.toBeNull(); // the icon stays
  });
  it('reuses the hidden text when the name changes', () => {
    document.body.innerHTML = '<button id="b"><span class="sr-only">加入收藏</span><span class="star" aria-hidden="true">☆</span></button>';
    const b = document.getElementById('b')!;
    setButtonName(b, '移除收藏');
    expect(b.querySelectorAll('.sr-only')).toHaveLength(1);
    expect(b.querySelector('.sr-only')!.textContent).toBe('移除收藏');
    expect(b.querySelector('.star')!.textContent).toBe('☆');
  });
});
