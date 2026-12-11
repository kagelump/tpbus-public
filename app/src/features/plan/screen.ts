// features/plan/screen: the journey planner as a navigation destination (`plan` frames). Tapping a place opens it (Ryan's design of
// 2026-12-11): the sheet at about half height with the route options, and the options' lines on the map, the one shown strong and the
// others faint. The session is the headless PlanController; the page's sheet chrome, camera and road shapes come in through Deps.
import type { RoadBundle } from '../../core/geometry/roadshapes';
import type { Lang } from '../../core/i18n';
import type { Detent, PlanFrame } from '../../core/navigation';
import type { StaticIndex } from '../../core/types';
import type { SemanticHighlight } from '../../renderer-api';
import type { PlanController, PlanOrigin, PlanView } from './controller';
import { optionLines } from './model';
import type { PlanSheetView } from './view';

export interface PlanScreenDeps {
  controller: PlanController;
  view: PlanSheetView;
  lang(): Lang;
  index(): StaticIndex;
  /** Where to plan from now: the rider's fresh fix, else the map's centre. */
  origin(): PlanOrigin;
  /** A source's road shapes (services/geo-bundles `cityShapes`). */
  shapes(source: string): Promise<RoadBundle | null>;
  writeLegs(legs: readonly SemanticHighlight[]): void;
  /** Show the sheet with the planner in it, at `detent`. */
  showSheet(detent: Detent): void;
  /** Frame these lon/lat points in the map above the sheet. */
  frame(points: readonly (readonly [number, number])[], detent: Detent): void;
  /** Record the shown option in the current frame (no history). */
  updateFrame(fn: (f: PlanFrame) => PlanFrame): void;
  detent(): Detent;
  /** Back out of the planner. */
  back(): void;
}

export class PlanScreen {
  private unsub: (() => void) | null = null;
  private shapes = new Map<string, RoadBundle | null>();
  private loading = new Set<string>();
  private framedKey: string | null = null;

  constructor(private readonly d: PlanScreenDeps) {}

  /** Mount `frame`: plan again (the time and live arrivals have moved on), keeping the option it showed. */
  apply(frame: PlanFrame): void {
    const d = this.d;
    this.unsub?.();
    this.framedKey = null;
    d.view.hidden = false;
    d.showSheet(frame.detent);
    this.unsub = d.controller.view.subscribe(v => this.render(v));
    void d.controller.start(frame.destination, d.origin(), frame.selectedKey);
    this.render(d.controller.view.get());
  }

  select(key: string): void {
    this.d.controller.select(key);
    this.d.updateFrame(f => ({ ...f, selectedKey: key }));
  }

  /** The language changed. */
  relabel(): void {
    this.d.controller.relabel();
  }

  release(): void {
    this.unsub?.();
    this.unsub = null;
    this.d.controller.release();
    this.d.writeLegs([]);
    this.d.view.hidden = true;
  }

  private render(v: PlanView): void {
    const d = this.d;
    d.view.render(v, d.lang());
    if (!v.plan) return d.writeLegs([]);
    const index = d.index();
    const lookup = (key: string) => {
      const source = key.slice(0, key.indexOf(':'));
      const bundle = this.shapes.get(source);
      if (bundle === undefined) this.loadShapes(source);
      return bundle?.patterns[key];
    };
    const legs: SemanticHighlight[] = [];
    let selectedPoints: (readonly [number, number])[] = [];
    v.plan.itineraries.forEach((it, i) => {
      const selected = v.rows[i]?.key === v.selectedKey;
      const lines = optionLines(it, index, lookup, selected).map(h => ({ ...h, id: `plan-${i}-${h.id}` }));
      if (selected) selectedPoints = lines.flatMap(l => l.points);
      // The one shown last, so it draws over the others.
      if (selected) legs.push(...lines);
      else legs.unshift(...lines);
    });
    d.writeLegs(legs);
    // Frame the shown option once per option (not on the live pass's redraw, which would move the map under the rider's thumb).
    if (v.selectedKey && v.selectedKey !== this.framedKey && v.origin && v.destination) {
      this.framedKey = v.selectedKey;
      d.frame([...selectedPoints, [v.origin.lon, v.origin.lat], [v.destination.lon, v.destination.lat]], d.detent());
    }
  }

  private loadShapes(source: string): void {
    if (this.loading.has(source)) return;
    this.loading.add(source);
    void this.d.shapes(source).then(
      b => {
        this.shapes.set(source, b);
        this.loading.delete(source);
        if (this.unsub) this.render(this.d.controller.view.get());
      },
      () => {
        this.shapes.set(source, null);
        this.loading.delete(source);
      },
    );
  }
}
