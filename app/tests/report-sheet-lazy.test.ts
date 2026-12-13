// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazyReportSheet } from '../src/ui/report-sheet-lazy';
import { ReportSheet } from '../src/ui/report-sheet';

const deps = { lang: () => 'en' as const, snapshot: () => ({ platform: 'web' }) as const, submit: vi.fn() };
const entryButton = () => {
  const b = document.body.appendChild(document.createElement('button'));
  b.dataset.reportEntry = 'stop';
  return b;
};
const settle = () => new Promise(r => setTimeout(r, 0));
afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.reporting;
});
describe('the lazily loaded report sheet', () => {
  it('is fetched and built ahead of the first tap, which it then answers inside the tap', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => ({ ReportSheet }));
    const closeMenu = vi.fn();
    const lazy = new LazyReportSheet({ ...deps, closeMenu }, document, load, 1000);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    expect(load).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('#report-sheet')).toHaveLength(1);
    entryButton().click();
    expect(lazy.isOpen).toBe(true); // synchronously: the loaded sheet's own listener
    expect(closeMenu).toHaveBeenCalled();
  });
  it('turns the entries on at once but loads the sheet only when one is tapped, then opens it', async () => {
    const load = vi.fn(async () => ({ ReportSheet }));
    const lazy = new LazyReportSheet(deps, document, load, null);
    expect(document.documentElement.dataset.reporting).toBe('on');
    expect(load).not.toHaveBeenCalled();
    expect(lazy.isOpen).toBe(false);
    lazy.close(); // nothing to close yet: no throw
    lazy.localize();
    expect(document.querySelector('#report-sheet')).toBeNull();
    const button = entryButton();
    button.click();
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(lazy.isOpen).toBe(true);
    expect(document.querySelectorAll('#report-sheet')).toHaveLength(1);
    lazy.close();
    expect(lazy.isOpen).toBe(false);
    button.click(); // the loaded sheet answers its entries itself; no second sheet, no second load
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(lazy.isOpen).toBe(true);
    expect(document.querySelectorAll('#report-sheet')).toHaveLength(1);
  });
  it('a failed load is reported and can be tried again', async () => {
    const load = vi.fn<() => Promise<{ ReportSheet: typeof ReportSheet }>>().mockRejectedValueOnce(new Error('offline'));
    load.mockResolvedValueOnce({ ReportSheet });
    const loadFailed = vi.fn();
    const lazy = new LazyReportSheet({ ...deps, loadFailed }, document, load, null);
    await lazy.open('settings');
    expect(lazy.isOpen).toBe(false);
    expect(loadFailed).toHaveBeenCalledTimes(1);
    await lazy.open('settings');
    expect(lazy.isOpen).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
