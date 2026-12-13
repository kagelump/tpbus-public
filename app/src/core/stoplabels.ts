// Which stop names the map shows, and where. Pure screen-space logic (pixels): a priority score, a quota per zoom band with hysteresis, and placement that never draws a leader line:
// a label sits beside its own dot or is not shown.
export type Anchor = 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type Kind = 'search' | 'route' | 'near' | 'imp';
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface Cand {
  /** unique key of this label (a place can carry several when its dots are far apart on screen) */ pid: string;
  /** the stop locations this label names; its own dots never block it */ lids?: ReadonlySet<string>;
  text: string;
  x: number;
  y: number;
  /** the real place id and the representative stop location this label names (a tap on the label opens it) */ place?: string;
  repLid?: string;
  /** the anchor dot's lon/lat (carried through to the map feature) */ ll?: [number, number];
  kind: Kind | null;
  /** rank within its context (0 = best) */ rank: number;
  imp: number;
  terminal?: boolean;
  transfer?: boolean;
}
export interface Dot {
  pid: string;
  lid?: string;
  x: number;
  y: number;
  r: number;
  /** a dimmed background stop: the open route's names may cover it */ faint?: boolean;
}
/** A thick line segment no label may cover (the route view's approach path). */
export interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  r: number;
}
export interface Prev {
  anchor: Anchor;
  shownAt: number;
}
export interface Placed {
  pid: string;
  text: string;
  anchor: Anchor;
  kind: Kind;
  score: number;
}

const BOUNDS = [12, 13.5, 15, 16.5],
  HYST = 0.25;
/** Zoom band 0..4 with hysteresis: a band is kept while the zoom stays within 0.25 of its edges. */
export function zoomBand(z: number, prev: number): number {
  const lo = (b: number) => (b === 0 ? -Infinity : BOUNDS[b - 1]!),
    hi = (b: number) => (b === 4 ? Infinity : BOUNDS[b]!);
  if (z >= lo(prev) - HYST && z < hi(prev) + HYST) return prev;
  let b = 0;
  while (b < 4 && z >= BOUNDS[b]!) b++;
  return b;
}
export const CONTEXT_MAX = 8;
const IMP_QUOTA = [0, 2, 5, 10, 10], // map density review 2026-12-13: fewer names at city scale, none past 10
  IMP_QUOTA_CTX = [0, 0, 2, 4, 6];
