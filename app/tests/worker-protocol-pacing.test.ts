// The data worker posts an index one message at a time (data/worker-protocol.ts): the next part only after the page acked the last, so
// the page's timers and frames run between them. Posted back to back, a whole index held a mid-range Android phone for 250-400 ms.
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { INDEX_ACK_TIMEOUT_MS, serveDataCore, type DataRequest } from '../src/data/worker-protocol';
import { DataClient } from '../src/data/client';
import type { DataCore } from '../src/data/data-core';
import type { StaticIndex } from '../src/core/types';
import type { DataWorkerPort } from '../src/ports';

const index = JSON.parse(gunzipSync(readFileSync('public/seed-static.json.gz')).toString()) as StaticIndex;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
};
type Posted = { event?: string; id?: number; ok?: unknown; n?: number };
const isPart = (m: Posted) => m.event === 'index-part';

/** A core that answers init with the seed and can push an index event; timers are held until the test fires them. */
function serve() {
  let emit: (e: unknown) => void = () => {};
  const core = {
    onEvent: (fn: (e: unknown) => void) => {
      emit = fn;
      return () => {};
    },
    init: async () => ({ index, source: 'seed', packs: [] }),
    ensureRegions: async () => ({ laid: [] }),
  } as unknown as DataCore;
  const posted: Posted[] = [];
  const timers: (() => void)[] = [];
  const handle = serveDataCore(
    core,
    m => posted.push(m as Posted),
    { now: () => 0 },
    {
      after: (_ms, fn) => {
        let live = true;
        timers.push(() => live && fn());
        return () => (live = false);
      },
    },
  );
  return { posted, timers, handle, emit: (e: unknown) => emit(e) };
}

describe('serveDataCore paces an index on page acks', () => {
  test('at most one index message in flight; each ack releases exactly one more, until the reply', async () => {
    const { posted, handle } = serve();
    void handle({ id: 1, op: 'init', seedUrl: 'x' });
    await settle();
    expect(posted.filter(isPart).length).toBe(1);
    let acks = 0;
    while (!posted.some(m => m.id === 1) && acks < 100) {
      void handle({ op: 'index-ack', n: posted.at(-1)!.n! });
      acks++;
      await settle();
      expect(posted.length).toBe(acks + 1);
    }
    expect(posted.some(m => m.id === 1)).toBe(true);
    expect(posted.filter(isPart).length).toBeGreaterThan(1); // the seed really comes in parts
    expect(posted.filter(isPart).length).toBe(acks);
  });

  test('with no ack the next message goes after the ack timeout, and a late ack for the earlier one releases nothing', async () => {
    const { posted, timers, handle } = serve();
    expect(INDEX_ACK_TIMEOUT_MS).toBeGreaterThan(0);
    void handle({ id: 1, op: 'init', seedUrl: 'x' });
    await settle();
    expect(posted.length).toBe(1);
    timers.shift()!();
    await settle();
    expect(posted.length).toBe(2);
    void handle({ op: 'index-ack', n: posted[0]!.n! }); // the first one's ack, late
    await settle();
    expect(posted.length).toBe(2);
    void handle({ op: 'index-ack', n: posted[1]!.n! });
    await settle();
    expect(posted.length).toBe(3);
  });

  test('a pushed index waits for the one in flight, and an ensure-regions reply waits for both', async () => {
    const { posted, handle, emit } = serve();
    void handle({ id: 1, op: 'init', seedUrl: 'x' });
    await settle();
    emit({ event: 'index', index, source: 'region' });
    void handle({ id: 2, op: 'ensure-regions', ids: [] } as DataRequest);
    await settle();
    expect(posted.length).toBe(1);
    for (let i = 0; i < 200 && !posted.some(m => m.id === 2); i++) {
      void handle({ op: 'index-ack', n: posted.at(-1)!.n! });
      await settle();
    }
    const at = (p: (m: Posted) => boolean) => posted.findIndex(p);
    expect(at(m => m.id === 1)).toBeLessThan(at(m => (m as { head?: unknown }).head !== undefined && m.event === 'index'));
    expect(at(m => m.event === 'index')).toBeLessThan(at(m => m.id === 2));
  });
});

describe('DataClient', () => {
  test('acks each index message and hands a pushed index over on a later task', async () => {
    const { posted, handle, emit } = serve();
    const port: DataWorkerPort = {
      onmessage: null,
      onerror: null,
      postMessage: m => queueMicrotask(() => void handle(structuredClone(m) as DataRequest)),
    };
    const later: (() => void)[] = [];
    const client = new DataClient(port, { scheduler: { after: (_ms, fn) => (later.push(fn), () => {}) }, seedUrl: () => 'x' });
    let sent = 0;
    const pump = async () => {
      for (let i = 0; i < 400; i++) {
        while (sent < posted.length) port.onmessage?.({ data: structuredClone(posted[sent++]) } as MessageEvent);
        await new Promise(r => setTimeout(r, 0));
      }
    };
    const init = client.init(false);
    await pump();
    expect((await init).index.locations).toBeDefined();
    const got: string[] = [];
    client.onIndex = (_i, source) => got.push(source);
    emit({ event: 'index', index, source: 'region' });
    await pump();
    expect(got).toEqual([]); // not inside the message's task
    later.splice(0).forEach(fn => fn());
    expect(got).toEqual(['region']);
  }, 30_000);
});
