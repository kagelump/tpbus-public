import { normalizeDirBundle, type DirBundle } from '../core/signals/direction';
import { nowMs, tlog } from '../perf';
import { asset } from './asset';

let bundle: Promise<DirBundle | null> | null = null;
/** The per-approach TSDM bundle (scripts/build_signal_directions.py). Lazy and cached while it succeeds; a failure is forgotten so the next call retries. Null: the older two-axis model draws everything. */
export function loadSignalDirections(): Promise<DirBundle | null> {
  if (bundle) return bundle;
  const p = (async () => {
    const t0 = nowMs();
    try {
      const r = await fetch(asset('/geo/signal-direction.json'), { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) {
        bundle = null;
        return null;
      }
      const tx = await r.text(),
        j = normalizeDirBundle(JSON.parse(tx));
      tlog('fetch geo/signal-direction', t0, { kb: Math.round(tx.length / 1024) });
      if (!j) bundle = null;
      return j;
    } catch {
      bundle = null;
      return null;
    }
  })();
  return (bundle = p);
}
