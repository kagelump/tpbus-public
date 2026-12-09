// The launch grid (gl): a faint grid over the style's background while the first view's base tiles are still loading, so a launch with no
// cached tiles shows a map being drawn rather than a flat colour. Launch only, and once: it is laid after the splash has gone (a grid added
// while the splash fades could flash for a few frames), and taken away when the base source settles, the launch's tile cap passes or the
// map first moves. The iOS renderer draws its own (TPBusRenderer's background grid). Before step 3.7 MapAdapter drew this.
import type { Map as MapLibreMap } from 'maplibre-gl';

export const LAUNCH_GRID = 'launch-grid';

export interface LaunchGridDeps {
  /** Whether the style can be written now (not between rebuilds: map-rebuild.ts `styleWritable`). */
  writable: (map: MapLibreMap) => boolean;
  /** Whether the base map's source has settled (gl-map-driver.ts `baseSettled`). */
  settled: () => boolean;
  /** When the launch is over whatever the tiles do (performance.now() ms): the launch's tile cap. */
  deadline: number;
  now?: () => number;
}

export class LaunchGrid {
  private pending = false;
  private done = false;
  private readonly now: () => number;

  constructor(
    private readonly map: MapLibreMap,
    private readonly deps: LaunchGridDeps,
  ) {
    this.now = deps.now ?? (() => performance.now());
  }

  /** Whether the launch still wants a grid: not dismissed, before the cap, the style writable and the base still loading. */
  private wanted(): boolean {
    return !this.done && this.now() < this.deps.deadline && this.deps.writable(this.map) && !this.deps.settled();
  }

  /** The splash is going: lay the grid once it has gone, if the base map is still loading then. */
  show(splashGone: Promise<void>): void {
    if (this.pending || !this.wanted()) return;
    this.pending = true;
    this.map.on('movestart', this.dismiss);
    void splashGone.then(() => {
      if (!this.pending) return;
      this.pending = false;
      if (this.wanted()) this.install();
      else this.dismiss();
    });
  }

  private install(): void {
    const m = this.map;
    const order = m.getLayersOrder();
    const background = order.indexOf('background');
    if (background < 0 || m.getLayer('background')?.type !== 'background' || m.getLayer(LAUNCH_GRID)) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.fillStyle = 'rgba(60,80,70,0.13)';
    ctx.fillRect(0, 0, 64, 2);
    ctx.fillRect(0, 0, 2, 64);
    m.addImage(LAUNCH_GRID, ctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
    m.addLayer({ id: LAUNCH_GRID, type: 'background', paint: { 'background-pattern': LAUNCH_GRID } }, order[background + 1]);
  }

  /** The launch is over (the base settled, the cap passed) or the map moved: take the grid away for good. */
  dismiss = (): void => {
    this.pending = false;
    this.done = true;
    const m = this.map;
    m.off('movestart', this.dismiss);
    if (!this.deps.writable(m)) return;
    if (m.getLayer(LAUNCH_GRID)) m.removeLayer(LAUNCH_GRID);
    if (m.hasImage(LAUNCH_GRID)) m.removeImage(LAUNCH_GRID);
  };
}
