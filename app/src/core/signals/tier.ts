import type { SignalIntersection } from './state';

/** How far the colour of a light can be trusted. Drawn as the dot's outline so the fill (green / red / grey) keeps meaning "now":
 *  high = verified against bus GPS on held-out days, mid = verified but weaker, plan = Taipei publishes a timing plan for this junction but GPS could not tell which road it serves (no colour, dashed outline). */
export type Tier = 'high' | 'mid' | 'plan';
export const TIER_COLOURS: Record<Tier, string> = { high: '#0B6B4B', mid: '#E39A00', plan: '#5E6B75' };
export const TIER_CODE: Record<Tier, string> = { high: 'h', mid: 'm', plan: 'p' },
  TIERS: Tier[] = ['high', 'mid', 'plan'];
export const HIGH_COMPAT = 0.9,
  HIGH_COVERAGE = 0.75;
/** Confidence tier of one movement group's light. Thresholds apply to the held-out day evaluation stored in the bundle; they only label confidence, they never turn a colour on. */
export function axisTier(it: Pick<SignalIntersection, 'quality' | 'official' | 'controller'>, axis: 0 | 1): Tier | null {
  const m = it.official;
  if (m) {
    const c = (m.conf ?? {}) as {
      axes?: Record<string, boolean>;
      heldout?: Record<string, { compatSupported?: number; coverage?: number }>;
    };
    if (!c.axes?.[axis === 0 ? 'A' : 'B']) return 'plan';
    const h = c.heldout?.[String(axis)];
    return h && (h.compatSupported ?? 0) >= HIGH_COMPAT && (h.coverage ?? 0) >= HIGH_COVERAGE ? 'high' : 'mid';
  }
  if (it.quality === 'experimental') return 'mid';
  return it.controller ? 'plan' : null;
}
