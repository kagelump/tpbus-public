// Each live direction's latest rows (core/kl-eta, which says why), and the clock they are judged on.
import type { KlDirection } from './kl-eta';

/** A direction as last seen, with the clock its rows are judged on. */
export interface KlSnapshot {
  direction: KlDirection;
  /** The site's `time` when these rows last changed (or the latest `time` when no row counts down); null without a site clock. */
  clock: number | null;
  /** Device time this answer arrived. */
  receivedAt: number;
}

const signature = (d: KlDirection) => d.rows.map(r => `${r.seq}:${r.code}:${r.plate ?? ''}:${r.info}`).join('|');

/** Each direction's latest rows and their change clock. An answer older than the one held is ignored (it is not newer data). */
export class KlSnapshots {
  private readonly held = new Map<string, { snap: KlSnapshot; sig: string }>();
  /** `key`: what the direction is held under (core/intercity liveKey); the path id by default. */
  ingest(d: KlDirection, receivedAt: number, key: string = String(d.path)): KlSnapshot {
    const prev = this.held.get(key);
    if (prev && d.serverTime !== null && prev.snap.direction.serverTime !== null && d.serverTime < prev.snap.direction.serverTime)
      return prev.snap;
    const sig = signature(d),
      counting = d.rows.some(r => r.code !== null && r.code >= 0);
    const clock = !counting || !prev || prev.sig !== sig || prev.snap.clock === null ? d.serverTime : prev.snap.clock;
    const snap: KlSnapshot = { direction: d, clock, receivedAt };
    this.held.set(key, { snap, sig });
    return snap;
  }
  get(key: number | string): KlSnapshot | undefined {
    return this.held.get(String(key))?.snap;
  }
}
