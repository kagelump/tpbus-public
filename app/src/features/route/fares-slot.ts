// features/route/fares-slot: the launch-bundle hook of a city route's fare rows (ui/route-detail renders a hidden `[data-route-fares]`
// inside "Route info"). Nothing is loaded until "Route info" is open: then it loads the fares chunk (features/route/fares), which
// downloads the city's fare feed once and fills the rows. Re-renders that keep the section open fill it again from the same feed.
import type { RouteDetail } from '../../core/route-detail';
import type * as FaresChunk from './fares';
import type { FareDeps } from './fares';

type Chunk = typeof FaresChunk;

/** `d` is null where fares are off (replays, native e2e). Returns the sheet's per-render hook: call it after each render. */
export function routeFaresSlot(d: FareDeps | null, importChunk: () => Promise<Chunk> = () => import('./fares')) {
  let chunk: Promise<Chunk> | null = null;
  const load = () => {
    if (!chunk) {
      chunk = importChunk();
      chunk.catch(() => (chunk = null)); // offline: the next open asks again
    }
    return chunk;
  };
  return (scope: ParentNode, detail: RouteDetail): void => {
    const el = scope.querySelector<HTMLElement>('[data-route-fares]');
    const info = el?.closest('details');
    if (!el || !info) return;
    if (!d) return el.remove();
    const fill = () => {
      if (!info.open || !el.isConnected || el.dataset.fareAsked) return;
      el.dataset.fareAsked = '1';
      // Asked again on the next open once this one settles: from the same downloaded feed, or after a failed download.
      load()
        .then(m => m.mount(el, detail, d))
        .catch(() => {})
        .finally(() => delete el.dataset.fareAsked);
    };
    if (info.open) fill();
    info.addEventListener('toggle', fill);
  };
}
