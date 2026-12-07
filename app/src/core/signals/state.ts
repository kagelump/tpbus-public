// Predicted traffic-signal states (experimental). Pure evaluation of a static bundle against the wall clock: no map, no network.
// Two kinds of schedule share one evaluator:
//  * OFFICIAL: Taipei's published timing plan (cycle, stage times, weekday/time-of-day selection, offset) with a GPS-calibrated clock correction and an axis assignment per stage.
//  * GPS-only: the v2 fallback, a two-phase schedule fitted from bus GPS alone.
// Both are MODEL ESTIMATES, never observed controller data. Whenever the evidence, the plan, the clock or the plan transition is not trustworthy the answer is 'unknown'.
export type LightState = 'green' | 'red' | 'unknown';
export interface PhaseWindow {
  /** seconds after the cycle start at which the movement group's green begins */ start: number;
  duration: number;
  /** this edge's own uncertainty (s), from the training ensemble; the plan-wide value applies when absent */ uStart?: number;
  uEnd?: number;
}
export interface SignalPlan {
  days: 'weekday' | 'weekend' | 'all';
  /** minutes after local midnight, [from, to) */ fromMinute: number;
  toMinute: number;
  cycleSeconds: number;
  /** cycle starts at epoch + k * cycleSeconds (UTC seconds) */ cycleEpochUtcSeconds: number;
  phaseA: PhaseWindow;
  phaseB: PhaseWindow;
  clearances: [number, number];
  /** green/red is reported as unknown this many seconds either side of a predicted green start or end */ boundaryUncertaintySeconds: number;
}
/** One axis over one published cycle: [startSecond, code] pairs in ascending order, the first starting at 0. code 0 = red, 1 = green, 2 = unknown (amber, a stage whose axis is unresolved, a transition stage). */
export type Timeline = Array<[number, 0 | 1 | 2]>;
export interface OfficialPlan {
  /** published cycle length (s) */ c: number;
  /** published offset 時差 (s) */ o: number;
  a: Timeline;
  b: Timeline;
}
export interface ScheduleRule {
  /** ISO weekdays this rule covers: 1 = Monday … 7 = Sunday */ days: number[];
  /** [start minute of day, plan key] in ascending order; each runs until the next */ segs: Array<[number, string]>;
}
export interface OfficialModel {
  deviceId: string;
  group?: string;
  schedule: ScheduleRule[];
  plans: Record<string, OfficialPlan>;
  /** calibrated clock correction (s): cycle phase = (seconds since local midnight − offset − eps) mod cycle */ eps: number;
  /** 1-sigma-ish bound of the displayed edge positions (s): calibration uncertainty, not a guarantee */ u: number;
  /** how the clock correction was obtained */ anchor: 'individual' | 'corridor';
  /** states are unknown for this many cycles after the plan in force changes (the controller is moving between plans) */ transitionCycles: number;
  /** separate confidence dimensions; none of them is a probability of being right */ conf?: Record<string, unknown>;
}
export interface SignalIntersection {
  id: string;
  lat: number;
  lon: number;
  /** compass bearing (deg, 0-180) of group A's road axis; group B is perpendicular */ axisDeg: number;
  quality: 'official' | 'experimental' | 'unsupported';
  plans: SignalPlan[];
  official?: OfficialModel | null;
  /** the published controller this intersection was matched to (a plan exists for it even when GPS could not verify it) */ controller?: {
    deviceId: string;
    match: string;
  } | null;
}
/** A published controller near a bus route that bus GPS has not verified: [deviceId | deviceIds, lat, lon, name]. Carries no phase and no colour. */
export type SiteRow = [string | string[], number, number, string?];
export interface SignalStateBundle {
  v: 2 | 3;
  /** unverified published controllers (drawn as unlit pins) */ sites?: SiteRow[];
  /** display names ("路A × 路B") keyed by intersection id */ names?: Record<string, string>;
  timezone: 'Asia/Taipei';
  trained?: Record<string, unknown>;
  /** last local date (YYYY-MM-DD) the holiday calendar covers; later dates are not trusted */ calendarThrough?: string;
  official?: { snapshotFetchedAt?: string; [k: string]: unknown };
  /** local dates (YYYY-MM-DD) on which published weekday plans are not trusted (public holidays, typhoon days) */ nonStandardDays?: string[];
  intersections: SignalIntersection[];
}
export interface IntersectionState {
  intersectionId: string;
  /** false: no schedule was ever fitted (draw one muted dot) */ modelled: boolean;
  axisA: LightState;
  axisB: LightState;
  /** epoch ms of the soonest moment a displayed state may change, or null */ nextChangeAtMs: number | null;
  source?: 'official' | 'gps';
}

