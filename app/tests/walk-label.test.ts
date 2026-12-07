import { describe, expect, it } from 'vitest';
import { farText, howFarHtml, howFarWords, walkHtml, walkWords } from '../src/ui/walk-label';

describe('walk label', () => {
  it('shows footprints and bare minutes, and says the estimate in words', () => {
    const zh = walkHtml(4, 'zh-Hant');
    expect(zh).toContain('class="walk-feet"');
    expect(zh).toContain('aria-hidden="true"');
    expect(zh.replace(/<[^>]+>/g, '')).toBe('4分');
    expect(walkHtml(4, 'en').replace(/<[^>]+>/g, '')).toBe('4 min');
    expect(walkWords(4, 'zh-Hant')).toBe('步行約 4 分鐘');
    expect(walkHtml(4, 'en', 'search-walk')).toContain('class="walk search-walk"');
  });

  it('turns a straight-line distance into minutes on foot, and a far one into a distance', () => {
    // 300 m straight is about 390 m on the street grid: 5 minutes at 75 m/min.
    expect(howFarHtml(300, 'zh-Hant').replace(/<[^>]+>/g, '')).toBe('5分');
    expect(howFarWords(300, 'en')).toBe('about 5 min walk');
    expect(howFarHtml(3149, 'en').replace(/<[^>]+>/g, '')).toBe('3.1 km');
    expect(howFarHtml(3149, 'en')).not.toContain('walk-feet');
    expect(howFarWords(3149, 'zh-Hant')).toBe('直線約 3.1 公里');
    expect(farText(12_400, 'en')).toBe('12 km');
    expect(howFarHtml(null, 'en')).toBe('');
    expect(howFarWords(Number.NaN, 'en')).toBe('');
  });
});
