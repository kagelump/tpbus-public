// Shared payload validation and framing-band geometry for TPBusRenderer backends (Contract §§4, 6, 7). Pure: no SDK or DOM.
import type { FramingWatch, GeoBounds, LonLat, MapCallout, SceneTransaction, SignalHead, Viewport } from './index';

export function validLonLat(pt: LonLat | undefined): boolean {
  return (
    Array.isArray(pt) &&
    pt.length === 2 &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1]) &&
    pt[0] >= -180 &&
    pt[0] <= 180 &&
    pt[1] >= -90 &&
    pt[1] <= 90
  );
}

export function validCallout(c: MapCallout): boolean {
  return (
    !!c.id &&
    typeof c.text === 'string' &&
    c.text.length > 0 &&
    validLonLat(c.anchor) &&
    Number.isFinite(c.priority) &&
    (c.colorIndex === undefined || (Number.isInteger(c.colorIndex) && c.colorIndex >= 0 && c.colorIndex <= 4))
  );
}

function ascendingWindows(ws: readonly { validUntilEpochMs: number }[]): boolean {
  for (let i = 0; i < ws.length; i++) {
    if (!Number.isFinite(ws[i]!.validUntilEpochMs)) return false;
    if (i > 0 && ws[i]!.validUntilEpochMs < ws[i - 1]!.validUntilEpochMs) return false;
  }
  return true;
}

const LIGHT_STATES = ['red', 'amber', 'green', 'unknown'];
/** A head's web map look: known light states, each movement once, in L S R. */
function validLook(look: NonNullable<SignalHead['look']>): boolean {
  if (!LIGHT_STATES.includes(look.ball.state)) return false;
  const seen = new Set<string>();
  for (const m of look.movements) {
    if (!['L', 'S', 'R'].includes(m.move) || seen.has(m.move) || !LIGHT_STATES.includes(m.state)) return false;
    seen.add(m.move);
  }
  return true;
}

export function validSignalHead(h: SignalHead): boolean {
  if (!h.id || !validLonLat(h.coordinate) || !Number.isFinite(h.bearingDeg) || !ascendingWindows(h.phases)) return false;
  const seen = new Set<string>();
  for (const lamp of h.arrowLamps ?? []) {
    if (!['L', 'S', 'R'].includes(lamp.move) || seen.has(lamp.move) || !ascendingWindows(lamp.windows)) return false;
    seen.add(lamp.move);
  }
  if (h.look && !validLook(h.look)) return false;
  return h.emphasisMove === undefined || ['L', 'S', 'R'].includes(h.emphasisMove);
}

export function validFramingWatch(w: FramingWatch): boolean {
  if (!w.id || !Number.isFinite(w.marginPt) || w.marginPt < 0) return false;
  return w.target.kind === 'vehicle' ? !!w.target.id : validLonLat(w.target.coordinate);
}

function validBikeCounts(c: NonNullable<SceneTransaction['replace']['bikeCounts']>): boolean {
  const { ids, n, tone } = c;
  if (!Array.isArray(ids) || !Array.isArray(n) || !Array.isArray(tone) || n.length !== ids.length || tone.length !== ids.length)
    return false;
  for (let i = 0; i < ids.length; i++) {
    const v = n[i]!;
    if (typeof ids[i] !== 'string' || !ids[i] || !Number.isInteger(v) || v < 0 || v > 999 || !Number.isInteger(tone[i])) return false;
  }
  return true;
}

/**
 * Whether a transaction's non-fleet parts are malformed (the whole transaction is then rejected with `invalidPayload`, atomically).
 * Fleet dependencies are validated separately because they can be recoverable (`missingPath`).
 */
export function invalidSceneParts(replace: SceneTransaction['replace']): boolean {
  if (replace.viewport && (replace.viewport.widthPt < 0 || replace.viewport.heightPt < 0)) return true;
  if (replace.context?.callouts) {
    const ids = new Set<string>();
    for (const c of replace.context.callouts) {
      if (!validCallout(c) || ids.has(c.id)) return true;
      ids.add(c.id);
    }
  }
  if (replace.signals && !replace.signals.heads.every(validSignalHead)) return true;
  if (
    replace.bikes &&
    (typeof replace.bikes.visible !== 'boolean' ||
      (replace.bikes.selectedId !== undefined && !replace.bikes.selectedId) ||
      (replace.bikes.label !== undefined && (typeof replace.bikes.label !== 'string' || !replace.bikes.selectedId)) ||
      (replace.bikes.dim !== undefined && typeof replace.bikes.dim !== 'boolean'))
  )
    return true;
  if (replace.bikeCounts && !validBikeCounts(replace.bikeCounts)) return true;
  if (
    replace.metro &&
    (typeof replace.metro.visible !== 'boolean' ||
      (replace.metro.dim !== undefined && typeof replace.metro.dim !== 'boolean') ||
      (replace.metro.selected !== undefined && !validMetroSelection(replace.metro.selected)))
  )
    return true;
  if (replace.watches) {
    const ids = new Set<string>();
    for (const w of replace.watches) {
      if (!validFramingWatch(w) || ids.has(w.id)) return true;
      ids.add(w.id);
    }
  }
  return false;
}

/**
 * Whether a screen point (logical pt, from the map's top-left) lies inside the viewport's framing band shrunk by `marginPt`.
 * The margin is clamped to a quarter of the band's width and height, as Smart Follow's band test always has.
 */
export function insideFramingBand(p: { x: number; y: number }, viewport: Viewport, marginPt: number): boolean {
  const ins = viewport.framingInsets;
  const bandW = viewport.widthPt - ins.left - ins.right;
  const bandH = viewport.heightPt - ins.top - ins.bottom;
  const mx = Math.min(marginPt, bandW / 4);
  const my = Math.min(marginPt, bandH / 4);
  return (
    p.x >= ins.left + mx && p.x <= viewport.widthPt - ins.right - mx && p.y >= ins.top + my && p.y <= viewport.heightPt - ins.bottom - my
  );
}

/** The four corners of the framing band (logical pt, from the map's top-left). */
export function framingBandCorners(viewport: Viewport): { x: number; y: number }[] {
  const ins = viewport.framingInsets;
  const x0 = ins.left,
    x1 = viewport.widthPt - ins.right,
    y0 = ins.top,
    y1 = viewport.heightPt - ins.bottom;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x0, y: y1 },
    { x: x1, y: y1 },
  ];
}

export function boundsOf(points: readonly LonLat[]): GeoBounds | null {
  const ok = points.filter(validLonLat);
  if (!ok.length) return null;
  return {
    west: Math.min(...ok.map(p => p[0])),
    east: Math.max(...ok.map(p => p[0])),
    south: Math.min(...ok.map(p => p[1])),
    north: Math.max(...ok.map(p => p[1])),
  };
}

/** The open MRT station (§21): a point, and exits with a point and a label each. */
function validMetroSelection(s: unknown): boolean {
  if (!s || typeof s !== 'object') return false;
  const { at, exits, name = '' } = s as { at?: unknown; exits?: unknown; name?: unknown };
  return (
    validLonLat(at as LonLat | undefined) &&
    typeof name === 'string' &&
    Array.isArray(exits) &&
    exits.every(
      e =>
        !!e &&
        typeof e === 'object' &&
        validLonLat((e as { at?: LonLat }).at) &&
        typeof (e as { label?: unknown }).label === 'string' &&
        ((e as { near?: unknown }).near === undefined || typeof (e as { near?: unknown }).near === 'boolean'),
    )
  );
}
