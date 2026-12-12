// The Keelung eBus provider switch (the Taipei–Keelung intercity buses), in the Developer options page (⋯ → Settings, dev and VITE_DEBUG builds only): use both sources
// (the default), force the live feed, or force the timetable, to see each state on a device. Saved in localStorage; a release build
// always uses `auto`. Read at each arrivals request (services/intercity.ts), so a change shows at the next refresh.
import type { IntercityMode } from '../core/intercity-arrivals';

const debugEnabled = () => import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1'; // as ui/debug.ts
const KEY = 'tpbus.debug.intercityMode';
const MODES: readonly IntercityMode[] = ['auto', 'live', 'schedule'];

export function intercityMode(): IntercityMode {
  if (!debugEnabled()) return 'auto';
  try {
    const v = localStorage.getItem(KEY) as IntercityMode | null;
    return v && MODES.includes(v) ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function setIntercityMode(mode: IntercityMode) {
  try {
    if (mode === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {
    // private mode or blocked storage: the default stays
  }
}