const TAIPEI_OFFSET_S = 8 * 3600,
  DAY = 86400;
const mod = (a: number, n: number) => ((a % n) + n) % n;

interface Local {
  sec: number;
  dow: number;
  minute: number;
  sod: number;
  date: string;
}
function local(tMs: number): Local {
  const lf = tMs / 1000 + TAIPEI_OFFSET_S,
    l = Math.floor(lf),
    sod = mod(lf, DAY),
    dayN = Math.floor(l / DAY),
    d = new Date(dayN * DAY * 1000); // sod keeps the fraction: edges are evaluated to the millisecond
  return {
    sec: tMs / 1000,
    sod,
    minute: Math.floor(sod / 60),
    dow: mod(dayN + 3, 7) + 1 /* ISO: 1970-01-01 was a Thursday = 4 */,
    date: d.toISOString().slice(0, 10),
  };
}

/** The GPS-only plan in force at this instant (Taipei local day and time), or null: nothing outside a fitted schedule is guessed. */
export function selectPlan(plans: readonly SignalPlan[], tMs: number): SignalPlan | null {
  const { minute, dow } = local(tMs),
    weekday = dow >= 1 && dow <= 5;
  for (const p of plans)
    if ((p.days === 'all' || (p.days === 'weekday') === weekday) && minute >= p.fromMinute && minute < p.toMinute) return p;
  return null;
}

function axisState(phase: number, w: PhaseWindow, C: number, u: number, extra: number): LightState {
  const pos = mod(phase - w.start, C),
    uS = (w.uStart ?? u) + extra,
    uE = (w.uEnd ?? u) + extra; // pos: seconds since this group's green began
  if (Math.min(pos, C - pos) < uS || Math.abs(pos - w.duration) < uE) return 'unknown'; // near the start or the end of its green
  return pos < w.duration ? 'green' : 'red';
}
/** Seconds from `phase` until the next boundary +-u of either window (the soonest instant a state can change). */
function secondsToNextChange(phase: number, p: SignalPlan, u: number, extra: number): number {
  let best = p.cycleSeconds;
  for (const w of [p.phaseA, p.phaseB])
    for (const [edge, ue] of [
      [w.start, w.uStart ?? u],
      [w.start + w.duration, w.uEnd ?? u],
    ] as const)
      for (const d of [-ue - extra, ue + extra]) {
        const dt = mod(edge + d - phase, p.cycleSeconds);
        if (dt > 1e-6 && dt < best) best = dt;
      }
  return best;
}

