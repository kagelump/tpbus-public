// Nightly timing verdicts (.github/workflows/nightly.yml): tonight's medians against their budgets and against the last week's nights.
// Timing on a shared runner is noisy, so one bad night is a warning and only a second bad night in a row fails:
// - over budget: a metric over its limit in scripts/perf/launch-budget.json (or another budget file) tonight and on the night before;
// - drift: a metric more than DRIFT (20 %) and more than DRIFT_MIN_MS over the median of the last WEEK nights, tonight and the night before.
// History is a JSON-lines file, one night per line ({ date, sha, metrics: { name: ms } }); the workflow keeps it in the Actions cache.
//   node scripts/perf/nightly-trend.mjs --history H.jsonl --tonight launch.json --budget launch-budget.json --sha <sha> --out report.md

import { pathToFileURL } from 'node:url';

export const DRIFT = 0.2;
export const DRIFT_MIN_MS = 50;
/** The drift floor for a count (longTasks), not a time. */
export const DRIFT_MIN_COUNT = 2;
export const WEEK = 7;

const median = xs => {
  const v = xs.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** The metrics a night tracks, flat: `warm.longestFirst4sMs`, `cold.dataApplied`, … from perf-launch's launch.json summary. */
export function launchNight(summary) {
  const metrics = {};
  for (const kind of ['warm', 'cold'])
    for (const [k, v] of Object.entries(summary[kind] ?? {})) if (Number.isFinite(v)) metrics[`${kind}.${k}`] = v;
  return metrics;
}

/** One night's problems: [{ metric, value, kind: 'budget' | 'drift', limit }], `limit` being the budget or the drift threshold. */
function problems(metrics, budgets, earlier) {
  const out = [];
  for (const [metric, value] of Object.entries(metrics)) {
    const limit = budgets[metric];
    if (limit !== undefined && value > limit) out.push({ metric, value, kind: 'budget', limit });
    const base = median(earlier.slice(-WEEK).map(n => n.metrics[metric]));
    if (base !== null) {
      const floor = metric.endsWith('longTasks') ? DRIFT_MIN_COUNT : DRIFT_MIN_MS;
      const threshold = Math.max(base * (1 + DRIFT), base + floor);
      if (value > threshold) out.push({ metric, value, kind: 'drift', limit: Math.round(threshold), base: Math.round(base) });
    }
  }
  // A budgeted metric missing tonight did not happen (perf-launch's checkBudget reads it the same way); so did one the last week had.
  for (const [metric, limit] of Object.entries(budgets)) if (!(metric in metrics)) out.push({ metric, value: null, kind: 'budget', limit });
  const recent = new Set(earlier.slice(-WEEK).flatMap(n => Object.keys(n.metrics)));
  for (const metric of recent) if (!(metric in metrics) && !(metric in budgets)) out.push({ metric, value: null, kind: 'missing' });
  return out;
}

/**
 * Tonight's verdict. `history` holds the earlier nights, oldest first. `budgets` maps a metric to its limit.
 * failures: problems tonight that the night before also had (same metric, same kind); warnings: the rest of tonight's.
 */
export function verdict(history, tonight, budgets) {
  const now = problems(tonight.metrics, budgets, history);
  const last = history.at(-1);
  const before = last ? problems(last.metrics, budgets, history.slice(0, -1)) : [];
  const repeated = p => before.some(b => b.metric === p.metric && b.kind === p.kind);
  return { failures: now.filter(repeated), warnings: now.filter(p => !repeated(p)) };
}

/** Budgets for launch metrics from launch-budget.json's `warm` limits, named as launchNight names them. */
export function launchBudgets(budgetFile) {
  return Object.fromEntries(Object.entries(budgetFile.warm ?? {}).map(([k, v]) => [`warm.${k}`, v]));
}

/** The markdown report: tonight's numbers beside the week's medians and budgets, then the verdict. */
export function report(history, tonight, budgets, { failures, warnings }) {
  const fmt = v => (v === null || v === undefined ? '—' : String(Math.round(v)));
  const rows = Object.keys({ ...tonight.metrics, ...budgets })
    .sort()
    .map(m => {
      const base = median(history.slice(-WEEK).map(n => n.metrics[m]));
      const flag = failures.some(p => p.metric === m) ? '❌' : warnings.some(p => p.metric === m) ? '⚠️' : '';
      return `| ${m} | ${fmt(tonight.metrics[m])} | ${fmt(base)} | ${fmt(budgets[m])} | ${flag} |`;
    });
  const say = p =>
    p.kind === 'missing'
      ? `${p.metric}: missing tonight (the launch never got there, or the run failed), present in the last ${WEEK} nights`
      : p.kind === 'budget'
        ? `${p.metric}: ${fmt(p.value)} ms, over its budget of ${p.limit} ms`
        : `${p.metric}: ${fmt(p.value)} ms, over ${p.limit} ms (the last ${WEEK} nights' median ${p.base} ms, +${DRIFT * 100} %)`;
  return [
    `Launch timing at ${tonight.cpu ?? '?'}x CPU slowdown, medians of ${tonight.runs ?? '?'} runs, ${tonight.sha ?? ''} (${history.length} earlier night(s) on record).`,
    '',
    `| metric (ms; longTasks is a count) | tonight | ${WEEK}-night median | budget | |`,
    '|---|---|---|---|---|',
    ...rows,
    '',
    failures.length
      ? `**Failing (second night in a row):**\n${failures.map(p => `- ${say(p)}`).join('\n')}`
      : 'No metric failed two nights in a row.',
    warnings.length ? `\n**Warnings (tonight only; fail if they repeat tomorrow):**\n${warnings.map(p => `- ${say(p)}`).join('\n')}` : '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { parseArgs } = await import('node:util');
  const fs = await import('node:fs');
  const { values: o } = parseArgs({
    options: {
      history: { type: 'string' },
      tonight: { type: 'string' },
      budget: { type: 'string' },
      sha: { type: 'string', default: '' },
      out: { type: 'string' },
    },
  });
  const history = fs.existsSync(o.history)
    ? fs
        .readFileSync(o.history, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : [];
  // A run that crashed leaves no file: a night with no metrics, which every budget and recent metric reads as missing.
  const launch = fs.existsSync(o.tonight) ? JSON.parse(fs.readFileSync(o.tonight, 'utf8')) : {};
  // A re-run, or a run by hand, on a night already on record replaces that night instead of counting as the night before.
  const today = new Date().toISOString().slice(0, 10);
  while (history.at(-1)?.date === today) history.pop();
  const tonight = {
    date: new Date().toISOString().slice(0, 10),
    sha: o.sha,
    cpu: launch.cpu,
    runs: launch.runs,
    metrics: launchNight(launch),
  };
  const budgets = launchBudgets(JSON.parse(fs.readFileSync(o.budget, 'utf8')));
  const v = verdict(history, tonight, budgets);
  const text = report(history, tonight, budgets, v);
  console.log(text);
  if (o.out) fs.writeFileSync(o.out, text + '\n');
  // Keep at most 60 nights.
  fs.writeFileSync(
    o.history,
    [...history, tonight]
      .slice(-60)
      .map(n => JSON.stringify(n))
      .join('\n') + '\n',
  );
  if (v.failures.length) process.exitCode = 1;
}
