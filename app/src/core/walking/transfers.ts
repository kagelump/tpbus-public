// Walking transfers between stops: for each stop, the stops a short walk away, by the walking graph. The planner reads them
// as a CSR list (from stop → to stops, seconds). One bounded search per stop: about 2 s in Node for Taipei + New Taipei's 11.5k
// stops, so run it once per network, a slice at a time (buildTransfersInSlices), and keep the result. Pure.
import { inSlices, type WalkProvider, type WalkTargets } from './provider';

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
  const b = new TransferBuilder(walks, targets, maxS, maxM, from, to);
  for (let i = 0; i < targets.size; i++) b.stop(i);
  return b.done();
}

/** buildTransfers(), a slice at a time: awaits `pause()` whenever a slice has run `sliceMs`, so a page stays responsive. */
export async function buildTransfersInSlices(
  walks: WalkProvider,
  targets: WalkTargets,
  maxS: number,
  maxM: number,
  pause: () => Promise<void>,
  opts: { from?: ArrayLike<number>; to?: ArrayLike<number>; sliceMs?: number } = {},
): Promise<WalkTransfers> {
  const b = new TransferBuilder(walks, targets, maxS, maxM, opts.from, opts.to);
  await inSlices(targets.size, i => b.stop(i), pause, opts.sliceMs);
  return b.done();
}

class TransferBuilder {
  private readonly at: Int32Array;
  private readonly toList: number[] = [];
  private readonly sList: number[] = [];
  private readonly mList: number[] = [];
  private readonly stList: number[] = [];
  constructor(
    private readonly walks: WalkProvider,
    private readonly targets: WalkTargets,
    private readonly maxS: number,
    private readonly maxM: number,
    private readonly from?: ArrayLike<number>,
    private readonly to?: ArrayLike<number>,
  ) {
    this.at = new Int32Array(targets.size + 1);
  }
  /** Stop i's transfers (stops must come in order, from 0). */
  stop(i: number) {
    const t = this.targets;
    this.at[i] = this.toList.length;
    if (this.from && !this.from[i]) return;
    const r = this.walks.reachTimes({ lat: t.lat[i]!, lon: t.lon[i]! }, t, this.maxS, { maxM: this.maxM });
    for (let k = 0; k < r.target.length; k++) {
      const j = r.target[k]!;
      if (j === i || (this.to && !this.to[j])) continue;
      this.toList.push(j);
      this.sList.push(r.s[k]!);
      this.mList.push(r.m[k]!);
      this.stList.push(r.straight[k]!);
    }
  }
  done(): WalkTransfers {
    this.at[this.targets.size] = this.toList.length;
    return {
      at: this.at,
      to: Int32Array.from(this.toList),
      s: Float32Array.from(this.sList),
      m: Float32Array.from(this.mList),
      straight: Uint8Array.from(this.stList),
    };
  }
}
