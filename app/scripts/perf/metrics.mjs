// Callback intervals measure scheduling, not display presentation. Phases are
// assigned by interval end time, so a deferred update's next gap stays visible.
export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (q === 0.5 && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

function frameMetrics(frames, budget) {
  return {
    frameCount: frames.length,
    frameP95Ms: quantile(frames, 0.95),
    frameMaxMs: frames.length ? Math.max(...frames) : null,
    overBudgetPercent: frames.length ? (100 * frames.filter(value => value > budget).length) / frames.length : null,
  };
}

function diagnostics(events) {
  const groups = {};
  for (const event of events) {
    const group = (groups[event.kind] ??= { count: 0, totalMs: 0, maxMs: 0 });
    group.count++;
    group.totalMs += event.ms;
    group.maxMs = Math.max(group.maxMs, event.ms);
    if (event.kind === 'reloadSource') {
      group.sources ??= {};
      group.sources[event.detail] = (group.sources[event.detail] ?? 0) + 1;
    }
  }
  return groups;
}

export function summarizeSample(sample, budget) {
  const motion = [],
    post = [];
  sample.frames.forEach((gap, i) => (sample.frameTimes[i + 1] <= sample.settledMs ? motion : post).push(gap));
  const events = sample.instrumentation?.diagnostics ?? [];
  const phase = (frames, predicate) => ({
    ...frameMetrics(frames, budget),
    longTaskCount: sample.longTasks.filter(task => predicate(task.start)).length,
    rendering: diagnostics(events.filter(event => predicate(event.startMs))),
  });
  return {
    ...sample,
    ...frameMetrics(sample.frames, budget),
    phases: {
      motion: phase(motion, time => time < sample.settledMs),
      post: phase(post, time => time >= sample.settledMs),
    },
  };
}

const SUMMARY_METRICS = ['firstFrameMs', 'settledMs', 'cardsReadyMs', 'frameP95Ms', 'frameMaxMs', 'overBudgetPercent'];
const PHASE_METRICS = ['frameCount', 'frameP95Ms', 'frameMaxMs', 'overBudgetPercent', 'longTaskCount'];
function aggregate(rows, keys) {
  return Object.fromEntries(
    keys.map(key => {
      const values = rows.map(row => row[key]).filter(value => Number.isFinite(value));
      return [key, { median: quantile(values, 0.5), p95: quantile(values, 0.95) }];
    }),
  );
}

export function summarizeRuns(samples) {
  return Object.fromEntries(
    [...new Set(samples.map(sample => sample.scenario))].map(scenario => {
      const rows = samples.filter(sample => sample.scenario === scenario);
      return [
        scenario,
        {
          ...aggregate(rows, SUMMARY_METRICS),
          phases: Object.fromEntries(
            ['motion', 'post'].map(phase => [
              phase,
              aggregate(
                rows.map(row => row.phases[phase]),
                PHASE_METRICS,
              ),
            ]),
          ),
        },
      ];
    }),
  );
}
