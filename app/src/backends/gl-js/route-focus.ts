// The route view's stop name pills and the next bus's distance chip, kept clear of each other (core/focusplace). This holds where each
// one is, so the DOM pills, the canvas chip and the stop labels that avoid them all read one answer. Nothing here reads layout per frame.
import { BUS_HALF, layoutRouteFocus, squareAt, type Placement, type Size } from '../../core/focusplace';
import type { Rect } from '../../core/stoplabels';

export interface FocusPill {
  /** Stable across redraws, so a pill keeps its side when the route overlay is rebuilt. */
  key: string;
  /** The callout the pill draws (presentation/context-channels.ts `callouts`): a tap on it on the gl renderer names it. */
  calloutId: string;
  lid: string;
  occurrence: number;
  lngLat: [number, number];
  /** The pill element, positioned relative to a zero-size marker on the stop. */
  el: HTMLElement;
  selected: boolean;
}
export interface FocusBus {
  x: number;
  y: number;
  lngLat: [number, number];
}
type Held = FocusPill & { size: Size; placement?: Placement; written?: string };

/** Half the stop dot's size and the gap to its pill (the dots are `.rt-stop-top`). */
const DOT = { selected: { half: 12, gap: 4 }, context: { half: 11, gap: 3 } };
/** Extra room around a pill for the stop labels: their drawn text can sit a few px from the estimated box. */
const LABEL_MARGIN = 4;
const ANYWHERE: Rect = { x0: -1e5, y0: -1e5, x1: 1e5, y1: 1e5 };

export class RouteFocus {
  private pills: Held[] = [];
  private chrome: { band: Rect; rects: Rect[] } = { band: ANYWHERE, rects: [] };
  private visible = true;
  private bus: [number, number] | null = null;
  private chipSize: Size | null = null;
  private chip: Placement | undefined;
  constructor(
    private project: (lngLat: [number, number]) => { x: number; y: number },
    private frozen: () => boolean,
    private onMoved: () => void,
  ) {}

  setPills(pills: FocusPill[]) {
    const before = new Map(this.pills.map(p => [p.key, p.placement] as const));
    this.pills = pills.map(p => ({ ...p, size: { w: 0, h: 0 }, placement: before.get(p.key) }));
    this.measure();
  }
  /** Read the pills' sizes (once per redraw, and again when fonts arrive), then place them. */
  measure() {
    for (const p of this.pills) if (p.el.offsetWidth) p.size = { w: p.el.offsetWidth, h: p.el.offsetHeight };
    this.solve();
  }
  setChrome(chrome: { band: Rect; rects: Rect[] }) {
    this.chrome = chrome;
    this.solve();
  }
  setVisible(visible: boolean) {
    this.visible = visible;
    this.solve();
    this.onMoved();
  }
  clear() {
    this.pills = [];
    this.visible = true;
    this.bus = null;
    this.chipSize = null;
    this.chip = undefined;
  }

  /** One frame of the bus layer: where the next bus is now and how big its chip is. Returns where to draw the chip. */
  layout(bus: FocusBus | null, chip: Size | null): Rect | null {
    this.bus = bus?.lngLat ?? null;
    this.chipSize = bus ? chip : null;
    if (!this.chipSize) this.chip = undefined;
    return this.solve(bus ?? undefined);
  }
  /** Place everything again from the latest known positions; `at` = the bus on screen, when the caller has it. */
  solve(at?: { x: number; y: number }): Rect | null {
    const bus = this.bus ? (at ?? this.project(this.bus)) : null;
    const pills = this.visible
      ? this.pills
          .filter(p => p.size.w > 0)
          .map(p => {
            const q = this.project(p.lngLat),
              dot = p.selected ? DOT.selected : DOT.context;
            return { held: p, x: q.x, y: q.y, dotHalf: dot.half, gap: dot.gap };
          })
      : [];
    if (!pills.length && !(bus && this.chipSize)) return null;
    const out = layoutRouteFocus({
      band: this.chrome.band,
      chrome: this.chrome.rects,
      nowMs: performance.now(),
      freezePills: this.frozen(),
      dots: pills.map(p => ({ key: p.held.key, rect: squareAt(p.x, p.y, p.dotHalf) })),
      bus: bus ? squareAt(bus.x, bus.y, BUS_HALF) : null,
      pills: pills.map(p => ({
        key: p.held.key,
        x: p.x,
        y: p.y,
        dotHalf: p.dotHalf,
        gap: p.gap,
        size: p.held.size,
        prev: p.held.placement,
      })),
      chip: bus && this.chipSize ? { x: bus.x, y: bus.y, size: this.chipSize, prev: this.chip } : null,
    });
    let moved = false;
    for (const { held, x, y } of pills) {
      const next = out.pills.get(held.key)!;
      moved ||= !!held.placement && held.placement.side !== next.side;
      held.placement = next;
      // The offset from the stop depends only on the side and the size, so the DOM is written only when one of those changes.
      const offset = `translate(${Math.round(next.rect.x0 - x)}px, ${Math.round(next.rect.y0 - y)}px)`;
      if (held.written !== offset) held.el.style.transform = held.written = offset;
    }
    this.chip = out.chip ?? undefined;
    if (moved) this.onMoved();
    return out.chip?.rect ?? null;
  }
  /** The pills and stop dots, for the stop labels to keep clear of. */
  obstacles(): Rect[] {
    if (!this.visible) return [];
    return this.pills.flatMap(p => {
      const q = this.project(p.lngLat),
        dot = squareAt(q.x, q.y, (p.selected ? DOT.selected : DOT.context).half);
      if (!p.placement) return [dot];
      const r = p.placement.rect;
      return [dot, { x0: r.x0 - LABEL_MARGIN, y0: r.y0 - LABEL_MARGIN, x1: r.x1 + LABEL_MARGIN, y1: r.y1 + LABEL_MARGIN }];
    });
  }
  /** The stop a tap on a pill means (the pills themselves take no pointer events). */
  pillAt(point: { x: number; y: number }): { occurrence: number; lid: string; calloutId: string } | null {
    if (!this.visible) return null;
    const hit = this.pills.find(p => {
      const r = p.placement?.rect;
      return !!r && point.x >= r.x0 && point.x <= r.x1 && point.y >= r.y0 && point.y <= r.y1;
    });
    return hit ? { occurrence: hit.occurrence, lid: hit.lid, calloutId: hit.calloutId } : null;
  }
  lids(): string[] {
    return this.pills.map(p => p.lid);
  }
}
