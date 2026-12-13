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
  it('turns the entries on at once but loads the sheet only when one is tapped, then opens it', async () => {
    const load = vi.fn(async () => ({ ReportSheet }));
    const lazy = new LazyReportSheet(deps, document, load);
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
  it('a failed load can be tried again', async () => {
    const load = vi.fn<() => Promise<{ ReportSheet: typeof ReportSheet }>>().mockRejectedValueOnce(new Error('offline'));
    load.mockResolvedValueOnce({ ReportSheet });
    const lazy = new LazyReportSheet(deps, document, load);
    await lazy.open('settings');
    expect(lazy.isOpen).toBe(false);
    await lazy.open('settings');
    expect(lazy.isOpen).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
