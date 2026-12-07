// MemoryLog: the Log port, recorded. `mark()` reads the given clock (a VirtualClock in tests).
import type { Clock, Log } from '../ports';

export interface LogLine {
  label: string;
  ms?: number;
  extra?: Record<string, unknown>;
}

export class MemoryLog implements Log {
  readonly lines: LogLine[] = [];
  constructor(private clock: Clock = { now: () => 0 }) {}
  mark() {
    return this.clock.now();
  }
  line(label: string, since?: number, extra?: Record<string, unknown>) {
    this.lines.push({ label, ...(since !== undefined ? { ms: this.clock.now() - since } : {}), ...(extra ? { extra } : {}) });
  }
}
