// Which side of its mark a planned trip's stop name takes on the GL JS map: one where the whole name is on the visible map, above the
// sheet, and clear of the destination's pin and of the names before it. MapLibre keeps names apart, but lets one run off the screen or
// under the sheet, so each name is given its side (`text-variable-anchor-offset`) again once the camera rests.
// iOS has the same rule in Swift (BusOverlay's TripNameSides): keep the two alike.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Anchor, Rect } from '../../core/stoplabels';

/** The names' size in px, the width they wrap at in ems, and their distance from the mark's middle in ems. */
export const NAME_SIZE = 13,
  NAME_MAX_EM = 9;
const NAME_GAP = 0.9,
  FAR_GAP = 1.7,
  /** Above or below and to one side: the name starts this far behind the mark's middle. */
  ASIDE = 0.4;
/** MapLibre draws a name above or below its mark this much closer than its offset says, in ems (measured with `showCollisionBoxes`). */
const CLOSER = 0.08;
/** The destination's pin in px, its tip on the point: the head's radius (as the planner's pin for choosing a point on the map), its white edge, and
 *  the image's size. */
export const PIN_R = 11,
  PIN_EDGE = 2,
  PIN_SIZE = { w: (PIN_R + PIN_EDGE) * 2, h: Math.ceil(PIN_EDGE + PIN_R * (1 + Math.SQRT2)) };
/** What a name keeps to the edge of the visible map, in px: its halo. */
const EDGE = 2;
/** The room MapLibre keeps around a name (the layer's `text-padding`) and around the pin (`icon-padding`'s default), in px. */
export const NAME_PAD = 3;
const PIN_PAD = 2;
/** A stop's ring and the rider's own dot, near enough, in px from the middle: a name over the rim still reads. */
const DOT_R = 5;
/** How long the camera rests before names change sides: a sheet drag ends a move on every frame. */
const REST_MS = 120;

export type Side = readonly [Anchor, readonly [number, number]];
/** MapLibre's anchors ('top': the name hangs below its mark) with their offsets in ems, first choice first, `gap` from the mark's middle. */
const sidesAt = (gap: number): Side[] => [
  ['top', [0, gap]],
  ['bottom', [0, -gap]],
  ['top-left', [-ASIDE, gap]],
  ['top-right', [ASIDE, gap]],
  ['left', [gap, 0]],
  ['right', [-gap, 0]],
  ['bottom-left', [-ASIDE, -gap]],
  ['bottom-right', [ASIDE, -gap]],
];
const NEAR = sidesAt(NAME_GAP),
  /** With the pin on the stop or beside it, only a name further off is clear of it. */
  SIDES = [...NEAR, ...sidesAt(FAR_GAP)];
/** Every near side, as `text-variable-anchor-offset` takes them: anchor and offset in turn. */
const ALL_SIDES = NEAR.flat();

/** Noto Sans Bold's advances, by the characters that share about one, in 105ths of an em (fitted to names MapLibre drew). */
const ADVANCES: Record<number, string> = {
  27: " .,'’",
  31: 'ijl:;-',
  34: '()IJ/',
  40: 'ft',
  46: 'r',
  50: 'csz',
  56: 'vxyELFSZ',
  61: 'aeokCPTY',
  67: 'hnuABKRVX',
  74: 'DGU&',
  80: 'HNOQ',
  86: 'w',
  97: 'mMW',
};
const ADVANCE = new Map(Object.entries(ADVANCES).flatMap(([n, chars]) => [...chars].map(ch => [ch, Number(n) / 105] as const)));
const advance = (ch: string) => ADVANCE.get(ch) ?? (ch.charCodeAt(0) >= 0x2e80 ? 1 : 0.6);

/** About how large a name is drawn, in px, a touch generous. The lines are broken as MapLibre breaks them (`determineLineBreaks`): evenly, so one can be
 *  wider than `NAME_MAX_EM`. */
