import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { quantile } from './perf/metrics.mjs';

const paths = process.argv.slice(2);
if (!paths.length || paths.includes('--help')) {
  console.log('Usage: npm run perf:report -- perf-results/baseline/results.json perf-results/deferred/results.json');
  process.exit(paths.length ? 0 : 1);
}
const rows = [],
  conditions = [];
for (const path of paths) {
  const report = JSON.parse(await readFile(path, 'utf8'));
  if (report.schemaVersion !== 1) throw Error('Unsupported report schema: ' + path);
  conditions.push({
    browser: report.browserVersion,
    renderer: report.environment.renderer,
    ...Object.fromEntries(
      ['cpu', 'gpu', 'width', 'height', 'dpr', 'stop', 'localStyle', 'instrument', 'observeMs', 'warmup', 'profile'].map(key => [
        key,
        report.options[key],
      ]),
    ),
  });
  for (const [scenario, summary] of Object.entries(report.summary)) {
    const reloads = phase =>
      report.instrumentationCapabilities.includes('reloadSource')
        ? quantile(
            report.samples
              .filter(sample => sample.scenario === scenario)
              .map(sample => sample.phases[phase].rendering.reloadSource?.count ?? 0),
            0.5,
          )
        : null;
    rows.push({
      report: basename(dirname(path)),
      scenario,
      experiment: report.options.experiment,
      profile: report.options.profile,
      runs: report.samples.filter(sample => sample.scenario === scenario).length,
      'motion p95 ms': summary.phases.motion.frameP95Ms.median,
      'post max ms': summary.phases.post.frameMaxMs.median,
      'first callback ms': summary.firstFrameMs.median,
      'settled ms': summary.settledMs.median,
      'motion reloads': scenario === 'open' ? reloads('motion') : null,
      'post reloads': scenario === 'open' ? reloads('post') : null,
    });
  }
}
const differences = Object.keys(conditions[0]).filter(key => new Set(conditions.map(condition => JSON.stringify(condition[key]))).size > 1);
if (differences.length) console.warn('Reports use different settings: ' + differences.join(', '));
console.table(
  rows.map(row =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === 'number' ? Math.round(value * 10) / 10 : value])),
  ),
);
console.log(
  'Medians of per-run statistics. Compare matching browser/GPU/CPU/fixture/instrumentation/observation settings. Profiling adds overhead.',
);
