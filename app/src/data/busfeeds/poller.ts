// Polls a bus feed while someone is looking at buses: immediate on start and on returning to the app, one request at a time, cancelled on
// stop, exponential backoff on failure. The blob changes every ~5 s, so a poll is never a cache hit; keep the period deliberate. A GPS
// poller is given a cadence (core/feed-cadence `GpsCadence`) that polls at the rate its buses report.
import type { Batch } from '../../core/prediction/types';
import type { PollCadence } from '../../core/feed-cadence';
import type { Cancel } from '../../ports';
import { LIVE_POLLER_PORTS, type PollerPorts } from '../poller';
import { work } from '../../measurement/work';

/** Default poll period, when the caller gives none (services/fleet always does: core/live-demand GPS_POLL_MS, A2_POLL_MS). */
export const DEFAULT_PERIOD_MS = 20_000;

/** Polls `fetchBatch` (a bus position batch by default; the stop-event feed reuses it with its own batch type). */
export class BusFeedPoller<T = Batch> {
  private timer: Cancel | undefined;
  private unsubscribe: Cancel | null = null;
  private ac: AbortController | null = null;
  private active = false;
  private fails = 0;
  private gen = 0;
  constructor(
    private fetchBatch: (signal: AbortSignal) => Promise<T>,
    private onBatch: (b: T) => void,
    /** `periodMs` is the period without a cadence, and the base of the failure backoff; `cadence` chooses each delay after a success. */
    private o: { periodMs?: number; maxBackoffMs?: number; onError?: (e: unknown) => void; cadence?: PollCadence<T> } = {},
    private ports: PollerPorts = LIVE_POLLER_PORTS,
  ) {}
  private hidden() {
    return this.ports.presence.hidden();
  }
  /** Only visibility; connectivity does not start or stop a bus feed. */
  private vis = (e: string) => {
    if (!this.active) return;
    if (e === 'hidden') this.cancel();
    else if (e === 'visible') this.tick();
  };
  start() {
    if (this.active) return;
    this.active = true;
    this.fails = 0;
    this.unsubscribe ??= this.ports.presence.subscribe(this.vis);
    if (!this.hidden()) this.tick();
  }
  stop() {
    this.active = false;
    this.cancel();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
  private clearTimer() {
    this.timer?.();
    this.timer = undefined;
  }
  private cancel() {
    this.gen++;
    this.clearTimer();
    this.ac?.abort();
    this.ac = null;
  }
  private async tick() {
    if (!this.active || this.ac) return; // one request at a time
    this.clearTimer();
    const gen = this.gen,
      ac = (this.ac = new AbortController());
    try {
      const b = await this.fetchBatch(ac.signal);
      if (gen === this.gen && this.active) {
        this.fails = 0;
        this.o.cadence?.observe(b, this.ports.clock.now());
        work('fleet_ingest', () => this.onBatch(b));
      }
    } catch (e) {
      if (gen === this.gen && this.active && !ac.signal.aborted) {
        this.fails++;
        this.o.onError?.(e);
      }
    }
    if (this.ac === ac) this.ac = null;
    if (gen === this.gen && this.active && !this.hidden()) {
      const period = this.o.periodMs ?? DEFAULT_PERIOD_MS,
        wait = this.fails
          ? Math.min(this.o.maxBackoffMs ?? 120_000, period * 2 ** this.fails)
          : (this.o.cadence?.delayMs(this.ports.clock.now()) ?? period);
      this.timer = this.ports.scheduler.after(wait, () => {
        this.timer = undefined;
        this.tick();
      });
    }
  }
}
