// Nightly flake count (.github/workflows/nightly.yml): the browser flows run several times over, with no retries, and this reads every
// run's e2e/out/summary.json. A flow that failed in some runs and passed in others is FLAKY (listed, a warning); one that failed in
// every run it ran in is BROKEN (fails the night). The markdown goes to the job summary and the nightly issue.
//   node e2e/flake-report.mjs --markdown <summary.json>...
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Per flow over all runs: { name, runs, failed, reasons } for each flow that failed at least once, worst first. */
export function flakeCounts(summaries) {
  const byFlow = new Map();
  for (const s of summaries)
    for (const f of s.flows ?? []) {
      if (f.status === 'skipped' || f.status === 'interrupted') continue;
      const e = byFlow.get(f.name) ?? { name: f.name, runs: 0, failed: 0, reasons: [] };
      e.runs++;
      // with retries off a run has one attempt; with retries, a flaky status still counts as a failed run here
      if (f.status === 'fail' || f.status === 'flaky') {
        e.failed++;
        const why = f.attempts?.find(a => !a.ok)?.why;
        if (why && !e.reasons.includes(why)) e.reasons.push(why);
      }
      byFlow.set(f.name, e);
    }
  return [...byFlow.values()].filter(e => e.failed).sort((a, b) => b.failed / b.runs - a.failed / a.runs || a.name.localeCompare(b.name));
}

export function flakeMarkdown(counts, runs) {
  if (!counts.length) return `Browser flows: every flow passed in all ${runs} run(s).`;
  const rows = counts.map(
    e =>
      `| ${e.name} | ${e.failed === e.runs ? 'BROKEN' : 'flaky'} | ${e.failed} of ${e.runs} | ${(e.reasons[0] ?? '').replace(/\|/g, '\\|')} |`,
  );
  return [`Browser flows over ${runs} run(s), no retries:`, '', '| flow | | failed | first reason |', '|---|---|---|---|', ...rows].join(
    '\n',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const summaries = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  const counts = flakeCounts(summaries);
  // The shards split the flows and the repeats run each shard again: the most runs any flow had is the number of repeats.
  const perFlow = new Map();
  for (const s of summaries) for (const f of s.flows ?? []) if (f.status !== 'skipped') perFlow.set(f.name, (perFlow.get(f.name) ?? 0) + 1);
  console.log(flakeMarkdown(counts, Math.max(0, ...perFlow.values())));
  if (counts.some(e => e.failed === e.runs)) process.exitCode = 1;
}
