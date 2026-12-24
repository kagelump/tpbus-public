// Live-tunable presentation parameters for the debug tuning panel. Defaults are the shipped look; the panel (ui/debug.ts, its sliders in
// ui/tune-params.ts) edits them at runtime.
import { LIVE_VIEW } from '../core/prediction/policy';

export const TUNE_DEFAULTS = {
  labelSide: 84,
  labelAlong: 40,
  labelRadial: 62,
  labelSep: 10,
  leaderOpacity: 0.55,
  washWidth: 12.5,
  washBlur: 0.6,
  washOpacity: 0.9,
  washLighten: 0.15,
  edgeOpacity: 0.9,
  edgeWidth: 1.6,
  lowZoomStrength: 0.8,
  unselDim: 0.45,
  fadeStartA: 0.95,
  fadeMidPos: 0.25,
  fadeMidA: 0.75,
  fadeTailPos: 0.6,
  fadeTailA: 0.3,
  fadeEndA: 0,
  chevOpacity: 0.85,
  chevSpacingM: 14,
  chevSize: 1,
  chevMarch: 14,
  busDelay: LIVE_VIEW.delayMs / 1000,
  busMax: 600,
  busMidZoom: 15.5,
  busMinZoom: 12,
  bayOpacity: 0.7,
  islDim: 0.5,
};
export type TuneKey = keyof typeof TUNE_DEFAULTS;
const KEYS = Object.keys(TUNE_DEFAULTS) as TuneKey[];
const KEY = 'tpbus.tune';
export const tune: Record<string, number> = { ...TUNE_DEFAULTS };
// Sliders that no longer exist (bus size, 3D detail zoom, trail) are dropped once, so an old saved panel does not linger in storage.
const VER_KEY = 'tpbus.tune.v',
  VER = 3;
try {
  const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'),
    old = Number(localStorage.getItem(VER_KEY) ?? 1) < VER;
  if (old) {
    for (const k of ['busScale', 'busDetailZoom', 'busTrailOpacity', 'busTrailWidth']) delete s[k];
    localStorage.setItem(VER_KEY, String(VER));
    localStorage.setItem(KEY, JSON.stringify(s));
  }
  for (const k of KEYS) if (typeof s[k] === 'number') tune[k] = s[k];
} catch {
  /* ignore */
}
const subs = new Set<(key: string) => void>();
export const onTune = (f: (key: string) => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(tune));
  } catch {
    /* ignore */
  }
};
export function setTune(key: string, v: number) {
  if (tune[key] === v) return;
  tune[key] = v;
  save();
  for (const f of subs) f(key);
}
export function resetTune() {
  for (const k of KEYS) tune[k] = TUNE_DEFAULTS[k];
  save();
  for (const f of subs) f('*');
}
/** Gradient stops along the lane: strictly increasing positions, clamped. */
export function fadeStops() {
  const mid = Math.min(0.9, Math.max(0.01, tune.fadeMidPos!)),
    tail = Math.min(0.98, Math.max(mid + 0.02, tune.fadeTailPos!));
  return { mid, tail };
}
