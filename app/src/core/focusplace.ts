// Where the route view's two floating texts go: the stop name pills (beside their stop dot) and the next-bus distance chip (beside the bus).
// Pure screen-space logic (px, y down). Each takes the first free side of its anchor, keeps it until it is blocked, and returns to its
// usual side only when that has been clearly free for a moment, so a moving bus cannot make a text flap.
import type { Rect } from './stoplabels';

export type Side = 'top' | 'bottom' | 'right' | 'left';
export interface Size {
  w: number;
  h: number;
}
/** `since` = ms of the last side change. */
export interface Placement {
  side: Side;
  rect: Rect;
  since: number;
}
/** (x, y) = the stop on screen; `dotHalf` = half its dot's size; `gap` = clear px between dot and pill. */
export interface PillIn {
  key: string;
  x: number;
  y: number;
  dotHalf: number;
  gap: number;
  size: Size;
  prev?: Placement;
}
/** (x, y) = the bus centre. */
export interface ChipIn {
  x: number;
  y: number;
  size: Size;
  prev?: Placement;
}
export interface FocusLayoutIn {
  /** The visible map area. */
  band: Rect;
  /** Controls and captions drawn over the map. */
  chrome: Rect[];
  /** Stop dots; a pill ignores the one with its own key. */
  dots: { key: string; rect: Rect }[];
  /** The next bus: pills keep off it. */
  bus: Rect | null;
  /** In priority order. */
  pills: PillIn[];
  chip: ChipIn | null;
  nowMs: number;
  /** A finger is moving the map: pills keep their sides. */
  freezePills?: boolean;
}
export interface FocusLayoutOut {
  pills: Map<string, Placement>;
  chip: Placement | null;
}

export const PILL_SIDES: Side[] = ['top', 'bottom', 'right', 'left'],
  CHIP_SIDES: Side[] = ['bottom', 'top', 'right', 'left'];
/** Half the square that covers the next bus's rectangle at any heading. */
export const BUS_HALF = 18;
export const CHIP_GAP = 2,
  KEEP_TOL = 2,
  ENTER_PAD = 4,
  HOME_PAD = 10,
  HOME_DWELL_MS = 800;

export const squareAt = (x: number, y: number, half: number): Rect => ({ x0: x - half, y0: y - half, x1: x + half, y1: y + half });

/** A box of `size` on one side of an anchor that extends `halfW` x `halfH` around (cx, cy). */
export function sideRect(cx: number, cy: number, halfW: number, halfH: number, size: Size, side: Side, gap: number): Rect {
  const x0 = side === 'right' ? cx + halfW + gap : side === 'left' ? cx - halfW - gap - size.w : cx - size.w / 2;
  const y0 = side === 'bottom' ? cy + halfH + gap : side === 'top' ? cy - halfH - gap - size.h : cy - size.h / 2;
  return { x0, y0, x1: x0 + size.w, y1: y0 + size.h };
}

/** Slide a box along its side of the anchor (above/below: in x; left/right: in y) back into the band, by at most `maxSlide`. */
export function slideIntoBand(r: Rect, side: Side, band: Rect, maxSlide: number): Rect {
  const along = (lo: number, hi: number, min: number, max: number) =>
    Math.max(-maxSlide, Math.min(maxSlide, lo < min ? min - lo : hi > max ? max - hi : 0));
  const dx = side === 'top' || side === 'bottom' ? along(r.x0, r.x1, band.x0, band.x1) : 0;
  const dy = side === 'left' || side === 'right' ? along(r.y0, r.y1, band.y0, band.y1) : 0;
  return { x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy };
}

const area = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const inside = (r: Rect, band: Rect) => r.x0 >= band.x0 && r.x1 <= band.x1 && r.y0 >= band.y0 && r.y1 <= band.y1;
/** No obstacle comes closer than `pad` (a negative pad tolerates that much overlap). */
const clear = (r: Rect, obstacles: readonly Rect[], pad: number) =>
  !obstacles.some(o => r.x0 < o.x1 + pad && r.x1 > o.x0 - pad && r.y0 < o.y1 + pad && r.y1 > o.y0 - pad);

export function chooseSide(
  order: readonly Side[],
  rectOf: (side: Side) => Rect,
  obstacles: readonly Rect[],
  band: Rect,
  prev: Placement | undefined,
  nowMs: number,
  frozen = false,
): Placement {
  const kept = (side: Side): Placement => ({ side, rect: rectOf(side), since: prev!.since });
  const moved = (side: Side): Placement => (prev?.side === side ? kept(side) : { side, rect: rectOf(side), since: nowMs });
  if (prev && frozen) return kept(prev.side);
  const free = (side: Side, pad: number) => {
    const r = rectOf(side);
    return inside(r, band) && clear(r, obstacles, pad);
  };
  if (prev && free(prev.side, -KEEP_TOL)) {
    const home = order[0]!;
    return home !== prev.side && nowMs - prev.since >= HOME_DWELL_MS && free(home, HOME_PAD) ? moved(home) : kept(prev.side);
  }
  const open = order.find(side => free(side, ENTER_PAD));
  if (open) return moved(open);
  // Nothing fits: the side that hides the least, counting the part outside the band double.
  const cost = (side: Side) => {
    const r = rectOf(side),
      outside = (r.x1 - r.x0) * (r.y1 - r.y0) - area(r, band);
    return obstacles.reduce((sum, o) => sum + area(r, o), 0) + 2 * outside;
  };
  let best = order[0]!;
  for (const side of order) if (cost(side) < cost(best)) best = side;
  return prev && cost(prev.side) <= cost(best) * 1.1 + 1 ? kept(prev.side) : moved(best);
}

/** Pills first (each is tied to a fixed stop, so it moves rarely), then the chip around them. */
export function layoutRouteFocus(a: FocusLayoutIn): FocusLayoutOut {
  const pills = new Map<string, Placement>(),
    placed: Rect[] = [];
  for (const p of a.pills) {
    const obstacles = [...a.chrome, ...a.dots.filter(d => d.key !== p.key).map(d => d.rect), ...(a.bus ? [a.bus] : []), ...placed];
    const result = chooseSide(
      PILL_SIDES,
      side => sideRect(p.x, p.y, p.dotHalf, p.dotHalf, p.size, side, p.gap),
      obstacles,
      a.band,
      p.prev,
      a.nowMs,
      a.freezePills,
    );
    pills.set(p.key, result);
    placed.push(result.rect);
  }
  let chip: Placement | null = null;
  if (a.chip) {
    const { x, y, size, prev } = a.chip;
    chip = chooseSide(
      CHIP_SIDES,
      side => slideIntoBand(sideRect(x, y, BUS_HALF, BUS_HALF, size, side, CHIP_GAP), side, a.band, size.w / 2 - 6),
      [...a.chrome, ...a.dots.map(d => d.rect), ...placed],
      a.band,
      prev,
      a.nowMs,
    );
  }
  return { pills, chip };
}
