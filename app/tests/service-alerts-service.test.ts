// services/service-alerts.ts: both cities' alert feeds fetched on demand, refreshed when old, and kept per city through a failure.
import { describe, expect, it } from 'vitest';
import { ALERTS_FRESH_MS, ALERTS_RETRY_MS, ServiceAlerts } from '../src/services/service-alerts';
import type { ServiceAlert } from '../src/core/service-alerts';
import type { City } from '../src/core/types';

const alert = (city: City, id: string): ServiceAlert => ({
  key: `${id}|t${id}`,
  sourceId: id,
  title: `t${id}`,
  start: null,
  end: null,
  stopIds: [`${city}:S${id}`],
  routes: [],
});
const flush = () => new Promise(r => setTimeout(r, 0));

function rig() {
  let now = 1_000_000;
  const calls: City[] = [];
  const replies: Partial<Record<City, () => Promise<ServiceAlert[]>>> = {};
  let changes = 0;
  const s = new ServiceAlerts({
    cities: ['tpe', 'ntpc'],
    fetch: city => (calls.push(city), replies[city]!()),
    onChange: () => void changes++,
    clock: { now: () => now },
  });
  return { s, calls, replies, advance: (ms: number) => void (now += ms), changes: () => changes };
}

describe('ServiceAlerts', () => {
  it('fetches nothing until a screen wants alerts, then both cities once', async () => {
    const r = rig();
    r.replies.tpe = async () => [alert('tpe', '1')];
    r.replies.ntpc = async () => [alert('ntpc', '2')];
    expect(r.calls).toEqual([]);
    r.s.want();
    r.s.want(); // in flight: not asked twice
    await flush();
    expect(r.calls).toEqual(['tpe', 'ntpc']);
    expect(
      r.s
        .book()
        .alerts.map(a => a.sourceId)
        .sort(),
    ).toEqual(['1', '2']);
    expect(r.changes()).toBe(2);
    r.s.want();
    expect(r.calls).toHaveLength(2); // fresh
    r.advance(ALERTS_FRESH_MS);
    r.s.want();
    expect(r.calls).toHaveLength(4);
    await flush();
    expect(r.changes()).toBe(2); // the same notices again: no repaint
  });
  it('keeps a city’s last good alerts through a failure and retries after the backoff', async () => {
    const r = rig();
    r.replies.tpe = async () => [alert('tpe', '1')];
    r.replies.ntpc = async () => [];
    r.s.want();
    await flush();
    r.advance(ALERTS_FRESH_MS);
    r.replies.tpe = async () => Promise.reject(new Error('offline'));
    r.s.want();
    await flush();
    expect(r.s.book().alerts.map(a => a.sourceId)).toEqual(['1']);
    r.advance(ALERTS_RETRY_MS - 1);
    r.s.want();
    expect(r.calls.filter(c => c === 'tpe')).toHaveLength(2);
    r.advance(1);
    r.s.want();
    expect(r.calls.filter(c => c === 'tpe')).toHaveLength(3);
  });
});
