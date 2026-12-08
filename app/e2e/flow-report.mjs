// What a browser-flow run reports (#543): each flow's status, honestly. A flow that failed and then passed on a retry (`run.mjs
// --retries=N`) is FLAKY, never a plain pass: it is listed apart, and it does not fail the run. One that failed every attempt fails it.
// A check that cannot run where the flow runs (no network for live tiles, data this checkout lacks) is never a silent pass either: the
// flow prints `not-run: <reason>` for it and goes on, and is PARTIAL; a flow none of whose checks can run prints the line and exits
// NOT_RUN_EXIT, and is SKIPPED. Neither fails the run; both are listed with their reasons.
// run.mjs writes the summary to e2e/out/summary.json; CI turns it into a table for the job page:
//   node e2e/flow-report.mjs --markdown e2e/out/summary.json "shard 2/6" >> "$GITHUB_STEP_SUMMARY"
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A flow's exit code for "none of my checks could run here" (the shell's convention for a skipped test). */
export const NOT_RUN_EXIT = 77;

/** The reasons a flow's output gives for checks it did not run: its `not-run: <reason>` lines, in order. */
export function notRunReasons(out) {
  return out
    .split('\n')
    .map(l => /^not-run: (.+)$/.exec(l.trim())?.[1].trim())
    .filter(Boolean);
}

/** `--retries=N` from the arguments: further attempts a failing flow gets (0, the default, retries nothing). Throws on a bad value. */
export function parseRetries(args) {
  const arg = args.find(a => a.startsWith('--retries'));
  if (arg === undefined) return 0;
  const m = /^--retries=(\d+)$/.exec(arg);
  if (!m) throw new Error(`--retries wants a whole number of further attempts, as --retries=1, not "${arg}"`);
  return Number(m[1]);
}

/** The line of a failed flow's output that says what went wrong (an assertion, a Playwright timeout, an uncaught error), shortened: the
 *  last such line, since the error that ended the flow is printed last. */
export function failureLine(out) {
  const line = out
    .split('\n')
    .map(l => l.trim())
    .findLast(l => /^(\w*Error\b|page\.\w+: |locator\.\w+: |Error: )/.test(l));
  return line && (line.length > 160 ? `${line.slice(0, 159)}…` : line);
}

/**
 * A flow's status from its attempts, in order (`ok` per attempt): `pass` on the first attempt, `flaky` when a later attempt passed
 * after a failure, `fail` when none passed.
 * @param {{ ok: boolean }[]} attempts
 * @returns {'pass' | 'flaky' | 'fail'}
 */
export function flowStatus(attempts) {
  if (!attempts.length) throw new Error('a flow with no attempts has no status');
  if (attempts[0].ok) return 'pass';
  return attempts.some(a => a.ok) ? 'flaky' : 'fail';
}

/**
 * The run's summary (what summary.json holds).
 * @param {{ name: string, attempts: { ok: boolean, seconds: number, why?: string }[], notRun?: string[] }[]} ran the flows run, in order;
 *   `notRun`: the checks a flow that passed did not run, and why (its `not-run:` lines), which make a first-attempt pass PARTIAL
 * @param {{ name: string, reason: string }[]} skipped flows not run, and why
 * @param {{ shard?: string, retries?: number, error?: string }} [extra] `error`: why the run ended before running its flows
 */
export function summarize(ran, skipped, extra = {}) {
  const flows = [
    ...ran.map(({ name, attempts, interrupted, notRun = [] }) => {
      // stopped part way (a cancelled run): neither a pass nor a final failure, whatever its attempts so far did
      const status = interrupted ? 'interrupted' : flowStatus(attempts);
      return {
        name,
        status: status === 'pass' && notRun.length ? 'partial' : status,
        seconds: round(attempts.reduce((s, a) => s + a.seconds, 0)),
        attempts: attempts.map(a => ({ ok: a.ok, seconds: round(a.seconds), ...(a.why ? { why: a.why } : {}) })),
        ...(notRun.length && status !== 'fail' ? { notRun } : {}),
      };
    }),
    ...skipped.map(({ name, reason }) => ({ name, status: 'skipped', reason })),
  ];
  const counts = { pass: 0, partial: 0, flaky: 0, fail: 0, interrupted: 0, skipped: 0 };
  for (const f of flows) counts[f.status]++;
  return { ...extra, counts, flows };
}
const round = s => Math.round(s * 10) / 10;

