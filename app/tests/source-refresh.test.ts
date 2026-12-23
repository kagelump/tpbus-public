import { describe, it, expect } from 'vitest';
import { sourceClockText, sourceTimeText } from '../src/core/source';
import { INLINE_PHASES, failedFetchAgeText, refreshInlineText, refreshStatusText, retryCountdownText } from '../src/core/refresh';

const t0 = Date.UTC(2026, 10, 15, 2, 58, 25); // 2026/11/15 10:58:25 Taipei

describe('source clock and visible refresh states (issue #7)', () => {
  it('distinguishes the published source clock from a missing or unverifiable clock', () => {
    expect(sourceClockText(t0, t0)).toBe('10:58:25');
    expect(sourceTimeText(t0, t0)).toBe('資料時間 10:58:25');
    expect(sourceTimeText(null, t0)).toBe('來源未提供更新時間');
    expect(sourceTimeText(Number.NaN, t0)).toBe('來源未提供更新時間');
    expect(sourceTimeText(t0, t0 - 120_000)).toContain('無法確認');
    expect(sourceTimeText(t0, t0 + 400_000)).toContain('已過舊');
    expect(sourceClockText(t0, t0 + 86_400_000)).toBe('2026/11/15 10:58:25');
  });
  it('keeps loading/result/error/backoff wording explicit and counts down only from the retry deadline', () => {
    const now = t0 + 60_000;
    expect(refreshStatusText(null, now, null)).toBeNull();
    expect(refreshStatusText({ phase: 'loading' }, now, null)).toContain('正在更新');
    expect(refreshStatusText({ phase: 'ok' }, now, '10:58:25')).toBe('已更新 · 資料時間 10:58:25');
    expect(refreshStatusText({ phase: 'ok' }, now, null)).toBe('已更新 · 來源未提供更新時間');
    expect(refreshStatusText({ phase: 'reused' }, now, '10:58:25')).toBe('使用近期取得的資料 · 資料時間 10:58:25');
    expect(refreshStatusText({ phase: 'unchanged' }, now, '10:58:25')).toBe('來源時間未更新 · 資料時間 10:58:25');
    expect(refreshStatusText({ phase: 'unchanged' }, now, null)).toContain('來源未提供更新時間');
    expect(refreshStatusText({ phase: 'error', retryAt: now + 20_000 }, now, null)).toBe('更新失敗，約 20 秒後自動重試');
    expect(refreshStatusText({ phase: 'backoff', retryAt: now + 20_000 }, now, null)).toBe('剛剛試過，約 20 秒後自動重試');
    expect(refreshStatusText({ phase: 'inactive' }, now, null)).toContain('無法更新');
  });
});

describe('data failure wording', () => {
  it('a result where one city failed is "partial", never 已更新, in both languages', () => {
    const now = t0 + 60_000;
    expect(refreshStatusText({ phase: 'partial' }, now, '10:58:25')).toBe('部分來源更新失敗 · 資料時間 10:58:25');
    expect(refreshStatusText({ phase: 'partial' }, now, null)).toBe('部分來源更新失敗');
    expect(refreshStatusText({ phase: 'partial' }, now, '10:58:25', 'en')).toBe('Some sources failed to update · source time 10:58:25');
    expect(refreshStatusText({ phase: 'partial' }, now, null, 'en')).toBe('Some sources failed to update');
    expect(refreshStatusText({ phase: 'partial' }, now, null)).not.toContain('已更新');
  });
  it('a failed poll says 更新失敗 with its countdown (the stop uses phase error after a real failure)', () => {
    const now = t0 + 60_000;
    expect(refreshStatusText({ phase: 'error', retryAt: now + 40_000 }, now, null, 'en')).toBe(
      'Update failed; retrying automatically in about 40 seconds',
    );
    expect(refreshStatusText({ phase: 'error', retryAt: now - 1 }, now, null)).toBe('更新失敗，將自動重試');
  });
  it('shared failure helpers: fetch age of the kept rows and the retry countdown, in both languages', () => {
    const now = t0 + 60_000;
    expect(failedFetchAgeText(now - 12_400, now)).toBe('更新失敗，顯示 12 秒前取得的資料');
    expect(failedFetchAgeText(now - 12_400, now, 'en')).toBe('Update failed; showing data fetched 12 seconds ago');
    expect(failedFetchAgeText(now + 5_000, now)).toBe('更新失敗，顯示 0 秒前取得的資料'); // never a negative age
    // Whole minutes from a minute up: "1200 seconds ago" says nothing to a rider.
    expect(failedFetchAgeText(now - 59_000, now)).toContain('顯示 59 秒前');
    expect(failedFetchAgeText(now - 60_000, now)).toBe('更新失敗，顯示 1 分鐘前取得的資料');
    expect(failedFetchAgeText(now - 1_199_000, now, 'en')).toBe('Update failed; showing data fetched 19 min ago');
    expect(failedFetchAgeText(now - 1_000, now, 'en')).toContain('1 second ago');
    expect(retryCountdownText(now + 19_100, now)).toBe('約 20 秒後自動重試');
    expect(retryCountdownText(now + 19_100, now, 'en')).toBe('Retrying automatically in about 20 seconds');
    for (const retryAt of [now, now - 1, null, undefined, Number.NaN]) expect(retryCountdownText(retryAt, now)).toBe('將自動重試');
  });
});

describe('single freshness line', () => {
  it('routine phases are a short suffix that never repeats the clock', () => {
    expect(refreshInlineText({ phase: 'ok' })).toBe('已更新');
    expect(refreshInlineText({ phase: 'unchanged' })).toBe('來源時間未更新');
    expect(refreshInlineText({ phase: 'reused' })).toBe('使用近期取得的資料');
    expect(refreshInlineText({ phase: 'loading' }, 'en')).toBe('Updating…');
    for (const phase of ['ok', 'unchanged', 'reused', 'loading'] as const) expect(refreshInlineText({ phase })).not.toMatch(/\d{2}:\d{2}/);
  });
  it('failures and pauses keep their own row', () => {
    for (const phase of ['partial', 'error', 'backoff', 'inactive'] as const) {
      expect(INLINE_PHASES.has(phase)).toBe(false);
      expect(refreshInlineText({ phase })).toBeNull();
    }
    expect(refreshInlineText(null)).toBeNull();
  });
});