// ------------------------------------------------------------------ official plans
interface Resolved {
  key: string;
  plan: OfficialPlan;
  segStartSod: number;
  segEndSod: number;
  changed: boolean;
}
/** Published plan in force at the local time, with the boundaries of its segment. `changed` = the previous segment ran a different plan (a real plan change at segStart). */
export function selectOfficial(m: OfficialModel, l: Local): Resolved | null {
  const rule = m.schedule.find(r => r.days.includes(l.dow));
  if (!rule) return null;
  const segs = rule.segs;
  let i = -1;
  for (let k = 0; k < segs.length; k++)
    if (segs[k]![0] <= l.minute) i = k;
    else break;
  if (i < 0) return null;
  const key = segs[i]![1],
    plan = m.plans[key];
  if (!plan) return null;
  // merge neighbouring segments that run the same plan so identical ids never look like a change
  let a = i,
    b = i;
  while (a > 0 && segs[a - 1]![1] === key) a--;
  while (b + 1 < segs.length && segs[b + 1]![1] === key) b++;
  const prevKey = a > 0 ? segs[a - 1]![1] : lastKeyOfPreviousDay(m, l.dow);
  return {
    key,
    plan,
    segStartSod: segs[a]![0] * 60,
    segEndSod: b + 1 < segs.length ? segs[b + 1]![0] * 60 : DAY,
    changed: prevKey !== key,
  };
}
function lastKeyOfPreviousDay(m: OfficialModel, dow: number): string | null {
  const rule = m.schedule.find(r => r.days.includes(((dow + 5) % 7) + 1));
  return rule && rule.segs.length ? rule.segs[rule.segs.length - 1]![1] : null;
}

/** The published plan in force at `tMs` (id and cycle length), for display only. */
export function officialPlanAt(m: OfficialModel, tMs: number): { key: string; cycleS: number; offsetS: number } | null {
  const r = selectOfficial(m, local(tMs));
  return r ? { key: r.key, cycleS: r.plan.c, offsetS: r.plan.o } : null;
}

function timelineState(tl: Timeline, C: number, pos: number, u: number): LightState {
  let i = 0;
  for (let k = 0; k < tl.length; k++)
    if (tl[k]![0] <= pos) i = k;
    else break;
  const code = tl[i]![1];
  if (code === 2) return 'unknown';
  const sinceStart = pos - tl[i]![0],
    toEnd = (i + 1 < tl.length ? tl[i + 1]![0] : C) - pos;
  const prevCode = tl[(i + tl.length - 1) % tl.length]![1],
    nextCode = tl[(i + 1) % tl.length]![1];
  if ((tl.length > 1 && prevCode !== code && sinceStart < u) || (tl.length > 1 && nextCode !== code && toEnd < u)) return 'unknown';
  return code === 1 ? 'green' : 'red';
}
function nextEdgeS(tl: Timeline, C: number, pos: number, u: number): number {
  let best = C;
  for (const [t] of tl)
    for (const d of [-u, u]) {
      const dt = mod(t + d - pos, C);
      if (dt > 1e-6 && dt < best) best = dt;
    }
  return best;
}

function evaluateOfficial(
  it: SignalIntersection,
  m: OfficialModel,
  tMs: number,
  clockU: number,
  bundleSkip: ReadonlySet<string> | undefined,
): IntersectionState {
  const unk = (next: number | null): IntersectionState => ({
    intersectionId: it.id,
    modelled: true,
    axisA: 'unknown',
    axisB: 'unknown',
    nextChangeAtMs: next,
    source: 'official',
  });
  const l = local(tMs);
  if (bundleSkip?.has(l.date)) return unk(tMs + (DAY - l.sod) * 1000); // not a standard published day: unknown until local midnight
  const r = selectOfficial(m, l);
  if (!r) return unk(null);
  const C = r.plan.c,
    extra = Math.max(0, clockU),
    u = m.u + extra;
  // Next moment the answer can change because of the SCHEDULE: segment end, or the end of the post-change transition window of the segment we are in or about to enter.
  const toSegEnd = (r.segEndSod - l.sod) * 1000,
    tTransEnd = r.changed ? r.segStartSod + m.transitionCycles * C - l.sod : -1;
  if (r.changed && l.sod < r.segStartSod + m.transitionCycles * C + extra)
    return unk(tMs + Math.max(1, Math.min(toSegEnd / 1000, tTransEnd + extra)) * 1000);
  const pos = mod(l.sod - r.plan.o - m.eps, C),
    edge = Math.min(nextEdgeS(r.plan.a, C, pos, u), nextEdgeS(r.plan.b, C, pos, u));
  // Arriving at a segment boundary the controller starts changing over: be unknown from the boundary on, and re-evaluate there.
  return {
    intersectionId: it.id,
    modelled: true,
    axisA: timelineState(r.plan.a, C, pos, u),
    axisB: timelineState(r.plan.b, C, pos, u),
    nextChangeAtMs: tMs + Math.min(edge * 1000, toSegEnd),
    source: 'official',
  };
}

