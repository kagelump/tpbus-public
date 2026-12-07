// Live-tunable presentation parameters for the debug tuning panel. Defaults are the shipped look; the panel (ui/debug.ts) edits them at runtime.
import { LIVE_VIEW } from '../core/prediction/policy';

export interface Param {
  key: string;
  label: string;
  group: string;
  min: number;
  max: number;
  step: number;
  def: number;
  hint?: string;
}
export const PARAMS: Param[] = [
  {
    key: 'labelSide',
    group: 'Labels',
    label: 'Distance beside the road (px)',
    min: 0,
    max: 220,
    step: 2,
    def: 84,
    hint: 'push to the right of travel, the kerb / building side',
  },
  {
    key: 'labelAlong',
    group: 'Labels',
    label: 'Slide away from the intersection (px)',
    min: 0,
    max: 140,
    step: 2,
    def: 40,
    hint: 'along the road, away from the cross street so labels do not cover it',
  },
  {
    key: 'labelRadial',
    group: 'Labels',
    label: 'Fallback push from centre (px)',
    min: 0,
    max: 200,
    step: 2,
    def: 62,
    hint: 'used when a stop has no lane data',
  },
  { key: 'labelSep', group: 'Labels', label: 'Min gap between labels (px)', min: 0, max: 60, step: 1, def: 10 },
  { key: 'leaderOpacity', group: 'Labels', label: 'Leader line opacity', min: 0, max: 1, step: 0.05, def: 0.55 },
  { key: 'washWidth', group: 'Highlight', label: 'Wash width (m)', min: 3, max: 30, step: 0.5, def: 12.5 },
  { key: 'washBlur', group: 'Highlight', label: 'Wash edge blur (px)', min: 0, max: 8, step: 0.1, def: 0.6 },
  { key: 'washOpacity', group: 'Highlight', label: 'Wash opacity (selected)', min: 0, max: 1, step: 0.05, def: 0.9 },
  {
    key: 'washLighten',
    group: 'Highlight',
    label: 'Wash lightness (0 = direction colour)',
    min: 0,
    max: 0.9,
    step: 0.05,
    def: 0.15,
    hint: 'a paler fill reads cleaner on the grey road; the edges carry the colour',
  },
  { key: 'edgeOpacity', group: 'Highlight', label: 'Edge line opacity', min: 0, max: 1, step: 0.05, def: 0.9 },
  { key: 'edgeWidth', group: 'Highlight', label: 'Edge line width (px at z18)', min: 0, max: 5, step: 0.1, def: 1.6 },
  {
    key: 'lowZoomStrength',
    group: 'Highlight',
    label: 'Strength when zoomed out (z15)',
    min: 0,
    max: 1,
    step: 0.05,
    def: 0.8,
    hint: 'full strength from z19; unselected directions disappear below z16',
  },
  {
    key: 'unselDim',
    group: 'Highlight',
    label: 'Unselected strength',
    min: 0,
    max: 1,
    step: 0.05,
    def: 0.45,
    hint: 'thin grey centre line + chevrons of the directions not selected',
  },
  {
    key: 'fadeLen',
    group: 'Fade (along travel)',
    label: 'Fade length (m)',
    min: 30,
    max: 400,
    step: 5,
    def: 180,
    hint: 'the lane is drawn this far from the stop, so the fade is the same at every stop',
  },
  { key: 'fadeStartA', group: 'Fade (along travel)', label: 'Alpha at the stop', min: 0, max: 1, step: 0.05, def: 0.95 },
  {
    key: 'fadeMidPos',
    group: 'Fade (along travel)',
    label: 'Knee 1 position (0 = stop, 1 = far end)',
    min: 0.02,
    max: 0.9,
    step: 0.01,
    def: 0.25,
  },
  { key: 'fadeMidA', group: 'Fade (along travel)', label: 'Knee 1 alpha', min: 0, max: 1, step: 0.05, def: 0.75 },
  { key: 'fadeTailPos', group: 'Fade (along travel)', label: 'Knee 2 position', min: 0.05, max: 0.97, step: 0.01, def: 0.6 },
  { key: 'fadeTailA', group: 'Fade (along travel)', label: 'Knee 2 alpha', min: 0, max: 1, step: 0.02, def: 0.3 },
  { key: 'fadeEndA', group: 'Fade (along travel)', label: 'Alpha at the far end', min: 0, max: 1, step: 0.02, def: 0 },
  { key: 'chevOpacity', group: 'Chevrons', label: 'Opacity', min: 0, max: 1, step: 0.05, def: 0.85 },
  { key: 'chevSpacingM', group: 'Chevrons', label: 'Spacing (m)', min: 3, max: 30, step: 0.5, def: 14 },
  { key: 'chevSize', group: 'Chevrons', label: 'Size (x)', min: 0.3, max: 2.5, step: 0.05, def: 1 },
  {
    key: 'chevMarch',
    group: 'Chevrons',
    label: 'March speed (px/s, 0 = still)',
    min: 0,
    max: 60,
    step: 1,
    def: 14,
    hint: 'selected direction only; off when the system asks for reduced motion',
  },
  {
    key: 'busDelay',
    group: 'Buses',
    label: 'Render delay (s, 0 = estimate now)',
    min: 0,
    max: 60,
    step: 1,
    def: LIVE_VIEW.delayMs / 1000,
    hint: 'positive values show an earlier position for comparison',
  },
  {
    key: 'busMax',
    group: 'Buses',
    label: 'Max buses drawn (nearest the screen centre)',
    min: 0,
    max: 3500,
    step: 25,
    def: 600,
    hint: '0 = no buses; the HUD shows drawn / in view',
  },
  {
    key: 'busMidZoom',
    group: 'Buses',
    label: 'Live dots from zoom',
    min: 12,
    max: 19,
    step: 0.25,
    def: 15.5,
    hint: 'below it the dots refresh on a zoom-dependent interval (slower the further out) and carry no labels; above it they follow the buses at 12 fps with route labels and GPS report dots',
  },
  { key: 'busMinZoom', group: 'Buses', label: 'Hide buses below zoom', min: 8, max: 16, step: 0.25, def: 12 },
  {
    key: 'bayLen',
    group: 'Boarding bay',
    label: 'Length behind the stop (m)',
    min: 0,
    max: 40,
    step: 1,
    def: 16,
    hint: 'buses pull up with the stop pole at their front door',
  },
  { key: 'bayOpacity', group: 'Boarding bay', label: 'Opacity', min: 0, max: 1, step: 0.05, def: 0.7 },
  { key: 'islDim', group: 'Islands', label: 'Unselected island strength', min: 0, max: 1, step: 0.05, def: 0.5 },
];
const KEY = 'tpbus.tune';
export const tune: Record<string, number> = Object.fromEntries(PARAMS.map(p => [p.key, p.def]));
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
  for (const p of PARAMS) if (typeof s[p.key] === 'number') tune[p.key] = s[p.key];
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
  for (const p of PARAMS) tune[p.key] = p.def;
  save();
  for (const f of subs) f('*');
}
/** Gradient stops along the lane: strictly increasing positions, clamped. */
export function fadeStops() {
  const mid = Math.min(0.9, Math.max(0.01, tune.fadeMidPos!)),
    tail = Math.min(0.98, Math.max(mid + 0.02, tune.fadeTailPos!));
  return { mid, tail };
}
