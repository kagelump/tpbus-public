// L3 kernel on a recorded session (steps 4.7 and 4.8): the stop's arrivals follow the session's downloads on the virtual clock, a
// recorded failure shows as one, and the next download recovers it. The session is cut from the `?fixture` files: the static tables
// once, the ETA feed three times with its source clock moving, and a failure between them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernel, type Kernel } from '../src/app/kernel';
import { sessionStart, type TpSession } from '../src/sim';
import type { Place } from '../src/core/types';
import { kernelFixtures } from './support/kernel';

const RECORDED_AT = '2026-11-15T10:58:30+08:00';
/** The fixture ETA feed with its source clock set to `hhmmss` (Taipei time, as the feed writes it). */
const eta = (hhmmss: string) => {
  const f = structuredClone(kernelFixtures().GetEstimateTime) as { EssentialInfo: { UpdateTime: string } };
  f.EssentialInfo.UpdateTime = `2026/11/15 ${hhmmss}`;
  return f;
};
function session(): TpSession {
  const start = Date.parse(RECORDED_AT),
    fx = kernelFixtures();
  const entry = (t: number, feed: 'static' | 'eta', body: unknown) => ({ t, city: 'tpe' as const, feed, receivedAt: start + t, body });
  return {
    format: 'tpsession/1',
    recordedAt: RECORDED_AT,
    source: 'kernel-replay.test',
    feeds: [
      entry(0, 'static', { loc: fx.GetStopLocation, stop: fx.GetStop, route: fx.GetRoute }),
      entry(0, 'eta', eta('10:58:25')),
      entry(60_000, 'eta', eta('10:59:25')),
      entry(200_000, 'eta', eta('11:01:25')),
    ],
    failures: [{ t: 120_000, city: 'tpe', feed: 'eta', kind: 'error', message: 'replay: upstream 503' }],
  };
}
const busiest = (k: Kernel): Place => {
  const visits = (p: Place) => p.locations.reduce((n, l) => n + (k.index().visitsByLocation[l.id]?.length ?? 0), 0);
  return [...k.places()!.places].sort((a, b) => visits(b) - visits(a))[0]!;
};

describe('L3: a recorded session', () => {
  afterEach(() => vi.restoreAllMocks());
  it('builds the index from the session, and the stop follows its downloads, its failure and its recovery', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // fixed poll jitter (2.5 s): the polls land at fixed times
    const s = session();
    const k = await createKernel({ session: s });
    expect(k.clock.now()).toBe(sessionStart(s));
    expect(k.catalog.state.get()).toMatchObject({ status: 'ready', source: 'live' });
    k.actions.openStop(busiest(k).id);
    await k.settle();
    const first = k.stop()!;
    expect(first.refresh).toEqual({ phase: 'ok' });
    expect(first.result).toMatchObject({ simulated: true }); // replayed data is never presented as live
    expect(first.status).toMatch(/資料時間 10:58/);

    // The polls on the 30 s target reach the download recorded at 60 s.
    await k.advance(90_000);
    expect(k.stop()!.status).toMatch(/資料時間 10:59/);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });

    // From 120 s the feed fails as recorded: the rows stay, the sheet says it failed and will retry.
    await k.advance(60_000);
    expect(k.stop()!.refresh).toMatchObject({ phase: 'error' });
    expect(k.stop()!.lastError).toMatch(/upstream 503/);
    expect(k.stop()!.status).toMatch(/^更新失敗/);
    expect(k.stop()!.result).not.toBeNull();

    // The download at 200 s recovers it on the watch's own retry (failures at 135, 155 and 195 s, then 10 s × 2ⁿ backoff: 275 s).
    await k.advance(130_000);
    expect(k.stop()!.refresh).toEqual({ phase: 'ok' });
    expect(k.stop()!.status).toMatch(/資料時間 11:01/);
    const answered = k.replay!.fetches.filter(f => f.feed === 'eta').map(f => f.answered);
    expect(answered).toContain(null);
    expect(answered.at(-1)).toBe(200_000);
    k.dispose();
  });
});
