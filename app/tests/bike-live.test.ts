import { describe, expect, it, vi } from 'vitest';
import { readProxyCounts, readTaipeiFeed, liveLine } from '../src/core/bike-live';
import { BikeLivePoller, FALLBACK_MS, POLL_MS, type BikeLiveDeps } from '../src/features/bikes/live';

describe('reading live counts', () => {
  it('reads the proxy answer by catalog id, each station dated by its own age', () => {
    const t = readProxyCounts({ t: 1_000_000, tpe: { ids: ['500101001'], b: [22], d: [6], off: [0], age: [2] } })!;
    expect(t.get('TPE500101001')).toEqual({ bikes: 22, docks: 6, off: false, at: 1_000_000 - 120_000 });
    expect(readProxyCounts({ error: 'x' })).toBeNull();
  });
  it("reads Taipei's own feed the same way", () => {
    const t = readTaipeiFeed([
      { sno: '500101001', act: '1', mday: '2026-12-13 16:59:02', available_rent_bikes: 22, available_return_bikes: 6 },
      { sno: '500101002', act: '0', mday: '2026-12-13 16:59:02', available_rent_bikes: 0, available_return_bikes: 9 },
    ])!;
    expect(t.get('TPE500101001')).toEqual({ bikes: 22, docks: 6, off: false, at: Date.parse('2026-12-13T16:59:02+08:00') });
    expect(t.get('TPE500101002')!.off).toBe(true);
    expect(readTaipeiFeed('<html>')).toBeNull();
  });
  it('says the count, free docks and how old, in both languages', () => {
    const c = { bikes: 5, docks: 12, off: false, at: 0 };
    expect(liveLine(c, 'en', 30_000)).toBe('5 bikes · 12 free docks');
    expect(liveLine(c, 'zh-Hant', 180_000)).toBe('5 輛可借 · 12 個空位 · 3 分鐘前');
    expect(liveLine({ ...c, off: true }, 'en', 0)).toBe('Out of service');
    expect(liveLine({ ...c, bikes: 1, docks: 1 }, 'en', 60_000)).toBe('1 bike · 1 free dock');
    expect(liveLine(c, 'en', 120_000, true)).toBe('5 bikes, 12 free docks, 2 minutes ago');
    expect(liveLine(c, 'en', 30_000, true)).toBe('5 bikes, 12 free docks, just now');
    expect(liveLine({ ...c, off: true }, 'en', 240_000)).toBe('Out of service · 4 min ago');
  });
});

describe('BikeLivePoller', () => {
  const PROXY = 'https://proxy/ntpc/youbike',
    DIRECT = 'https://feed/youbike.json';
  const proxyOk = { t: 1, tpe: { ids: ['1'], b: [1], d: [1], off: [0], age: [0] } };
  const feedOk = [{ sno: '1', act: '1', mday: '2026-12-13 16:59:02', available_rent_bikes: 2, available_return_bikes: 2 }];

  function make(answer: (url: string) => unknown) {
    let now = 0;
    const timers: { fn: () => void; at: number }[] = [];
    const fetchJson = vi.fn(async (url: string) => {
      const a = answer(url);
      if (a instanceof Error) throw a;
      return a;
    });
    const data = vi.fn();
    const deps: BikeLiveDeps = {
      proxyUrl: PROXY,
      directUrl: DIRECT,
      fetchJson,
      now: () => now,
      hidden: () => false,
      setTimer: (fn, ms) => {
        const t = { fn, at: now + ms };
        timers.push(t);
        return t;
      },
      clearTimer: t => timers.splice(timers.indexOf(t as never), 1),
      onData: data,
      onTick: vi.fn(),
    };
    const p = new BikeLivePoller(deps);
    const advance = async (ms: number) => {
      now += ms;
      for (;;) {
        const due = timers.filter(t => t.at <= now).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        due.fn();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
    };
    return { p, fetchJson, data, advance };
  }

  it('polls the proxy at once and then every minute while active, and stops when not', async () => {
    const t = make(() => proxyOk);
    t.p.setActive(true);
    await t.advance(0);
    await t.advance(POLL_MS);
    expect(t.fetchJson.mock.calls.map(c => c[0])).toEqual([PROXY, PROXY]);
    t.p.setActive(false);
    await t.advance(POLL_MS * 3);
    expect(t.fetchJson).toHaveBeenCalledTimes(2);
  });

  it('falls back to the feed itself when the proxy fails, at most every FALLBACK_MS, unless forced', async () => {
    const t = make(url => (url === PROXY ? new Error('down') : feedOk));
    t.p.setActive(true);
    await t.advance(0);
    await t.advance(POLL_MS);
    const direct = () => t.fetchJson.mock.calls.filter(c => c[0] === DIRECT).length;
    expect(direct()).toBe(1);
    expect(t.data).toHaveBeenCalledTimes(1);
    await t.advance(FALLBACK_MS - POLL_MS);
    expect(direct()).toBe(2);
    await t.advance(20_000);
    t.p.force();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(direct()).toBe(3);
  });
});
