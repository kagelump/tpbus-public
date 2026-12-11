// Pure parts of scripts/perf-launch.mjs: one launch's numbers from its timing lines and long tasks, the medians over runs, the budget check.

/** The page time of the first timing line whose label matches, or null. Lines are [performance.now(), '[tpbus:t] … label …']. */
function at(lines, match) {
  const hit = lines.find(([, line]) => match.test(line.replace(/^\[tpbus:t\] \S+ \S+ /, '')));
  return hit ? Math.round(hit[0]) : null;
}

/** How long from navigation the launch window runs (the search pre-warm starts 1.5 s after the stop data). */
export const WINDOW_MS = 4000;

/** One launch: when each step landed (ms since navigation) and how much the main thread was blocked before the stop data was applied. */
export function launchMetrics({ lines, tasks, firstTileAsked }) {
  const applied = at(lines, /^setIndex\b/);
  const until = applied ?? Infinity;
  const before = tasks.filter(([start]) => start < until);
  const blocked = before.reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
  return {
    bootStart: at(lines, /^boot start\b/),
    mapShown: at(lines, /^map shown\b/),
    dataReady: at(lines, /^boot: data\.init returned\b/),
    dataApplied: applied,
    firstTileAsked: firstTileAsked === null ? null : Math.round(firstTileAsked),
    baseSettled: at(lines, /^map: base source settled\b/),
    longTasks: before.length,
    longestTaskMs: Math.round(before.reduce((m, [, d]) => Math.max(m, d), 0)),
    blockedMs: Math.round(blocked),
    /** The first WINDOW_MS of the launch, the stop data's later work and the pre-warms included: what a tap in that time can wait behind. */
    blockedFirst4sMs: Math.round(tasks.filter(([start]) => start < WINDOW_MS).reduce((n, [, d]) => n + Math.max(0, d - 50), 0)),
    longestFirst4sMs: Math.round(tasks.filter(([start]) => start < WINDOW_MS).reduce((m, [, d]) => Math.max(m, d), 0)),
    /** Of the stretch after the map showed: what an early tap there would wait behind (#84). */
    blockedAfterShownMs: Math.round(
      tasks
        .filter(([start]) => start >= (at(lines, /^map shown\b/) ?? 0) && start < until)
        .reduce((n, [, d]) => n + Math.max(0, d - 50), 0),
    ),
  };
}

const median = xs => {
  const v = xs.filter(x => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
};

/** Medians of each metric over runs. */
export function summarizeLaunches(samples) {
  const out = {};
  for (const key of Object.keys(samples[0] ?? {})) out[key] = median(samples.map(s => s[key]));
  return out;
}

/** The metrics over their limits: [{ metric, value, limit }]. A metric the summary lacks (null) is over: it did not happen. */
export function checkBudget(summary, limits) {
  return Object.entries(limits)
    .filter(([metric, limit]) => !(summary[metric] !== null && summary[metric] !== undefined && summary[metric] <= limit))
    .map(([metric, limit]) => ({ metric, value: summary[metric] ?? null, limit }));
}
