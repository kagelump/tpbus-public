// services/intercity before the parsers of the live sites' answers are in (core/live-feed-parse, a chunk of its own). Each test starts
// with a fresh module, so nothing has loaded yet.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StaticIndex } from '../src/core/types';

const KEY = 'kl:R1:0';
const index = { intercity: { live: { [KEY]: [{ path: 100, subRoute: '', seq: [0] }] } }, sequences: {} } as unknown as StaticIndex;

async function service() {
  vi.resetModules();
  const { IntercityService, FAIL_BACKOFF_MS, FEED_DOWN_AFTER } = await import('../src/services/intercity');
  let now = 1_000_000;
  const fetchPath = vi.fn(async () => ({ body: { time: now, data: [{ seq: 0, id: 'x', infoId: 240 }] }, receivedAt: now }));
  const svc = new IntercityService({ transport: { fetchPath }, clock: { now: () => now }, mode: () => 'auto' });
  const down = (svc.onFeedDown = vi.fn());
  return { svc, fetchPath, down, FEED_DOWN_AFTER, wait: () => (now += FAIL_BACKOFF_MS * 8) };
}

describe('the live sites’ parsers', () => {
  afterEach(() => vi.doUnmock('../src/core/live-feed-parse'));

  it('an answer that lands before them is read once they are in', async () => {
    const { svc, fetchPath } = await service();
    await svc.ask(index, [KEY], 5000);
    expect(fetchPath).toHaveBeenCalledOnce();
    expect(svc.unread(index, KEY)).toBeNull();
  });

  it('failing to load is tried again, and never reported as the site being down', async () => {
    vi.doMock('../src/core/live-feed-parse', () => {
      throw new Error('no chunk');
    });
    const { svc, down, FEED_DOWN_AFTER, wait } = await service();
    for (let i = 0; i < FEED_DOWN_AFTER; i++) {
      await svc.ask(index, [KEY], 5000);
      expect(svc.unread(index, KEY)).toBe('failed');
      wait();
    }
    expect(down).not.toHaveBeenCalled();
    vi.doUnmock('../src/core/live-feed-parse');
    await svc.ask(index, [KEY], 5000);
    expect(svc.unread(index, KEY)).toBeNull();
  });
});
