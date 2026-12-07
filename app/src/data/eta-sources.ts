import type { EtaGate, GateResult } from './eta-gate';

export type SourceState = 'fetched' | 'reuse' | 'failed' | 'skipped' | 'pending';
export type { City } from '../core/types';
import type { City } from '../core/types';
export interface Combined<A, B> {
  feed: { tpe: A | null; ntpc: B | null };
  fetchedAt: number;
  fromReuse: boolean;
  states: { tpe: SourceState; ntpc: SourceState };
  /**
   * Cities whose download failed while the other city served (#35 D2). Their feed is the last good one when the gate still has it
   * (its own receipt time and source clock, so its rows age honestly), else null. Empty when nothing failed.
   */
  failed: City[];
}

const NEW_TAIPEI_GRACE_MS = 750;
type Slice<T> = { result?: GateResult<T>; state: SourceState; error?: unknown };

function start<T>(gate: EtaGate<T> | null): Promise<Slice<T>> {
  if (!gate) return Promise.resolve({ state: 'skipped' });
  return gate.get().then(
    result => ({ result, state: result.fromReuse ? 'reuse' : 'fetched' }),
    error => ({ state: 'failed', error }),
  );
}

async function withGrace<T>(task: Promise<Slice<T>>, gate: EtaGate<T>): Promise<Slice<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<Slice<T>>(resolve => {
        timer = setTimeout(() => resolve({ result: gate.cached(), state: 'pending' }), NEW_TAIPEI_GRACE_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A result built while a source was still downloading: the caller should ask again shortly (ArrivalsResult.sourcePending). */
export function isPending(c: object): boolean {
  const s = (c as { states?: Combined<unknown, unknown>['states'] }).states;
  return s?.tpe === 'pending' || s?.ntpc === 'pending';
}

/** The cities that failed in a combined result (ArrivalsResult.failedSources), or undefined when none did. */
export function failedSources(c: object): City[] | undefined {
  const f = (c as { failed?: City[] }).failed;
  return f?.length ? [...f] : undefined;
}

/** Independent gates let a timely Taipei download serve while a slow New Taipei refresh continues in the background. */
export async function combineEta<A, B>(tpe: EtaGate<A> | null, ntpc: EtaGate<B> | null): Promise<Combined<A, B>> {
  const taipei = start(tpe),
    newTaipei = start(ntpc);
  const t = await taipei;
  const n = t.result && ntpc ? await withGrace(newTaipei, ntpc) : await newTaipei;
  if (t.state === 'failed' && !n.result) throw t.error;
  if (n.state === 'failed' && !t.result) throw n.error;
  // The other city served, so this is a partial result. A failed city falls back to its last good download, never to a fabricated or
  // relabelled one: cached() keeps that download's receipt time, and its rows keep their own (older) source clock.
  const failed: City[] = [];
  if (t.state === 'failed') {
    failed.push('tpe');
    t.result = tpe?.cached();
  }
  if (n.state === 'failed') {
    failed.push('ntpc');
    n.result = ntpc?.cached();
  }
  const results = [t.result, n.result].filter(r => r !== undefined);
  return {
    feed: { tpe: t.result?.feed ?? null, ntpc: n.result?.feed ?? null },
    fetchedAt: results.length ? Math.min(...results.map(r => r.fetchedAt)) : Date.now(),
    fromReuse: results.length > 0 && results.every(r => r.fromReuse),
    states: { tpe: t.state, ntpc: n.state },
    failed,
  };
}
