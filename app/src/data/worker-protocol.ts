// The data worker's messages (Phase 4 step 4.3): what the page posts (data/client.ts) and how a DataCore answers them. The worker shim
// (data/worker.ts) and the in-process worker for tests and replay (data/in-process-worker.ts) both serve a core through `serveDataCore`,
// so they answer exactly alike.
import type { ArrivalScope, StaticIndex } from '../core/types';
import type { Clock } from '../ports';
import type { DataCore } from './data-core';
import { shareVisits } from '../core/shared-visits';
import { groupPlaces } from '../core/group';
import { splitIndex, type IndexHead } from './index-transfer';

export type DataRequest =
  | { id: number; op: 'init'; fixture?: boolean | 'long'; perf?: boolean; seedUrl: string }
  | { op: 'prefetch'; locationIds: string[] }
  | { op: 'connection-restored' }
  | { id: number; op: 'arrivals'; locationIds: string[]; scope?: ArrivalScope }
  | { id: number; op: 'ensure-regions'; ids: string[] };

/**
 * Relay a core's events to `post` (a refreshed index stamped with `sentAt`), and return the handler for the page's requests. A reply is
 * `{ id, sentAt, ok }` or `{ id, error, retryAfterMs }`; prefetch and connection-restored get none. The handler settles once it has replied.
 * Every index goes in parts (data/index-transfer.ts): its visit lists first, then the message that carries it, with `head` in place of
 * `index`. Before that its visits are shared again (core/shared-visits.ts) and its places grouped here (core/group.ts), so the page
 * neither deserializes each visit twice nor groups the places on its own thread (tpbus#148).
 */
export function serveDataCore(core: DataCore, post: (m: unknown) => void, clock: Clock): (m: DataRequest) => Promise<void> {
  const postIndex = (index: StaticIndex, message: (head: IndexHead) => unknown) => {
    const shared = shareVisits(index);
    const { parts, head } = splitIndex(shared, groupPlaces(Object.values(shared.locations)));
    for (const part of parts) post(part);
    post(message(head));
  };
  core.onEvent(e => {
    if (e.event !== 'index') return post(e);
    const { index, ...rest } = e;
    postIndex(index, head => ({ ...rest, head, sentAt: clock.now() }));
  });
  return async m => {
    // Fire-and-forget: warm the ETA gates for the stop the app is about to open, while the main thread is still setting up the map.
    if (m.op === 'prefetch') return core.prefetch(m.locationIds);
    if (m.op === 'connection-restored') return core.connectionRestored();
    try {
      const ok =
        m.op === 'init'
          ? await core.init(m)
          : m.op === 'ensure-regions'
            ? await core.ensureRegions(m.ids)
            : await core.arrivals(m.locationIds, m.scope);
      if (m.op === 'init') {
        const { index, ...rest } = ok as Awaited<ReturnType<DataCore['init']>>;
        postIndex(index, head => ({ id: m.id, sentAt: clock.now(), ok: { ...rest, head } }));
      } else post({ id: m.id, sentAt: clock.now(), ok });
    } catch (e) {
      post({ id: m.id, error: String(e), retryAfterMs: (e as { retryAfterMs?: unknown })?.retryAfterMs });
    }
  };
}
