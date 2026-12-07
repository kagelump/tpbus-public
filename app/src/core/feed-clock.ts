// Device clocks are wrong in the field (the rest of the app already distrusts them). Everything inside the predictor runs on the
// SOURCE clock; this estimates how far the device is from it.

/**
 * offset = device - source. Each snapshot gives d = receivedAt - publishedAt = offset + latency, latency >= 0 (blob write + network, 0-6 s
 * measured). The minimum d over a window is therefore offset + (minimum latency), a bias well under a second, and it is right for any skew.
 */
export class ClockSync {
  private obs: { at: number; d: number }[] = [];
  private off: number | null = null;
  private lastAt = 0;
  private n = 0;
  private firstAt = 0;
  constructor(
    private windowMs = 600_000,
    private slewMsPerS = 50,
  ) {}
  observe(publishedAt: number, receivedAt: number): void {
    if (!Number.isFinite(publishedAt) || !Number.isFinite(receivedAt)) return;
    const d = receivedAt - publishedAt;
    this.obs.push({ at: receivedAt, d });
    while (this.obs.length && receivedAt - this.obs[0]!.at > this.windowMs) this.obs.shift();
    const target = Math.min(...this.obs.map(o => o.d));
    if (this.off === null) {
      this.off = target;
      this.firstAt = receivedAt;
    } else {
      const step = (Math.max(0, receivedAt - this.lastAt) / 1000) * this.slewMsPerS;
      this.off = target < this.off ? Math.max(target, this.off - step) : Math.min(target, this.off + step); // never jump: ease toward the envelope
    }
    this.lastAt = receivedAt;
    this.n++;
  }
  /** device - source in ms, or null before the first observation. */
  offsetMs(): number | null {
    return this.off;
  }
  toSource(deviceMs: number): number {
    return deviceMs - (this.off ?? 0);
  }
  get confidence(): 'none' | 'rough' | 'good' {
    return this.n === 0 ? 'none' : this.n >= 3 && this.lastAt - this.firstAt <= this.windowMs ? 'good' : 'rough';
  }
  /** Median extra delay beyond the best case, ms: how late snapshots typically are. */
  latencyP50(): number {
    if (!this.obs.length || this.off === null) return 0;
    const l = this.obs.map(o => o.d - this.off!).sort((a, b) => a - b);
    return Math.max(0, l[l.length >> 1]!);
  }
}
