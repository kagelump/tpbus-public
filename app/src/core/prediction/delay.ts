// How far behind the source clock the picture should run. The map interpolates between reports, so it needs to play far enough in the
// past that the next report has usually already arrived. Measured: per-bus reports every ~20 s, snapshots every 5 s, polls every 15 s.

/** Tracks a high quantile of "how old was the newest report when it was replaced" and turns it into a slowly moving delay. */
export class AdaptiveDelay {
  private ages: number[] = [];
  private cur: number;
  private lastAt: number | null = null;
  constructor(
    private o: {
      quantile?: number;
      minMs?: number;
      maxMs?: number;
      slewMsPerS?: number;
      allowExtrapMs?: number;
      initialMs?: number;
      cap?: number;
    } = {},
  ) {
    this.cur = o.initialMs ?? 25_000;
  }
  /** Ages (ms) of the reports that were just superseded. */
  observe(agesMs: number[]) {
    for (const a of agesMs) if (Number.isFinite(a) && a >= 0) this.ages.push(a);
    const cap = this.o.cap ?? 128;
    if (this.ages.length > cap) this.ages.splice(0, this.ages.length - cap);
  }
  target(): number {
    const q = this.o.quantile ?? 0.9,
      lo = this.o.minMs ?? 8000,
      hi = this.o.maxMs ?? 60_000;
    if (this.ages.length < 8) return this.cur; // not enough evidence yet: stay put
    const sorted = [...this.ages].sort((a, b) => a - b),
      age = sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
    return Math.min(hi, Math.max(lo, age - (this.o.allowExtrapMs ?? 5000)));
  }
  /** Current delay at device time `deviceNow`, moved toward the target at a bounded rate (so the picture never visibly jumps). */
  delayMs(deviceNow: number): number {
    const dt = this.lastAt === null ? 0 : Math.max(0, Math.min(deviceNow - this.lastAt, 5000)),
      step = (dt / 1000) * (this.o.slewMsPerS ?? 300),
      t = this.target();
    this.cur = t > this.cur ? Math.min(t, this.cur + step) : Math.max(t, this.cur - step);
    this.lastAt = deviceNow;
    return this.cur;
  }
  get sampleCount() {
    return this.ages.length;
  }
}