/** The run's last lines: failed, flaky and partial flows on lines of their own, so none of them ever reads as "all passed". */
export function summaryText(summary) {
  const { counts, flows } = summary;
  const partial = counts.partial ?? 0;
  const names = status =>
    flows
      .filter(f => f.status === status)
      .map(f => f.name)
      .join(', ');
  const ran = counts.pass + partial + counts.flaky + counts.fail + counts.interrupted;
  const lines = [];
  if (counts.fail) lines.push(`${counts.fail}/${ran} flows failed: ${names('fail')}`);
  if (counts.flaky) {
    const why = flows
      .filter(f => f.status === 'flaky')
      .map(f => (f.notRun ? `${f.name} (not run: ${f.notRun.join('; ')})` : f.name))
      .join(', ');
    lines.push(`${counts.flaky}/${ran} flows FLAKY (failed, then passed on a retry): ${why}`);
  }
  if (counts.interrupted) lines.push(`${counts.interrupted} interrupted: ${names('interrupted')}`);
  if (partial) {
    const why = flows
      .filter(f => f.status === 'partial')
      .map(f => `${f.name} (${f.notRun.join('; ')})`)
      .join(', ');
    lines.push(`${partial}/${ran} flows PARTIAL (passed, with checks not run): ${why}`);
  }
  if (!counts.fail && !counts.flaky && !counts.interrupted && !partial) lines.push(`all ${ran} flows passed`);
  else if (counts.pass) lines.push(`${counts.pass}/${ran} flows passed on the first attempt`);
  if (counts.skipped) {
    const why = flows
      .filter(f => f.status === 'skipped')
      .map(f => `${f.name} (${f.reason})`)
      .join(', ');
    lines.push(`${counts.skipped} skipped: ${why}`);
  }
  return lines.join('\n');
}

/** A short Markdown section for $GITHUB_STEP_SUMMARY: the flows that failed, were flaky or were skipped. */
export function markdown(summary, title = 'browser flows') {
  if (!summary) return `### ${title}\n\nNo summary: the run ended before writing one (see the step's log).\n`;
  const { counts, flows } = summary;
  const head = [`### ${title}`, ''];
  if (summary.error) head.push(`**The run ended early:** ${cell(summary.error)}`, '');
  const partial = counts.partial ?? 0;
  const ran = counts.pass + partial + counts.flaky + counts.fail + (counts.interrupted ?? 0);
  const cut = counts.interrupted ? `, ${counts.interrupted} interrupted` : '';
  head.push(
    `${counts.pass} passed on the first attempt, ${partial} partial, ${counts.flaky} flaky, ${counts.fail} failed${cut}, ${counts.skipped} skipped (of ${ran + counts.skipped}).`,
  );
  const notable = flows.filter(f => f.status !== 'pass');
  if (!notable.length) return `${head.join('\n')}\n`;
  const order = { fail: 0, interrupted: 1, flaky: 2, partial: 3, skipped: 4 };
  const rows = notable
    .sort((a, b) => order[a.status] - order[b.status])
    .map(f => {
      const detail =
        f.status === 'skipped'
          ? f.reason
          : f.status === 'partial'
            ? `not run: ${f.notRun.join('; ')}`
            : [
                ...f.attempts.map((a, i) => `attempt ${i + 1}: ${a.ok ? 'passed' : 'failed'}${a.why ? ` (${a.why})` : ''}`),
                ...(f.notRun ? [`not run: ${f.notRun.join('; ')}`] : []),
              ].join('; ');
      const status = {
        fail: '❌ fail',
        flaky: '⚠️ flaky',
        interrupted: '⏹️ interrupted',
        partial: '◐ partial',
        skipped: '⏭️ skipped',
      }[f.status];
      return `| ${cell(f.name)} | ${status} | ${f.seconds === undefined ? '' : `${f.seconds}s`} | ${cell(detail)} |`;
    });
  return [...head, '', '| flow | status | time | detail |', '| --- | --- | --- | --- |', ...rows, ''].join('\n');
}
const cell = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Reads a summary.json, or null when there is none (the run did not get that far). */
export function readSummary(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/** The Markdown for a summary file: says so when there is none, or when it cannot be read (a run killed while writing it). */
export function markdownFile(file, title) {
  let summary;
  try {
    summary = readSummary(file);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return `### ${title ?? 'browser flows'}\n\nThe summary is unreadable (${cell(err.message)}); see the step's log.\n`;
  }
  return markdown(summary, title);
}

// Compared through realpath: run by a symlinked path, argv[1] is the link and import.meta.url the file it points to.
const main = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (main) {
  const [mode, file, title] = process.argv.slice(2);
  if (mode !== '--markdown' || !file) {
    console.error('usage: node e2e/flow-report.mjs --markdown <summary.json> [title]');
    process.exit(2);
  }
  process.stdout.write(markdownFile(file, title));
}
