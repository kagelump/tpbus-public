// Walking transfers between stops (#362): for each stop, the stops a short walk away, by the walking graph. The planner reads them
// as a CSR list (from stop → to stops, seconds). One bounded search per stop: about 2 s in Node for Taipei + New Taipei's 11.5k
// stops, so run it once off the main thread (or at build) and keep the result, not on every network build. Pure.
import type { WalkProvider, WalkTargets } from './provider';

export interface WalkTransfers {
  /** Entries of stop s are [at[s], at[s + 1]). */
  at: Int32Array;
  to: Int32Array;
  s: Float32Array;
  m: Float32Array;
  /** 1 where the walk is the straight-line estimate (a stop off the graph). */
  straight: Uint8Array;
}

/**
 * Transfers from every stop with `from[s]` set to every other stop with `to[s]` set, within maxS seconds and maxM metres on foot.
 * `targets` must be the provider's targets for the same stops, in the same order.
 */
export function buildTransfers(
  walks: WalkProvider,
  targets: WalkTargets,
  maxS: number,
  maxM: number,
  from?: ArrayLike<number>,
  to?: ArrayLike<number>,
): WalkTransfers {
  const n = targets.size;
  const at = new Int32Array(n + 1);
  const toList: number[] = [],
    sList: number[] = [],
    mList: number[] = [],
    stList: number[] = [];
  for (let i = 0; i < n; i++) {
    at[i] = toList.length;
    if (from && !from[i]) continue;
    const r = walks.reachTimes({ lat: targets.lat[i]!, lon: targets.lon[i]! }, targets, maxS, { maxM });
    for (let k = 0; k < r.target.length; k++) {
      const j = r.target[k]!;
      if (j === i || (to && !to[j])) continue;
      toList.push(j);
      sList.push(r.s[k]!);
      mList.push(r.m[k]!);
      stList.push(r.straight[k]!);
    }
  }
  at[n] = toList.length;
  return { at, to: Int32Array.from(toList), s: Float32Array.from(sList), m: Float32Array.from(mList), straight: Uint8Array.from(stList) };
}
