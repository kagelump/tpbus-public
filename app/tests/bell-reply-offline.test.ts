// @vitest-environment happy-dom
// The bell's reply when its module cannot load (offline after launch): a tap still answers under the stop, with a short line from the
// main bundle and Retry, and the load is tried once more, not at every paint (features/journey/reminder-ui).
import { describe, expect, it, vi } from 'vitest';
import { stopKey } from '../src/core/journey-controller';
import { mount, settle } from './support/bell-reply-route';

/** How often the reply module was asked for (the factory runs on each import, as no module comes of it). */
const loads = () => ((globalThis as { replyLoads?: number }).replyLoads ??= 0);
vi.mock('../src/features/journey/bell-reply', () => {
  const g = globalThis as { replyLoads?: number };
  g.replyLoads = (g.replyLoads ?? 0) + 1;
  throw new Error('offline');
});

describe('the reply without its module', () => {
  it('shows a short line with Retry under the tapped stop, and tries the load once more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const key = stopKey({ routeId: 'tpe:R1', direction: 0, lang: 'en' }, 2);
      const { row, runtime } = mount({ problem: { key, occurrence: 2, reason: 'unsupported-geometry' } });
      await settle('.rr-why');
      expect(row(2).querySelector('.rr-why')?.textContent).toBe('The alert couldn’t start.');
      expect([...row(2).querySelectorAll('.rr-problem button')].map(b => b.getAttribute('data-ride-action'))).toEqual(['retry']);
      const before = loads();
      expect(before).toBeGreaterThan(0);
      // Repaints do not load it again; the scheduled retry does, once.
      runtime.view({} as never);
      await Promise.resolve();
      expect(loads()).toBe(before);
      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() => expect(loads()).toBeGreaterThan(before));
      const after = loads();
      await vi.advanceTimersByTimeAsync(5000);
      expect(loads()).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });
});
