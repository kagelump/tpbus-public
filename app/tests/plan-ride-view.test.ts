// features/plan/ride-view: the ride primitive's HTML. Live and estimated waits are separate families, so a frequency never reads as a
// countdown; interchangeable routes are segments of one chip; walks always read as approximate.
import { describe, expect, it } from 'vitest';
import { othersText, rideCompactHtml, routeChipHtml, walkMarkHtml, whenHtml } from '../src/features/plan/ride-view';
import { rideSpoken, type Ride } from '../src/features/plan/model';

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
    expect(whenHtml({ kind: 'unknown' }, 'zh-Hant', 'compact')).toBe('');
    expect(text(whenHtml({ kind: 'unknown' }, 'zh-Hant', 'row'))).toBe('班距未公布');
    expect(text(whenHtml({ kind: 'unknown' }, 'en', 'row'))).toBe('Frequency not published');
    expect(text(whenHtml({ kind: 'first' }, 'en', 'row'))).toBe('first train');
    expect(text(whenHtml({ kind: 'at', clock: '20:12' }, 'zh-Hant', 'row'))).toBe('約 20:12');
    expect(whenHtml({ kind: 'at', clock: '20:12' }, 'zh-Hant', 'row')).not.toContain('tier-scheduled'); // a later live bus
    expect(whenHtml({ kind: 'at', clock: '20:12', listed: true }, 'zh-Hant', 'row')).toContain('tier-scheduled');
  });
  it('shows a timetabled first bus as about so many minutes with the clock mark, never a live dot', () => {
    for (const size of ['compact', 'row'] as const) {
      const zh = whenHtml({ kind: 'sched', min: 12, clock: '10:12' }, 'zh-Hant', size);
      expect(zh).toContain('is-est');
      expect(zh).not.toContain('pl-dot');
      expect(zh).toContain('tier-scheduled');
      expect(text(zh)).toBe('約 12 分');
      expect(text(whenHtml({ kind: 'sched', min: 12, clock: '10:12' }, 'en', size))).toBe('~12 min');
      expect(text(whenHtml({ kind: 'sched', min: 0, clock: '10:12' }, 'zh-Hant', size))).toBe('即將');
      expect(text(whenHtml({ kind: 'sched', min: 0, clock: '10:12' }, 'en', size))).toBe('Soon');
    }
    expect(rideCompactHtml({ routes: ['1916'], colorIndex: 0, when: { kind: 'sched', min: 4, clock: '10:12' } }, 'zh-Hant')).toContain(
      'pl-rp is-est',
    );
  });
  it('says a listed bus about to leave might be missed', () => {
    const when = { kind: 'sched' as const, min: 2, clock: '13:00', tight: true as const };
    expect(text(whenHtml(when, 'zh-Hant', 'row'))).toBe('約 2 分可能趕不上');
    expect(whenHtml(when, 'en', 'row')).toContain('tier-scheduled');
    expect(text(whenHtml(when, 'en', 'compact'))).toBe('~2 min');
    const ride = { routes: ['F815'], colorIndex: 0, when };
    expect(rideCompactHtml(ride, 'en')).toContain('pl-rp is-tight');
    expect(rideSpoken(ride, 'zh-Hant')).toBe('搭 F815，依時刻表約 2 分後到站，可能趕不上');
    expect(rideSpoken(ride, 'en')).toBe('Take F815, in about 2 min by the timetable, you might miss it');
  });
  it('puts interchangeable routes in one chip, and says how many more there are in words', () => {
    const r: Ride = { routes: ['307', '299', '綠1'], colorIndex: 0, when: null };
    expect(text(routeChipHtml(r, 4))).toBe('307299綠1');
    expect(text(routeChipHtml(r, 1))).toBe('307');
    expect(['zh-Hant', 'en'].map(l => othersText(r, 1, l as 'en'))).toEqual(['或另外 2 條路線', 'or 2 other routes']);
    expect([othersText(r, 2, 'en'), othersText(r, 3, 'en')]).toEqual(['or 1 other route', '']);
    expect(routeChipHtml({ ...r, routes: ['<b>'] }, 1)).toContain('&lt;b&gt;');
    const compact = rideCompactHtml({ ...r, when: { kind: 'every', min: 8 } }, 'zh-Hant');
    expect(compact).toContain('pl-rp is-est');
    expect(rideCompactHtml(r, 'zh-Hant')).toContain('class="pl-rp"');
    // An unknown wait: the chip alone, never a bare "?".
    const unknown = rideCompactHtml({ ...r, when: { kind: 'unknown' } }, 'zh-Hant');
    expect(unknown).toContain('class="pl-rp"');
    expect(text(unknown)).toBe('307');
  });
  it('marks every walk approximate', () => {
    expect(text(walkMarkHtml(8, 'zh-Hant', 'compact'))).toBe('~8');
    expect(text(walkMarkHtml(8, 'zh-Hant', 'row'))).toBe('約 8 分');
    expect(text(walkMarkHtml(8, 'en', 'row'))).toBe('~8 min');
  });
});
