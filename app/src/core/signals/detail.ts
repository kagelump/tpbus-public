// What the app can say about one light when it is tapped: the current state, how far it can be trusted and why. Pure; the UI only formats it.
import { evaluate, officialPlanAt, type LightState, type SignalIntersection } from './state';
import { axisTier, type Tier } from './tier';

export interface LightDetail {
  state: LightState;
  tier: Tier | null;
  axis: 0 | 1;
  /** seconds until the soonest moment this intersection's displayed state may change (an upper bound is not implied) */ nextChangeS:
    number | null;
  source: 'official' | 'gps' | 'none';
  planId?: string;
  cycleS?: number;
  /** calibrated edge uncertainty (s) and the held-out evaluation behind the tier */ edgeUncertaintyS?: number;
  agreement?: number;
  coverage?: number;
  crossings?: number;
  anchor?: 'individual' | 'corridor';
  match?: string;
}
export function lightDetail(
  it: SignalIntersection,
  axis: 0 | 1,
  tMs: number,
  clockU: number,
  nonStandard?: ReadonlySet<string>,
): LightDetail {
  const s = evaluate(it, tMs, clockU, nonStandard),
    tier = axisTier(it, axis),
    m = it.official ?? null;
  const c = (m?.conf ?? {}) as { heldout?: Record<string, { compatSupported?: number; coverage?: number; nCross?: number }> },
    h = c.heldout?.[String(axis)];
  const plan = m ? officialPlanAt(m, tMs) : null;
  return {
    state: !s.modelled || tier === 'plan' || tier === null ? 'unknown' : axis === 0 ? s.axisA : s.axisB,
    tier,
    axis,
    nextChangeS: s.nextChangeAtMs == null ? null : Math.max(0, Math.round((s.nextChangeAtMs - tMs) / 1000)),
    source: m ? 'official' : it.quality === 'experimental' ? 'gps' : 'none',
    planId: plan?.key,
    cycleS: plan?.cycleS,
    edgeUncertaintyS: m ? Math.round((m.u + clockU) * 10) / 10 : undefined,
    agreement: tier === 'plan' ? undefined : h?.compatSupported,
    coverage: tier === 'plan' ? undefined : h?.coverage,
    crossings: h?.nCross,
    anchor: m?.anchor,
    match: it.controller?.match,
  };
}