/** `clockUncertaintyS` widens every uncertain zone: pass the device-clock error bound, or Infinity when the clock cannot be trusted. */
export function evaluate(it: SignalIntersection, tMs: number, clockUncertaintyS = 0, nonStandard?: ReadonlySet<string>): IntersectionState {
  const none = (modelled: boolean): IntersectionState => ({
    intersectionId: it.id,
    modelled,
    axisA: 'unknown',
    axisB: 'unknown',
    nextChangeAtMs: null,
  });
  if (!Number.isFinite(clockUncertaintyS)) return none(!!it.official || it.plans.length > 0);
  if (it.official) return evaluateOfficial(it, it.official, tMs, clockUncertaintyS, nonStandard);
  if (!it.plans.length) return none(false);
  if (nonStandard?.has(local(tMs).date)) return none(true);
  const p = selectPlan(it.plans, tMs);
  if (!p) return { ...none(true), nextChangeAtMs: nextPlanChangeMs(it.plans, tMs) };
  const u = p.boundaryUncertaintySeconds,
    extra = Math.max(0, clockUncertaintyS),
    phase = mod(tMs / 1000 - p.cycleEpochUtcSeconds, p.cycleSeconds);
  const change = nextPlanChangeMs(it.plans, tMs);
  return {
    intersectionId: it.id,
    modelled: true,
    axisA: axisState(phase, p.phaseA, p.cycleSeconds, u, extra),
    axisB: axisState(phase, p.phaseB, p.cycleSeconds, u, extra),
    nextChangeAtMs: Math.min(tMs + secondsToNextChange(phase, p, u, extra) * 1000, change ?? Infinity),
    source: 'gps',
  };
}

/** The next instant at which the GPS-only schedule starts or stops applying (06:30, 18:00, Friday to Saturday ...), searched forward at minute resolution for up to a week. */
export function nextPlanChangeMs(plans: readonly SignalPlan[], tMs: number): number | null {
  const cur = selectPlan(plans, tMs);
  const t0 = Math.floor(tMs / 60000) * 60000;
  for (let k = 1; k <= 7 * 24 * 60; k++) if (selectPlan(plans, t0 + k * 60000) !== cur) return t0 + k * 60000;
  return null;
}

