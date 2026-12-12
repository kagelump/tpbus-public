// Native map experiments switched at runtime from the Developer options page (⋯ → Settings, dev and VITE_DEBUG builds): saved in localStorage and
// sent to the native renderer in the render profile, so a switch applies at once, without a relaunch.

/** Labels avoid bus paths (iOS prototype, renderer contract §7): off, the roads of the buses that matter here (focused, the route's, those heading for the open stop), or every bus's
 * road. */
export type LabelsAvoidBusPaths = 'off' | 'near' | 'all';

const KEY = 'tpbus.debug.labelsAvoidBusPaths';
const listeners = new Set<() => void>();

export function labelsAvoidBusPaths(): LabelsAvoidBusPaths {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'near' || v === 'all' ? v : 'off';
  } catch {
    return 'off';
  }
}

export function setLabelsAvoidBusPaths(mode: LabelsAvoidBusPaths): void {
  try {
    if (mode === 'off') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {
    // private mode or blocked storage: the switch still applies until reload
  }
  current = mode;
  for (const fn of listeners) fn();
}

let current: LabelsAvoidBusPaths | null = null;

/** The mode in effect (the last one set this session, else the saved one). */
export function effectiveLabelsAvoidBusPaths(): LabelsAvoidBusPaths {
  return current ?? labelsAvoidBusPaths();
}

export function onNativeExperimentsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
