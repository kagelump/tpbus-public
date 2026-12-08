// The rules that turn a write of the map intent into the scene's inputs (step 3.4i): the place index, the home marks' colours, and what
// a place change clears. Before 3.4i the map intent sink (src/app/map-intent-sink.ts) and each map host applied them; now only
// `applySceneWrite` (scene-channels.ts) does, for both hosts. ESLint keeps ui/ and renderers/ from importing this module, so a map host
// cannot grow its own copy of these rules again.
import type { Place } from '../core/types';
import { indexPlaces, type PlaceScanCounters } from './context-channels';
import type { SceneCatalog, SceneMarks, SceneSides } from './scene-channels';

/** The catalog for a place list: indexes it (one counted walk of the city), so a tap never walks it (#272). */
export function sceneCatalog(places: readonly Place[], weightOf: (p: Place) => number, counters: PlaceScanCounters): SceneCatalog {
  return { places, placeIndexByLoc: indexPlaces(places, counters), weightOf };
}

/** The marks input: the starred sides in `colors.starred`, the active one in `colors.active` (it wins when starred too). */
export function sceneMarks(
  marks: { active: string | null; starred: readonly string[] },
  colors: { active: number; starred: number },
): SceneMarks {
  const byLoc = new Map<string, number>(marks.starred.map(id => [id, colors.starred] as const));
  if (marks.active) byLoc.set(marks.active, colors.active);
  return { byLoc, active: marks.active };
}

/** Whether two marks inputs draw the same: the same sides in the same colours and the same active side. */
export function sameMarks(a: SceneMarks, b: SceneMarks): boolean {
  return a.byLoc.size === b.byLoc.size && [...a.byLoc].every(([id, c]) => b.byLoc.get(id) === c) && a.active === b.active;
}

/**
 * Whether `next` opens another place than `prev` (another set of sides, or none): its islands and crossings go then, on both maps
 * (contract §19 C5), and a side switch or a language change keeps them.
 */
export function placeChanged(prev: SceneSides, next: SceneSides): boolean {
  const ids = new Set(prev.locs.map(l => l.id));
  return next.locs.length !== prev.locs.length || next.locs.some(l => !ids.has(l.id));
}
