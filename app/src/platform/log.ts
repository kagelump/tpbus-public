// Live Log: perf.ts's timing log (silent unless perf is on).
import type { Log } from '../ports';
import { nowMs, tlog } from '../perf';

export const liveLog: Log = { mark: () => nowMs(), line: (label, since, extra) => tlog(label, since, extra) };
