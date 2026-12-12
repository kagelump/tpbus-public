// services/crowding: polls one city's crowding feed (core/crowding, data/crowding) while the route view wants it, and holds the last
// snapshot. `want(city)` is called whenever the route's next-bus pick is re-judged; `want(null)` stops the poll at once and forgets the
// snapshot, so reopening a route never shows an old report. The poller (data/busfeeds/poller) pauses itself while the app is hidden.
import { CROWDING, type CrowdSnapshot } from '../core/crowding';
import type { StaticIndex } from '../core/types';
import type { City } from '../ports';

export interface CrowdingDeps {
  index(): StaticIndex;
  /** One download of `city`'s crowding feed, parsed against `idx`. */
  fetch(city: City, idx: StaticIndex, signal: AbortSignal): Promise<CrowdSnapshot>;
  poller<T>(
    fetch: (signal: AbortSignal) => Promise<T>,
    onBatch: (b: T) => void,
    o: { periodMs: number; onError(e: unknown): void },
  ): { start(): void; stop(): void };
  /** A new snapshot arrived (the next-bus line may change). */
  onChange(): void;
  onError(city: City, e: unknown): void;
}

export class CrowdingWatch {
  private city: City | null = null;
  private poller: { start(): void; stop(): void } | null = null;
  private snap: { snap: CrowdSnapshot; index: StaticIndex } | null = null;
  constructor(private readonly deps: CrowdingDeps) {}

  /** The city being polled, or null. */
  get polling(): City | null {
    return this.city;
  }
  /** The last snapshot, if it was parsed against the current index. */
  get snapshot(): CrowdSnapshot | null {
    return this.snap && this.snap.index === this.deps.index() ? this.snap.snap : null;
  }
  want(city: City | null): void {
    if (city === this.city) return;
    this.stop();
    if (!city) return;
    const { deps } = this;
    this.city = city;
    this.poller = deps.poller(
      signal => {
        const idx = deps.index();
        return deps.fetch(city, idx, signal).then(snap => ({ snap, index: idx }));
      },
      s => {
        if (this.city !== city) return;
        // An unchanged UpdateTime is the same snapshot downloaded again: keep its first arrival, so a frozen feed's reports age.
        const was = this.snap?.snap;
        this.snap = was && was.publishedAt === s.snap.publishedAt ? { ...s, snap: { ...s.snap, receivedAt: was.receivedAt } } : s;
        deps.onChange();
      },
      { periodMs: CROWDING.pollMs, onError: e => deps.onError(city, e) },
    );
    this.poller.start();
  }
  stop(): void {
    this.poller?.stop();
    this.poller = null;
    this.city = null;
    this.snap = null;
  }
}
