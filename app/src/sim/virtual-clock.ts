// VirtualClock: one virtual timeline for the Clock, timers and frames (docs/architecture/testing-and-simulation.md). Tests step it by
// hand; a dev build can run it at ×N with `run(speed)`. It replaces `vi.useFakeTimers` in data tests.
import type { Cancel, Clock, Scheduler } from '../ports';
import { clampTimerMs } from '../core/transport';

/** A frame every 1000/60 ms of virtual time. */
export const FRAME_MS = 1000 / 60;

interface Timer {
  at: number;
  seq: number;
  fn: () => void;
}

/** Let pending promise callbacks run (an awaited fetch, the code after it). Enough rounds for a few chained awaits. */
export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

export class VirtualClock implements Clock, Scheduler {
  private t: number;
  private seq = 0;
  private timers: Timer[] = [];
  private running = false;

  /** Starts at `start` (device epoch ms). */
  constructor(start = Date.UTC(2026, 0, 5, 1, 0, 0)) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  after(ms: number, fn: () => void): Cancel {
    const timer: Timer = { at: this.t + clampTimerMs(ms), seq: this.seq++, fn }; // clamped as the live scheduler is
    this.timers.push(timer);
    return () => {
      const i = this.timers.indexOf(timer);
      if (i >= 0) this.timers.splice(i, 1);
    };
  }

  /** Frame times here are Clock times (epoch ms); live ones are performance.now(). Compare a frame time only with other frame times. */
  frame(fn: (t: number) => void): Cancel {
    const at = (Math.floor(this.t / FRAME_MS) + 1) * FRAME_MS;
    return this.after(at - this.t, () => fn(this.t));
  }

  /**
   * Set `now()` to `t` without firing anything: the device clock jumping (a manual change, an NTP step), or a deadline reached before
   * its timer runs. Timers keep their due times.
   */
  setTime(t: number): void {
    this.t = t;
  }

  /** Timers and frames still waiting. */
  pending(): number {
    return this.timers.length;
  }

  /** When the next timer is due, or null. */
  nextAt(): number | null {
    return this.timers.length ? Math.min(...this.timers.map(t => t.at)) : null;
  }

  private takeDue(until: number): Timer | null {
    let best: Timer | null = null;
    for (const t of this.timers) if (t.at <= until && (!best || t.at < best.at || (t.at === best.at && t.seq < best.seq))) best = t;
    if (best) this.timers.splice(this.timers.indexOf(best), 1);
    return best;
  }

  /**
   * Move time to `target`, firing every timer due by then in order, each with `now()` at its due time; timers set while advancing
   * fire too if they fall due. Synchronous: promise callbacks wait until the caller awaits (see `runUntilAsync`).
   */
  runUntil(target: number): void {
    this.enter(target);
    try {
      for (let timer = this.takeDue(target); timer; timer = this.takeDue(target)) {
        this.t = Math.max(this.t, timer.at);
        timer.fn();
      }
      this.t = target;
    } finally {
      this.running = false;
    }
  }
  /** One run at a time: a timer that advances the clock itself would move time backwards when the outer run resumes. */
  private enter(target: number) {
    if (this.running) throw new Error('VirtualClock: advance/runUntil called from inside a timer; schedule a timer instead');
    if (target < this.t) throw new Error(`VirtualClock: cannot go back from ${this.t} to ${target}`);
    this.running = true;
  }
  advance(ms: number): void {
    this.runUntil(this.t + ms);
  }

  /** As `runUntil`, letting promise callbacks settle before the first timer and after each one: for code that awaits between timers. */
  async runUntilAsync(target: number): Promise<void> {
    this.enter(target);
    try {
      await flushMicrotasks();
      for (let timer = this.takeDue(target); timer; timer = this.takeDue(target)) {
        this.t = Math.max(this.t, timer.at);
        timer.fn();
        await flushMicrotasks();
      }
      this.t = target;
    } finally {
      this.running = false;
    }
  }
  advanceAsync(ms: number): Promise<void> {
    return this.runUntilAsync(this.t + ms);
  }

  /**
   * Drive the timeline from real time at `speed`× (a dev build replaying a session). Returns a stop function. Uses the real
   * `setInterval`, so never call it from a test with fake timers. A tick that comes while another run is in progress (an awaited
   * `runUntilAsync`) is skipped, and its time is taken by the next tick.
   */
  run(speed: number, tickMs = 16): Cancel {
    let last = Date.now();
    const id = setInterval(() => {
      if (this.running) return;
      const nowReal = Date.now();
      this.advance(Math.max(0, (nowReal - last) * speed));
      last = nowReal;
    }, tickMs);
    return () => clearInterval(id);
  }
}