/** Importance-label quota for a band; dense neighbourhoods (`dotsPer10k` = visible dots per 100x100 px) cut it. Context labels (search/route/nearby) have their own cap. */
export function importanceQuota(band: number, ctxOn: boolean, dotsPer10k: number): number {
  let q = (ctxOn ? IMP_QUOTA_CTX : IMP_QUOTA)[band]!;
  if (q === 0) return 0;
  q -= dotsPer10k > 12 ? 2 : dotsPer10k > 7 ? 1 : 0;
  return band >= 2 ? Math.max(1, q) : Math.max(0, q);
}
export function score(c: Cand, dCentre: number, wasShown: boolean): number {
  const ctx =
    c.kind === 'search' ? 1000 - 10 * c.rank : c.kind === 'route' ? 800 + (c.terminal ? 50 : 0) : c.kind === 'near' ? 600 - 10 * c.rank : 0;
  return ctx + 120 * (c.imp + (c.transfer ? 0.4 : 0)) - 40 * dCentre + (wasShown ? 60 : 0);
}
/** Approximate label box (bold 12 px, wraps at 8 em). */
export function labelSize(text: string, px = 12): { w: number; h: number } {
  const adv = (ch: string) => (ch.charCodeAt(0) > 0x2e80 ? px : px * 0.58);
  let lines = 1,
    run = 0,
    widest = 0;
  // MapLibre wraps at text-max-width (8 em) on spaces AND between CJK characters
  for (const word of text.split(/(\s+)/))
    for (const piece of /[\u2e80-\u9fff]/.test(word) ? [...word] : [word]) {
      const ww = [...piece].reduce((s, c) => s + adv(c), 0);
      if (run + ww > 8 * px && run > 0) {
        widest = Math.max(widest, run);
        lines++;
        run = ww;
      } else run += ww;
    }
  widest = Math.max(widest, run);
  return { w: Math.ceil(widest) + 4, h: Math.ceil(lines * px * 1.15) + 2 };
}
const ANCHORS: Anchor[] = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
/** Box of a label of size (w,h) placed at `anchor` of a dot at (x,y), `gap` px clear of it. MapLibre naming: 'left' = the text lies to the RIGHT of the dot. */
export function boxAt(x: number, y: number, w: number, h: number, a: Anchor, gap = 9): Rect {
  const dx = a.includes('left') ? gap : a.includes('right') ? -gap - w : -w / 2,
    dy = a === 'left' || a === 'right' ? -h / 2 : a.startsWith('top') ? gap : -gap - h;
  return { x0: x + dx, y0: y + dy, x1: x + dx + w, y1: y + dy + h };
}
const hit = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad;
export interface PlaceInput {
  cands: Cand[];
  dots: Dot[];
  /** hard obstacles (FABs, compass, menu, selected-stop callout, signal pins) */ rects: Rect[];
  segs?: Seg[];
  band: Rect;
  zoom: number;
  bandIdx: number;
  ctxOn: boolean;
  prev: Map<string, Prev>;
  nowMs: number;
}
/** Whether a segment of radius `s.r` comes within `pad` of a box (the box's corners are treated as square). */
export function segHitsRect(s: Seg, b: Rect, pad = 0): boolean {
  const grow = s.r + pad;
  let t0 = 0,
    t1 = 1;
  // Liang-Barsky: clip the segment's parameter range against each edge of the grown box.
  for (const [p, q] of [
    [s.x0 - s.x1, s.x0 - (b.x0 - grow)],
    [s.x1 - s.x0, b.x1 + grow - s.x0],
    [s.y0 - s.y1, s.y0 - (b.y0 - grow)],
    [s.y1 - s.y0, b.y1 + grow - s.y0],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}
/** Drop the labels that would only repeat a stop already named by a pill: those naming any of `lids`. */
export function dropNamedStops(cands: readonly Cand[], lids: ReadonlySet<string> | null | undefined): Cand[] {
  return cands.filter(c => !lids?.size || ![...(c.lids ?? [])].some(lid => lids.has(lid)));
}
/** Choose and place labels. Deterministic for a given input; a shown label keeps a bonus and tries its previous anchor first (hysteresis). */
export function placeStopLabels(a: PlaceInput): Placed[] {
  const cx = (a.band.x0 + a.band.x1) / 2,
    cy = (a.band.y0 + a.band.y1) / 2,
    half = Math.hypot(a.band.x1 - a.band.x0, a.band.y1 - a.band.y0) / 2 || 1;
  const area = Math.max(1, (a.band.x1 - a.band.x0) * (a.band.y1 - a.band.y0)),
    visible = a.dots.filter(d => d.x >= a.band.x0 && d.x <= a.band.x1 && d.y >= a.band.y0 && d.y <= a.band.y1).length;
  const impQ = importanceQuota(a.bandIdx, a.ctxOn, (visible * 10000) / area);
  const scored = a.cands
    .filter(c => c.x >= a.band.x0 && c.x <= a.band.x1 && c.y >= a.band.y0 && c.y <= a.band.y1)
    .map(c => ({ c, s: score(c, Math.hypot(c.x - cx, c.y - cy) / half, a.prev.has(c.pid)) }))
    .sort((p, q) => q.s - p.s || p.c.pid.localeCompare(q.c.pid));
  const out: Placed[] = [],
    boxes: Rect[] = [];
  let ctxN = 0,
    impN = 0;
  for (const { c, s } of scored) {
    const isCtx = c.kind !== null && c.kind !== 'imp';
    if (isCtx ? ctxN >= CONTEXT_MAX : impN >= impQ) continue;
    const { w, h } = labelSize(c.text, a.zoom >= 16 ? 13 : 12),
      prev = a.prev.get(c.pid)?.anchor,
      order = prev ? [prev, ...ANCHORS.filter(x => x !== prev)] : ANCHORS;
    for (const anc of order) {
      const b = boxAt(c.x, c.y, w, h, anc);
      if (b.x0 < a.band.x0 || b.x1 > a.band.x1 || b.y0 < a.band.y0 || b.y1 > a.band.y1) continue;
      if (
        boxes.some(o => hit(b, o, 4)) ||
        a.rects.some(o => hit(b, o)) ||
        a.segs?.some(s => segHitsRect(s, b, 2)) ||
        a.dots.some(
          d =>
            !(d.faint && c.kind === 'route') &&
            !(c.lids && d.lid ? c.lids.has(d.lid) : d.pid === c.pid) &&
            hit(b, { x0: d.x, y0: d.y, x1: d.x, y1: d.y }, d.r),
        )
      )
        continue;
      boxes.push(b);
      out.push({ pid: c.pid, text: c.text, anchor: anc, kind: c.kind ?? 'imp', score: s });
      if (isCtx) ctxN++;
      else impN++;
      break;
    }
  }
  return out;
}

/** Map-feature properties of a placed label. `pid` is always the ORIGINAL place id (never the split `#n` key) and `lid` the representative location, so a tap on the label can open the stop. */
export function labelProps(p: Placed, c: Cand) {
  return { pid: c.place ?? c.pid, lid: c.repLid ?? '', key: p.pid, text: p.text, anc: p.anchor, pr: Math.round(p.score), kind: p.kind };
}
