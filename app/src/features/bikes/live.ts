// Polls the live YouBike counts while the map shows the stations (contract §20 `bikeCounts`): the proxy's compact answer every
// POLL_MS; when the proxy fails, Taipei's own feed (~960 KB) instead, at most every FALLBACK_MS, or at once when the rider asks for it
// (a tap on a station whose count is old). Nothing is fetched while the page is hidden or the stations are off screen.
import { readProxyCounts, readTaipeiFeed, type BikeLiveTable } from '../../core/bike-live';

/**
 * The proxy's compact `GET /ntpc/youbike` (private proxy/, 60 s; config.ts SITE_ORIGIN) and Taipei's own feed (~960 KB), the fallback.
 * Test builds (`?fixture`, native-e2e replay) ask neither: their badges stay plain.
 */
export const BIKE_COUNTS_URL: string | null =
  __FIXTURES__ || import.meta.env.VITE_NATIVE_E2E === '1' ? null : 'https://tpbus.hinoka.org/ntpc/youbike';
export const BIKE_TAIPEI_FEED_URL = 'https://tcgbusfs.blob.core.windows.net/dotapp/youbike/v2/youbike_immediate.json';

export const POLL_MS = 60_000;
/** The direct feed's least interval when the proxy is down (Ryan: every 5 to 10 minutes, or when forced). */
export const FALLBACK_MS = 5 * 60_000;
/** A forced fetch is skipped within this long of the last one. */
const FORCE_GAP_MS = 15_000;
const TIMEOUT_MS = 15_000;

export interface BikeLiveDeps {
  /** The proxy's `GET /ntpc/youbike`; null: no live counts at all (test builds). */
  proxyUrl: string | null;
  directUrl: string;
  fetchJson(url: string, timeoutMs: number): Promise<unknown>;
  now(): number;
  hidden(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  onData(table: BikeLiveTable): void;
  /** After every scheduled poll, whatever it brought (counts and labels age even when no new data comes). */
  onTick(): void;
}

export class BikeLivePoller {
  private active = false;
  private timer: unknown = null;
  private inFlight = false;
  private lastPoll = -Infinity;
  private lastDirect = -Infinity;

  constructor(private readonly deps: BikeLiveDeps) {}

  /** The stations are on screen (or not): polls start at once and stop when they go. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    if (on) this.schedule(this.deps.now() - this.lastPoll >= POLL_MS ? 0 : POLL_MS - (this.deps.now() - this.lastPoll));
    else this.cancel();
  }

  /** The page came back to the foreground (or went away). */
  visibilityChanged(): void {
    if (!this.active) return;
    if (this.deps.hidden()) this.cancel();
    else {
      this.deps.onTick(); // back from the background: hour-old counts go before the next poll comes
      this.schedule(this.deps.now() - this.lastPoll >= POLL_MS ? 0 : POLL_MS - (this.deps.now() - this.lastPoll));
    }
  }

  /** The rider wants a fresh count now (a tap on a station whose count is old): the proxy, else the feed itself whatever its interval. */
  force(): void {
    if (!this.deps.proxyUrl || this.deps.now() - this.lastPoll < FORCE_GAP_MS) return;
    void this.poll(true);
  }

  private schedule(ms: number) {
    this.cancel();
    if (!this.deps.proxyUrl || this.deps.hidden()) return;
    this.timer = this.deps.setTimer(
      () => {
        this.timer = null;
        void this.poll(false).finally(() => {
          this.deps.onTick();
          if (this.active) this.schedule(POLL_MS);
        });
      },
      Math.max(0, ms),
    );
  }

  private cancel() {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private async poll(forced: boolean): Promise<void> {
    if (this.inFlight || !this.deps.proxyUrl) return;
    this.inFlight = true;
    this.lastPoll = this.deps.now();
    try {
      const viaProxy = await this.deps.fetchJson(this.deps.proxyUrl, TIMEOUT_MS).then(readProxyCounts, () => null);
      if (viaProxy) return this.deps.onData(viaProxy);
      if (!forced && this.deps.now() - this.lastDirect < FALLBACK_MS) return;
      this.lastDirect = this.deps.now();
      const direct = await this.deps.fetchJson(this.deps.directUrl, TIMEOUT_MS).then(readTaipeiFeed, () => null);
      if (direct) this.deps.onData(direct);
    } finally {
      this.inFlight = false;
    }
  }
}

/**
 * `fetch` with a timeout, as JSON (any failure rejects). A timer rather than platform/timeout-signal, and the origin written out rather
 * than config's: importing either here would split those modules out of the launch bundle into files of their own.
 */
export async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const c = new AbortController(),
    t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}
