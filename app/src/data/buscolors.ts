import type { BusColors } from '../core/buscolor';
import { asset } from './asset';
import { timeoutSignal } from '../platform/timeout-signal';
let bundle: Promise<BusColors | null> | null = null;
/** Lazy, cached; failure means "buses keep the default colour". */
export function loadBusColors(): Promise<BusColors | null> {
  return (bundle ??= fetch(asset('/geo/bus-colors.json'), { signal: timeoutSignal(15_000) })
    .then(r => (r.ok ? r.json() : null))
    .then(j => (j && j.v === 2 && j.operators ? (j as BusColors) : null))
    .catch(() => null));
}
