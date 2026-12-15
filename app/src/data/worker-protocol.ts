// The data worker's messages (Phase 4 step 4.3): what the page posts (data/client.ts) and how a DataCore answers them. The worker shim
// (data/worker.ts) and the in-process worker for tests and replay (data/in-process-worker.ts) both serve a core through `serveDataCore`,
// so they answer exactly alike.
import type { ArrivalScope, StaticIndex } from '../core/types';
import type { Clock, Scheduler } from '../ports';
import type { DataCore } from './data-core';
import { shareVisits } from '../core/shared-visits';
import { groupPlaces } from '../core/group';
import { splitIndex, type IndexHead } from './index-transfer';

export type DataRequest =
  | { id: number; op: 'init'; fixture?: boolean | 'long'; perf?: boolean; seedUrl: string }
  | { op: 'prefetch'; locationIds: string[] }
  | { op: 'connection-restored' }
  | { id: number; op: 'arrivals'; locationIds: string[]; scope?: ArrivalScope }
  | { id: number; op: 'ensure-regions'; ids: string[] }
  | { op: 'index-ack'; n: number };

/**
 * Longest the worker waits for the page's `index-ack` before it posts an index's next message anyway (a page whose main thread is busy
 * that long gets the rest as before, back to back).
 */
export const INDEX_ACK_TIMEOUT_MS = 2000;

/**
 * Relay a core's events to `post` (a refreshed index stamped with `sentAt`), and return the handler for the page's requests. A reply is
 * `{ id, sentAt, ok }` or `{ id, error, retryAfterMs }`; prefetch and connection-restored get none. The handler settles once it has replied.
 * Every index goes in parts (data/index-transfer.ts): its visit lists first, then the message that carries it, with `head` in place of
 * `index`. Before that its visits are shared again (core/shared-visits.ts) and its places grouped here (core/group.ts), so the page
 * neither deserializes each visit twice nor groups the places on its own thread (tpbus#148). The page acks each index message (`index-ack`), and
 * the next one waits for that ack (at most INDEX_ACK_TIMEOUT_MS on `scheduler`).
 */
export function serveDataCore(
  core: DataCore,
  post: (m: unknown) => void,
  clock: Clock,
  scheduler: Pick<Scheduler, 'after'>,
): (m: DataRequest) => Promise<void> {
  // At most one index message (a part or the head) is in flight: the next goes once the page has read the last and said so
  // (`index-ack`), so the page's timers and frames run between them. Posted back to back, a whole index (13 messages, 5.8 MB) held an
  // Android phone's main thread for 250-400 ms. Indexes go one at a time, in order (`queue`).
  // Each index message carries its number (`n`), and the page's ack echoes it: a late ack for one sent on after the timeout releases nothing.
  let acked: ((n: number) => void) | null = null,
    sent = 0;
  const send = (m: object) =>
    new Promise<void>(resolve => {
      const n = ++sent;
      const cancel = scheduler.after(INDEX_ACK_TIMEOUT_MS, () => done(n));
      const done = (k: number) => {
        if (k !== n) return;
        cancel();
        if (acked === done) acked = null;
        resolve();
      };
      acked = done;
      post({ ...m, n });
    });
  let queue: Promise<void> = Promise.resolve();
  const postIndex = (index: StaticIndex, message: (head: IndexHead) => object): Promise<void> => {
    const sent = queue.then(async () => {
      const shared = shareVisits(index);
      const { parts, head } = splitIndex(shared, groupPlaces(Object.values(shared.locations)));
      for (const part of parts) await send(part);
      await send(message(head));
    });
    queue = sent.catch(() => {}); // one that failed to split does not hold up the next
    return sent;
  };
  core.onEvent(e => {
    if (e.event !== 'index') return post(e);
    const { index, ...rest } = e;
    postIndex(index, head => ({ ...rest, head, sentAt: clock.now() })).catch(err =>
      console.error(`[tpbus] index not sent: ${String(err)}`),
    );
  });
  return async m => {
    // Fire-and-forget: warm the ETA gates for the stop the app is about to open, while the main thread is still setting up the map.
    if (m.op === 'prefetch') return core.prefetch(m.locationIds);
    if (m.op === 'connection-restored') return core.connectionRestored();
    if (m.op === 'index-ack') return acked?.(m.n);
    try {
      const ok =
        m.op === 'init'
          ? await core.init(m)
          : m.op === 'ensure-regions'
            ? await core.ensureRegions(m.ids)
            : await core.arrivals(m.locationIds, m.scope);
      if (m.op === 'init') {
        const { index, ...rest } = ok as Awaited<ReturnType<DataCore['init']>>;
        await postIndex(index, head => ({ id: m.id, sentAt: clock.now(), ok: { ...rest, head } }));
      } else if (m.op === 'ensure-regions') {
        await queue; // the index with the regions laid (an `index` event) is read before the reply, as when it went in one burst
        post({ id: m.id, sentAt: clock.now(), ok });
      } else post({ id: m.id, sentAt: clock.now(), ok });
    } catch (e) {
      post({ id: m.id, error: String(e), retryAfterMs: (e as { retryAfterMs?: unknown })?.retryAfterMs });
    }
  };
}