export function nameSize(name: string): { w: number; h: number } {
  const chars = [...name],
    widthOf = (from: number, to: number) => chars.slice(from, to).reduce((sum, ch) => sum + advance(ch), 0),
    ink = (from: number, to: number) => chars.slice(from, to).reduce((sum, ch) => sum + (ch === ' ' ? 0 : advance(ch)), 0),
    total = widthOf(0, chars.length),
    target = total / Math.max(1, Math.ceil(total / NAME_MAX_EM)),
    wide = (i: number) => advance(chars[i]!) === 1;
  interface Break {
    at: number;
    prior: Break | null;
    badness: number;
  }
  const breaks: Break[] = [];
  const best = (at: number): Break => {
    const badness = (from: number) => {
      const off = ink(from, at) - target;
      return off * off * (at < chars.length ? 1 : off < 0 ? 0.5 : 2);
    };
    let found: Break = { at, prior: null, badness: badness(0) };
    for (const b of breaks) if (badness(b.at) + b.badness <= found.badness) found = { at, prior: b, badness: badness(b.at) + b.badness };
    return found;
  };
  for (let i = 1; i < chars.length; i++)
    if (/[ &)+\-/]/.test(chars[i - 1]!) || chars[i] === '(' || (wide(i - 1) && wide(i))) breaks.push(best(i));
  let lines = 0,
    widest = 0;
  for (let b: Break | null = best(chars.length); b; b = b.prior) {
    lines++;
    const from = b.prior?.at ?? 0;
    widest = Math.max(widest, widthOf(from, b.at) - (chars[b.at - 1] === ' ' ? advance(' ') : 0));
  }
  return { w: widest * 1.03 * NAME_SIZE, h: lines * 1.2 * NAME_SIZE };
}

const grown = (r: Rect, by: number): Rect => ({ x0: r.x0 - by, y0: r.y0 - by, x1: r.x1 + by, y1: r.y1 + by });
const meet = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

