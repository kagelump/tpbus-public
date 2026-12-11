// features/plan/ride-view: the ride primitive's HTML. Live and estimated waits are separate families, so a frequency never reads as a
// countdown; interchangeable routes are segments of one chip; walks always read as approximate.
import { describe, expect, it } from 'vitest';
import { rideCompactHtml, routeChipHtml, walkMarkHtml, whenHtml } from '../src/features/plan/ride-view';
import type { Ride } from '../src/features/plan/model';

const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('the ride primitive', () => {
  it('shows a live wait as a dot and a bare number, and a tight one with a runner', () => {
    const live = whenHtml({ kind: 'live', min: 3, tight: false }, 'zh-Hant', 'row');
    expect(live).toContain('is-live');
    expect(live).toContain('pl-dot');
    expect(text(live)).toBe('3 分');
    const tight = whenHtml({ kind: 'live', min: 1, tight: true }, 'zh-Hant', 'row');
    expect(tight).toContain('is-tight');
    expect(text(tight)).toBe('1 分可能趕不上');
    expect(text(whenHtml({ kind: 'live', min: 1, tight: true }, 'en', 'compact'))).toBe('1 min');
  });
  it('never shows an estimate as a countdown: 每 / every with the repeat icon, grey', () => {
    for (const lang of ['zh-Hant', 'en'] as const)
      for (const size of ['compact', 'row'] as const) {
        const every = whenHtml({ kind: 'every', min: 8 }, lang, size);
        expect(every).toContain('is-est');
        expect(every).not.toContain('pl-dot');
        expect(text(every)).toBe(lang === 'en' ? 'every 8 min' : '每 8 分');
      }
    expect(text(whenHtml({ kind: 'unknown' }, 'zh-Hant', 'compact'))).toBe('?');
    expect(text(whenHtml({ kind: 'unknown' }, 'zh-Hant', 'row'))).toBe('班距未公布');
    expect(text(whenHtml({ kind: 'first' }, 'en', 'row'))).toBe('first bus');
    expect(text(whenHtml({ kind: 'at', clock: '20:12' }, 'zh-Hant', 'row'))).toBe('約 20:12');
  });
  it('puts interchangeable routes in one chip, then +n', () => {
    const r: Ride = { routes: ['307', '299', '綠1'], colorIndex: 0, when: null };
    expect(text(routeChipHtml(r, 4))).toBe('307299綠1');
    expect(text(routeChipHtml(r, 1))).toBe('307+2');
    expect(routeChipHtml({ ...r, routes: ['<b>'] }, 1)).toContain('&lt;b&gt;');
    const compact = rideCompactHtml({ ...r, when: { kind: 'every', min: 8 } }, 'zh-Hant');
    expect(compact).toContain('pl-rp is-est');
    expect(rideCompactHtml(r, 'zh-Hant')).toContain('class="pl-rp"');
  });
  it('marks every walk approximate', () => {
    expect(text(walkMarkHtml(8, 'zh-Hant', 'compact'))).toBe('~8');
    expect(text(walkMarkHtml(8, 'zh-Hant', 'row'))).toBe('約 8 分');
    expect(text(walkMarkHtml(8, 'en', 'row'))).toBe('~8 min');
  });
});
