// Nightly flake count (.github/workflows/nightly.yml): the browser flows run several times over, with no retries, and this reads every
// run's e2e/out/summary.json. A flow that failed in some runs and passed in others is FLAKY (listed, a warning); one that failed in
// every run it ran in is BROKEN (fails the night). A night where runs are missing (a job that never wrote its summary), a run ended
// early (its summary's `error`) or flows were cut off (`interrupted`) also fails: flows that did not run are not a pass.
// The markdown goes to the job summary and the nightly issue.
//   node e2e/flake-report.mjs --expect=18 <summary.json>...   # 18: 6 shards x 3 runs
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

/** What kept flows from running: summaries missing against those expected, runs that ended early, interrupted flows. */
export function incomplete(summaries, expected) {
  const out = [];
  if (summaries.length < expected)
    out.push(`${expected - summaries.length} of ${expected} flow runs left no summary (the job failed before or during the run)`);
  for (const s of summaries) {
    if (s.error) out.push(`shard ${s.shard ?? '?'}: ended early: ${s.error}`);
    const cut = (s.flows ?? []).filter(f => f.status === 'interrupted').map(f => f.name);
    if (cut.length) out.push(`shard ${s.shard ?? '?'}: interrupted: ${cut.join(', ')}`);
  }
  if (!summaries.some(s => (s.flows ?? []).some(f => f.status !== 'skipped' && f.status !== 'interrupted'))) out.push('no flow ran');
  return out;
}

export function flakeMarkdown(counts, runs, problems = []) {
  const notRun = problems.length ? `\n\n**Not every flow ran:**\n${problems.map(p => `- ${p}`).join('\n')}` : '';
  if (!counts.length) return `Browser flows: every flow that ran passed in all ${runs} run(s).${notRun}`;
  const rows = counts.map(
    e =>
      `| ${e.name} | ${e.failed === e.runs ? 'BROKEN' : 'flaky'} | ${e.failed} of ${e.runs} | ${(e.reasons[0] ?? '').replace(/\|/g, '\\|')} |`,
  );
  return (
    [`Browser flows over ${runs} run(s), no retries:`, '', '| flow | | failed | first reason |', '|---|---|---|---|', ...rows].join('\n') +
    notRun
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const expected = Number(process.argv.find(a => a.startsWith('--expect='))?.slice('--expect='.length) ?? files.length);
  const summaries = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  const counts = flakeCounts(summaries);
  // The shards split the flows and the repeats run each shard again: the most runs any flow had is the number of repeats.
  const perFlow = new Map();
  for (const s of summaries) for (const f of s.flows ?? []) if (f.status !== 'skipped') perFlow.set(f.name, (perFlow.get(f.name) ?? 0) + 1);
  const problems = incomplete(summaries, expected);
  console.log(flakeMarkdown(counts, Math.max(0, ...perFlow.values()), problems));
  if (problems.length || counts.some(e => e.failed === e.runs)) process.exitCode = 1;
}