type Point = { x: number; y: number };
/** A name on a side: the box it fills there, and what speaks against it, in px. */
interface Spot {
  side: Side;
  box: Rect;
  cost: number;
}
/** What the names have to share the map with. */
interface Around {
  /** The whole map: a name must not leave it. */
  screen: Rect;
  /** The sheet over the map: along the bottom, or a column at the side on a short wide screen. */
  sheet?: Rect | null;
  /** Below what floats at the top of the map (the ⋯ button, a trip's pill). */
  top: number;
  /** The destination's pins. */
  pins: readonly Point[];
  /** The rings of the trip's stops, named or not, and of its start. */
  rings: readonly Point[];
  /** The rider's own dot, which is drawn over names. */
  you?: Point | null;
}
const pointRect = (p: Point): Rect => ({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
const gapTo = (box: Rect, p: Point) => Math.hypot(Math.max(box.x0 - p.x, 0, p.x - box.x1), Math.max(box.y0 - p.y, 0, p.y - box.y1));
/** The sides for a mark's name that are clear of `taken` and leave it whole on the screen, first choice first. Better where no button
 *  floats, off the rider's dot, not as near another ring as its own, where it would read as that stop's name, and near its own. */
function spots(m: NamedMark, { screen, top, you, rings }: Around, taken: readonly Rect[]): Spot[] {
  const { w, h } = nameSize(m.name),
    others = rings.filter(o => Math.hypot(o.x - m.x, o.y - m.y) > DOT_R * 2);
  return SIDES.map((side, k): Spot => {
    const [anchor, [dx, dy]] = side,
      x0 = m.x + dx * NAME_SIZE - (anchor.includes('left') ? 0 : anchor.includes('right') ? w : w / 2),
      y0 = m.y + (dy - Math.sign(dy) * CLOSER) * NAME_SIZE - (anchor.startsWith('top') ? 0 : anchor.startsWith('bottom') ? h : h / 2),
      box = { x0, y0, x1: x0 + w, y1: y0 + h },
      own = gapTo(box, m);
    const cost =
      Math.max(0, top - box.y0) +
      (you && meet(box, grown(pointRect(you), DOT_R)) ? 8 : 0) +
      others.filter(o => gapTo(box, o) <= own).length * 10 +
      (k < NEAR.length ? 0 : 4);
    return { side, box, cost };
  }).filter(
    ({ box }) =>
      box.x0 >= screen.x0 + EDGE &&
      box.x1 <= screen.x1 - EDGE &&
      box.y0 >= screen.y0 + EDGE &&
      box.y1 <= screen.y1 - EDGE &&
      !taken.some(t => meet(grown(box, NAME_PAD), t)),
  );
}

export interface NamedMark extends Point {
  name: string;
}
/**
 * A side for each name, by index, clear of the sheet, the pins and the other names; null (the name is not drawn) where it has none. Names
 * are placed with the trip's first and last stops first, and again with the fewest sides to choose from first, so one at the edge is not shut
 * in by a neighbour that could go anywhere: the order that names those two wins, then the one that names more, then the one with the better
 * sides.
 */
export function nameSides(marks: readonly NamedMark[], around: Around): (Side | null)[] {
  const { sheet } = around,
    fixed = [
      ...around.pins.map(p => grown({ x0: p.x - PIN_SIZE.w / 2, y0: p.y - PIN_SIZE.h, x1: p.x + PIN_SIZE.w / 2, y1: p.y }, PIN_PAD)),
      ...(sheet ? [sheet] : []),
    ],
    isEnd = (i: number) => i === 0 || i === marks.length - 1,
    order = marks.map((_, i) => i).sort((a, b) => Number(isEnd(b)) - Number(isEnd(a)) || a - b);
  const place = (indices: number[]) => {
    const taken = [...fixed],
      sides = marks.map((): Side | null => null);
    let named = 0,
      cost = 0;
    for (const i of indices) {
      const clear = spots(marks[i]!, around, taken);
      if (!clear.length) continue;
      const best = clear.reduce((a, s) => (s.cost < a.cost ? s : a));
      taken.push(grown(best.box, NAME_PAD));
      sides[i] = best.side;
      named += isEnd(i) ? marks.length : 1; // an end counts for more than all between
      cost += best.cost;
    }
    return { sides, named, cost };
  };
  const inOrder = place(order);
  if (!inOrder.cost && inOrder.sides.every(s => s)) return inOrder.sides;
  const choices = marks.map(m => spots(m, around, fixed).length),
    tight = place([...order].sort((a, b) => choices[a]! - choices[b]! || order.indexOf(a) - order.indexOf(b)));
  return tight.named > inOrder.named || (tight.named === inOrder.named && tight.cost < inOrder.cost) ? tight.sides : inOrder.sides;
}

type Marks = GeoJSON.FeatureCollection<GeoJSON.Point>;
const idOf = (f: Marks['features'][number]) => `${f.properties!.label}@${f.geometry.coordinates.join()}`;

/** Writes the trip's marks, and gives their names new sides when the camera comes to rest or the sheet has moved. */
export class PlanNames {
  private marks: Marks = { type: 'FeatureCollection', features: [] };
  /** The sides last chosen, by mark: a plan that updates keeps its names where they are. */
  private sides = new Map<string, Side | null>();
  /** The rider's own dot (lon, lat), or null. */
  you: [number, number] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private map: Pick<MapLibreMap, 'on' | 'project' | 'getPadding' | 'getCanvas' | 'isMoving'>,
    private send: (marks: Marks) => void,
    /** Read as it lies when the names are placed: the map's padding does not follow it to full height, nor to the side of a wide screen. */
    private sheet: Pick<HTMLElement, 'getBoundingClientRect'> | null = document.getElementById('sheet'),
  ) {
    map.on('moveend', () => this.schedule());
    map.on('resize', () => this.schedule());
  }

  set(marks: Marks) {
    this.marks = marks;
    this.write();
    this.schedule();
  }

  /** Place the names again, once things rest: also called when the sheet has moved. */
  schedule() {
    clearTimeout(this.timer);
    if (this.marks.features.some(f => f.properties!.label)) this.timer = setTimeout(() => this.place(), REST_MS);
  }

  private place() {
    if (this.map.isMoving()) return; // the move's own end comes back here
    const canvas = this.map.getCanvas(),
      { left, top } = canvas.getBoundingClientRect(),
      sheet = this.sheet?.getBoundingClientRect(),
      points = (...kinds: string[]) =>
        this.marks.features
          .filter(f => kinds.includes(f.properties!.kind))
          .map(f => ({ id: idOf(f), name: String(f.properties!.label), ...this.pointOf(f.geometry.coordinates) })),
      stops = points('planStop').filter(s => s.name),
      sides = nameSides(stops, {
        screen: { x0: 0, y0: 0, x1: canvas.clientWidth, y1: canvas.clientHeight },
        // Hidden, its rectangle is empty, at the corner.
        sheet: sheet?.width ? { x0: sheet.left - left, y0: sheet.top - top, x1: sheet.right - left, y1: sheet.bottom - top } : null,
        top: this.map.getPadding().top ?? 0,
        pins: points('planDestination'),
        rings: points('planStop', 'planStart'),
        you: this.you && this.pointOf(this.you),
      });
    this.sides = new Map(stops.map((s, i) => [s.id, sides[i] ?? null]));
    this.write();
  }

  private pointOf(at: readonly number[]): Point {
    const { x, y } = this.map.project(at as [number, number]);
    return { x, y };
  }

  /** Until the camera has rested, a new mark's name may take any side; one with no side gets none, and the layer leaves it out. */
  private write() {
    this.send({
      ...this.marks,
      features: this.marks.features.map(f => {
        const side = this.sides.get(idOf(f));
        return side === null ? f : { ...f, properties: { ...f.properties, sides: side ?? ALL_SIDES } };
      }),
    });
  }
}
