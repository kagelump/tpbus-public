// Where the rider is, for the planner (trip setup design 2.1): a fresh fix, an older one it may use with its time, a fix on its way, or
// none. Pure, so the rules are tested here rather than only through the app root that wires them (app/bootstrap.ts).
import { LAST_FIX_MAX_MS, USER_FIX_MAX_ACCURACY_M, userFixUsable, type UserFix } from '../../core/user-fix';
import type { ReadStore } from '../../core/store';
import type { Here } from './controller';

/** What the location service says beside the fix. */
export interface HereLocation {
  supported: boolean;
  watching: boolean;
  permission: string;
}

export function planHere(fix: UserFix | null, now: number, location: HereLocation): Here {
  const old = fix; // the type guard below narrows `fix` to null on its false side, but an old or coarse fix is still a fix
  if (userFixUsable(fix, now)) return { kind: 'fresh', lat: fix.lat, lon: fix.lon };
  // An older fix may stand in, with its time; a coarse one may not (it could be blocks away, and "from HH:MM" would not say why).
  const precise = !!old && (old.accuracy === null || (Number.isFinite(old.accuracy) && old.accuracy <= USER_FIX_MAX_ACCURACY_M));
  if (old && precise && now - old.at <= LAST_FIX_MAX_MS) return { kind: 'last', lat: old.lat, lon: old.lon, at: old.at };
  if (location.supported && location.watching) return { kind: 'locating' };
  return { kind: 'none', denied: location.permission === 'denied' || !location.supported };
}

/** Resolves with `here()` once the store's fix changes, or after `ms`, whichever comes first. */
export function waitForFix<S extends { fix: unknown }>(state: ReadStore<S>, here: () => Here, ms: number): Promise<Here> {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      off();
      clearTimeout(timer);
      resolve(here());
    };
    const off = state.subscribe((now, prev) => {
      if (now.fix !== prev.fix) finish();
    });
    const timer = setTimeout(finish, ms);
  });
}
