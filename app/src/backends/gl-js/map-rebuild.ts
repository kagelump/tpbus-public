import type { Map as MapLibreMap } from 'maplibre-gl';
// MapLibre throws its style away and builds it again from a snapshot in two cases: after the WebGL context is lost (`Map._contextLost`,
// then `_contextRestored`), and after it restarts its workers, which it does when they do not answer a ping on a return to the foreground
// (`Dispatcher.watchWorkers`, then `Map._handleWorkersRestarted`; iOS kills a hidden page's workers under memory pressure). Both fire
// `webglcontextlost`, then `webglcontextrestored`.
//
// The snapshot is `Style.serialize()` plus the images: sources with their GeoJSON data, layers with the paint, layout and filters set at
// runtime, and every image survive. It keeps only the stylesheet's `state` defaults, so the live global state and all feature state are
// gone, and each owner of such state has to write it again (MapAdapter.restoreAfterRebuild calls them).
//
// While the context is lost (from a moment to many seconds) `map.style` is null and most map writes throw a TypeError. After either
// rebuild the new style loads on the next animation frame, and until then writes throw "Style is not done loading". Code that writes to
// the map unprompted (frames, timers) checks `styleWritable` and leaves the write to the restore.

/**
 * True when the map's style can take writes (paint, layout, filters, global and feature state, source data). Reads MapLibre internals:
 * `Map.style` (null after `_contextLost`) and `Style._loaded` (the flag behind `Style._checkLoaded`). Check again on a MapLibre upgrade.
 */
export function styleWritable(map: MapLibreMap): boolean {
  if ((map as { kind?: string }).kind === 'native') return true; // MapLibre Native: writes are queued until its style has loaded
  const style = (map as unknown as { style: { _loaded?: boolean } | null | undefined }).style;
  return !!style?._loaded;
}

/** Calls `restore` each time MapLibre has rebuilt the map's style (see above), once the new style has loaded and takes writes. */
export function onStyleRebuilt(map: MapLibreMap, restore: () => void): void {
  map.on('webglcontextrestored', () => {
    if (styleWritable(map)) restore();
    else map.once('style.load', () => restore());
  });
}
