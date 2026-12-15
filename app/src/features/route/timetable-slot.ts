// features/route/timetable-slot: the launch-bundle hook of the route sheet's "Today's timetable" (ui/route-detail renders it closed).
// Until a rider first opens one, this only waits for that `toggle`; then it loads the timetable chunk (features/route/timetable), which
// from then on wires every render of the section itself. Nothing is downloaded before that first open.
import type { RouteDetail } from '../../core/route-detail';
import type * as TimetableChunk from './timetable';
import type { TimetableDeps } from './timetable';

type Chunk = typeof TimetableChunk;

/** Returns the sheet's per-render hook: call it after each render of the route sheet (`patched`: an ETA tick patched it in place, so
 *  the section is the one already wired, and an open one is only refilled). */
export function routeTimetableSlot(d: TimetableDeps, importChunk: () => Promise<Chunk> = () => import('./timetable')) {
  let chunk: Chunk | null = null,
    loading = false,
    cur: [HTMLDetailsElement, RouteDetail] | null = null;
  return (scope: ParentNode, detail: RouteDetail, patched = false): void => {
    const section = scope.querySelector<HTMLDetailsElement>('details[data-route-timetable]');
    if (!section || (patched && !chunk)) return;
    if (chunk) return patched ? chunk.refill(section) : chunk.mount(section, detail, d);
    if (!d.hosts) return section.parentElement?.remove();
    cur = [section, detail];
    section.addEventListener('toggle', () => {
      if (!section.open || loading) return;
      loading = true;
      importChunk().then(
        // The sheet may have re-rendered (or moved to another route) while the chunk loaded: mount the section it shows now.
        m => (chunk = m).mount(cur![0], cur![1], d, detail.routeId),
        () => {
          loading = false; // a failed chunk load (offline): closed again, so the next open asks again
          section.open = false;
          if (cur) cur[0].open = false;
        },
      );
    });
  };
}
