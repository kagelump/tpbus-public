// The presubmit step "swift (BusOverlay)" with TPBUS_NATIVE_COVERAGE=1 (CI's Swift job): `swift test --enable-code-coverage` in
// app/native/BusOverlay, then the line coverage of the package's own sources, overall and per file, lowest first. The app's plain Swift
// test programs (tests/native/*.swift, scripts/native-swift-tests.mjs) are not measured.
import { appendFileSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, spawn } from './lib.mjs';

const pkg = join(ROOT, 'app/native/BusOverlay');
const test = spawn('swift', ['test', '--quiet', '--enable-code-coverage'], { cwd: pkg, stdio: 'inherit' });
if (test.status !== 0) process.exit(test.status ?? 1);
const codecov = spawn('swift', ['test', '--show-codecov-path'], { cwd: pkg, encoding: 'utf8' });
const path = codecov.stdout?.trim();
if (codecov.status !== 0 || !path) {
  console.error(`swift test --show-codecov-path failed: ${codecov.error?.message ?? codecov.stderr ?? 'no path printed'}`);
  process.exit(1);
}
const files = JSON.parse(readFileSync(path, 'utf8'))
  .data[0].files.filter(f => f.filename.startsWith(join(pkg, 'Sources') + '/'))
  .map(f => ({ file: relative(pkg, f.filename), covered: f.summary.lines.covered, count: f.summary.lines.count }));
const covered = files.reduce((n, f) => n + f.covered, 0),
  count = files.reduce((n, f) => n + f.count, 0);
const pct = (c, n) => (n ? (100 * c) / n : 0).toFixed(1);
const report = [
  `BusOverlay Swift line coverage: ${pct(covered, count)}% (${covered} of ${count} lines)`,
  ...files
    .sort((a, b) => a.covered / (a.count || 1) - b.covered / (b.count || 1))
    .map(f => `  ${pct(f.covered, f.count).padStart(5)}%  ${f.file} (${f.covered}/${f.count})`),
].join('\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + report + '\n```\n');
