import { normalizeBundle, type SignalStateBundle } from '../core/signals/state';
import { nowMs, tlog } from '../perf';
import { asset } from './asset';

let bundle: Promise<SignalStateBundle | null> | null = null;
/** Lazy and cached while it succeeds; a failure is forgotten so the next call retries. Null: the overlay has nothing to draw. Independent of the ETA predictor's signal-phase.json. */
export function loadSignalState(): Promise<SignalStateBundle | null> {
  if (bundle) return bundle;
  const p = (async () => {
    const t0 = nowMs();
    try {
      const r = await fetch(asset('/geo/signal-state.json'), { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) {
        bundle = null;
        return null;
      }
      const tx = await r.text(),
        j = normalizeBundle(JSON.parse(tx));
      tlog('fetch geo/signal-state', t0, { kb: Math.round(tx.length / 1024) });
      if (!j) bundle = null;
      return j;
    } catch {
      bundle = null;
      return null;
    }
  })();
  return (bundle = p);
}