/** Structural sanity of a loaded bundle: bad plans are dropped (that intersection becomes a muted dot, or falls back to its GPS-only plan) rather than trusted. v2 bundles load unchanged. */
export function normalizeBundle(b: unknown): SignalStateBundle | null {
  const o = b as SignalStateBundle | null;
  if (!o || (o.v !== 2 && o.v !== 3) || !Array.isArray(o.intersections)) return null;
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x),
    win = (w: PhaseWindow | undefined) => !!w && num(w.start) && num(w.duration) && w.duration > 0;
  const okPlan = (p: SignalPlan) =>
    !!p &&
    num(p.cycleSeconds) &&
    p.cycleSeconds >= 30 &&
    p.cycleSeconds <= 400 &&
    num(p.cycleEpochUtcSeconds) &&
    num(p.fromMinute) &&
    num(p.toMinute) &&
    num(p.boundaryUncertaintySeconds) &&
    win(p.phaseA) &&
    win(p.phaseB) &&
    p.phaseA.duration + p.phaseB.duration <= p.cycleSeconds &&
    (p.days === 'weekday' || p.days === 'weekend' || p.days === 'all');
  const okTl = (t: Timeline, c: number) =>
    Array.isArray(t) &&
    t.length > 0 &&
    t[0]![0] === 0 &&
    t.every(
      (e, i) =>
        Array.isArray(e) &&
        num(e[0]) &&
        (e[1] === 0 || e[1] === 1 || e[1] === 2) &&
        e[0] >= 0 &&
        e[0] < c &&
        (i === 0 || e[0] > t[i - 1]![0]),
    );
  const okOfficial = (m: OfficialModel | null | undefined): m is OfficialModel => {
    if (
      !m ||
      !num(m.eps) ||
      !num(m.u) ||
      m.u < 0 ||
      !num(m.transitionCycles) ||
      !Array.isArray(m.schedule) ||
      !m.schedule.length ||
      !m.plans
    )
      return false;
    return m.schedule.every(
      r =>
        Array.isArray(r.days) &&
        r.days.every(d => Number.isInteger(d) && d >= 1 && d <= 7) &&
        Array.isArray(r.segs) &&
        r.segs.length > 0 &&
        r.segs[0]![0] === 0 &&
        r.segs.every((sg, i) => {
          const pl = m.plans[sg[1]];
          return (
            num(sg[0]) &&
            sg[0] >= 0 &&
            sg[0] < 1440 &&
            (i === 0 || sg[0] > r.segs[i - 1]![0]) &&
            !!pl &&
            num(pl.c) &&
            pl.c >= 20 &&
            pl.c <= 400 &&
            num(pl.o) &&
            okTl(pl.a, pl.c) &&
            okTl(pl.b, pl.c)
          );
        }),
    );
  };
  const ints = o.intersections
    .filter(i => i && typeof i.id === 'string' && num(i.lat) && num(i.lon) && num(i.axisDeg))
    .map(i => ({ ...i, plans: (i.plans ?? []).filter(okPlan), official: okOfficial(i.official) ? i.official : null }));
  const sites = (Array.isArray(o.sites) ? o.sites : []).filter(
    (r): r is SiteRow =>
      Array.isArray(r) &&
      (typeof r[0] === 'string' || (Array.isArray(r[0]) && r[0].length > 0 && r[0].every(x => typeof x === 'string'))) &&
      num(r[1]) &&
      num(r[2]) &&
      r[1] > 24 &&
      r[1] < 26 &&
      r[2] > 121 &&
      r[2] < 122 &&
      (r[3] === undefined || typeof r[3] === 'string'),
  );
  const names: Record<string, string> = {};
  if (o.names && typeof o.names === 'object') for (const [k, v] of Object.entries(o.names)) if (typeof v === 'string') names[k] = v;
  return { ...o, intersections: ints, sites, names };
}

// ------------------------------------------------------------------ trust policies (clock, calendar, snapshot age)
export const DEFAULT_CLOCK_U_S = 5,
  SKEW_TOLERANCE_S = 2,
  UNTRUSTED_CLOCK_S = 60;
/** Device-clock allowance from one reading of a trusted source clock (the bus feed's own timestamp). A source stamp is always in the PAST, so a stamp ahead of the device is proof (a lower bound) that the
 *  device is behind by at least that much; a stamp behind the device proves nothing (the feed is merely stale). No latency allowance is needed in that direction. Every reading replaces the previous bound,
 *  so a corrected clock recovers on the next poll. Infinity (> 60 s behind) = untrusted: everything unknown. */
export function clockBoundS(sourceMs: number, deviceMs: number): number {
  const behind = (sourceMs - deviceMs) / 1000;
  if (!Number.isFinite(behind) || behind <= SKEW_TOLERANCE_S) return DEFAULT_CLOCK_U_S;
  return behind >= UNTRUSTED_CLOCK_S ? Infinity : behind + DEFAULT_CLOCK_U_S;
}
/** Taipei local date (YYYY-MM-DD) of an instant. */
export const localDate = (tMs: number): string => local(tMs).date;
/** True when the calendar does not cover this date (fail closed: weekday plans are not trusted on a day we cannot classify). */
export const beyondCalendar = (b: SignalStateBundle, tMs: number): boolean => !!b.calendarThrough && localDate(tMs) > b.calendarThrough;
