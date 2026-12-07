// What the map draws for signals, as pure data (no map, no DOM): which intersections get coloured approach heads, which get a single junction pin, and when heads fit on screen.
import { evaluate, type IntersectionState, type LightState, type SignalIntersection, type SignalStateBundle, type SiteRow } from './state';
import { axisTier, type Tier } from './tier';

/** Approach heads sit this far out along each arm and this far to the right of the incoming traffic (Taiwan drives on the right), roughly where the stop line and signal head are. */
export const ARM_M = 20,
  LATERAL_M = 4;
const M_PER_DEG = 111_320;
export const CODE: Record<LightState, string> = { green: 'g', red: 'r', unknown: 'u' };
export const TIER_LETTER: Record<Tier, string> = { high: 'h', mid: 'm', plan: 'p' };
/** Arms: movement group A runs along `axisDeg`, group B across it. `along` = bearing of the arm from the centre, relative to axisDeg. */
export const ARMS: { axis: 0 | 1; along: number }[] = [
  { axis: 0, along: 0 },
  { axis: 0, along: 180 },
  { axis: 1, along: 90 },
  { axis: 1, along: 270 },
];

export type PinKind = 'a' | 'j' | 'p';
export interface PinFeature {
  id: string;
  k: PinKind;
  icon: string;
  ax: 0 | 1;
  hd: number;
  lon: number;
  lat: number;
  /** published controller ids behind a site pin */ dev?: string[];
}

/** An intersection is "verified" when at least one axis has GPS evidence behind it (an official calibrated axis, or the older GPS-only fit). Only these are evaluated per tick and may carry a colour. */
export function isVerified(it: Pick<SignalIntersection, 'quality' | 'official' | 'controller'>): boolean {
  return (
    it.quality === 'experimental' ||
    axisTier(it, 0) === 'high' ||
    axisTier(it, 0) === 'mid' ||
    axisTier(it, 1) === 'high' ||
    axisTier(it, 1) === 'mid'
  );
}
const best = (a: Tier | null, b: Tier | null): Tier =>
  a === 'high' || b === 'high' ? 'high' : a === 'mid' || b === 'mid' ? 'mid' : 'plan';

/** Approach heads (one per arm) and the junction pin for one verified intersection, in the state `s`. */
export function liveFeatures(it: SignalIntersection, s: Pick<IntersectionState, 'modelled' | 'axisA' | 'axisB'>): PinFeature[] {
  const tiers: [Tier | null, Tier | null] = [axisTier(it, 0), axisTier(it, 1)],
    cos = Math.cos((it.lat * Math.PI) / 180);
  const out: PinFeature[] = [
    { id: it.id, k: 'j', icon: `sig-j-${TIER_LETTER[best(...tiers)]}`, ax: 0, hd: it.axisDeg, lon: it.lon, lat: it.lat },
  ];
  for (const a of ARMS) {
    const tier = tiers[a.axis] ?? 'plan',
      state: LightState = tier === 'plan' || !s.modelled ? 'unknown' : a.axis === 0 ? s.axisA : s.axisB;
    const bearing = ((it.axisDeg + a.along) * Math.PI) / 180,
      travel = bearing + Math.PI,
      right = travel + Math.PI / 2; // the arm lies at `bearing`; its traffic heads back toward the centre
    const north = ARM_M * Math.cos(bearing) + LATERAL_M * Math.cos(right),
      east = ARM_M * Math.sin(bearing) + LATERAL_M * Math.sin(right);
    out.push({
      id: it.id,
      k: 'a',
      icon: `sig-${CODE[state]}-${TIER_LETTER[tier]}`,
      ax: a.axis,
      hd: (((it.axisDeg + a.along + 180) % 360) + 360) % 360,
      lon: it.lon + east / (M_PER_DEG * cos),
      lat: it.lat + north / M_PER_DEG,
    });
  }
  return out;
}
/** Evaluate every verified intersection once; the signature changes only when a drawn icon does. */
/** Controllers drawn by the per-approach TSDM model instead (src/core/signals/heads.ts): the older two-axis model skips them. */
export type Covered = ReadonlySet<string>;
const coveredBy = (covered: Covered | undefined, dev: string | string[] | undefined) =>
  !!covered && !!dev && (Array.isArray(dev) ? dev.length > 0 && dev.every(d => covered.has(d)) : covered.has(dev));
export function liveSet(
  b: SignalStateBundle,
  tMs: number,
  clockU: number,
  nonStandard: ReadonlySet<string> | undefined,
  covered?: Covered,
  timedOnly = false,
): { features: PinFeature[]; sig: string; next: number | null } {
  const features: PinFeature[] = [];
  let sig = '',
    next: number | null = null;
  for (const it of b.intersections) {
    if (!isVerified(it) || coveredBy(covered, it.controller?.deviceId)) continue;
    const s = evaluate(it, tMs, clockU, nonStandard);
    for (const f of liveFeatures(it, s)) {
      if (timedOnly && (f.k !== 'a' || f.icon.startsWith('sig-u-'))) continue;
      features.push(f);
      sig += f.icon + ',';
    }
    if (s.nextChangeAtMs != null && (next == null || s.nextChangeAtMs < next)) next = s.nextChangeAtMs;
  }
  return { features, sig, next };
}
/** Unlit pins: every intersection that is not verified (a published plan exists, or there is no data at all) and every unverified published-controller site. Never a colour. */
export function staticFeatures(b: SignalStateBundle, covered?: Covered): PinFeature[] {
  const out: PinFeature[] = [];
  for (const it of b.intersections)
    if (!isVerified(it) && !coveredBy(covered, it.controller?.deviceId))
      out.push({
        id: it.id,
        k: 'p',
        icon: it.controller ? 'sig-j-p' : 'sig-none',
        ax: 0,
        hd: it.axisDeg,
        lon: it.lon,
        lat: it.lat,
        dev: it.controller ? [it.controller.deviceId] : undefined,
      });
  for (const [i, r] of (b.sites ?? []).entries()) {
    const [dev, lat, lon] = r as SiteRow;
    if (coveredBy(covered, dev)) continue;
    out.push({ id: `site:${i}`, k: 'p', icon: 'sig-j-p', ax: 0, hd: 0, lon, lat, dev: Array.isArray(dev) ? dev : [dev] });
  }
  return out;
}
export const siteName = (b: SignalStateBundle, id: string): string | undefined =>
  id.startsWith('site:') ? b.sites?.[Number(id.slice(5))]?.[3] || undefined : b.names?.[id];

/** Approach heads are shown only where their 20 m arms are far enough apart on screen (about 44 px; kept until 36 px so the mode does not flap). Foreshortening makes pitch matter: at pitch 60 the arms are half as long. */
export const metresToPx = (m: number, zoom: number, latDeg = 25.04) => (m * 2 ** zoom) / (78271.517 * Math.cos((latDeg * Math.PI) / 180));
export const APPROACH_ENTER_PX = 44,
  APPROACH_EXIT_PX = 36;
export function signalMode(zoom: number, pitchDeg: number, prev: boolean): boolean {
  const armPx = metresToPx(ARM_M, zoom) * Math.cos((pitchDeg * Math.PI) / 180);
  return prev ? armPx >= APPROACH_EXIT_PX : armPx >= APPROACH_ENTER_PX;
}

/** Icon pair key for an evaluated intersection (`sig-gr` = A green, B red; `sig-none` = nothing fitted). Used for change detection and tests. */
export const signalIcon = (s: Pick<IntersectionState, 'modelled' | 'axisA' | 'axisB'>) =>
  s.modelled ? `sig-${CODE[s.axisA]}${CODE[s.axisB]}` : 'sig-none';
