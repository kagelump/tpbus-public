// The launch bundle budget (tpbus#150): fails when a production build's launch (dist/index.html's entry script, its static imports and
// its stylesheets) grows past scripts/perf/launch-budget.json, or pulls in a chunk launch must not load (MapLibre and the GL map code are
// loaded only by the GL map; iOS on its native map never fetches them).
//   node scripts/launch-budget.mjs --build   # presubmit: a fresh build into a temporary folder, then the check
//   node scripts/launch-budget.mjs [dist]    # an existing build
// `--build` builds with the public reference predictor and without OTA, whatever the checkout has, so the budget measures the same app in
// the public repo and in a private checkout (whose production predictor is not part of what this guards: the launch's structure).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLaunchBundle, launchFiles } from './perf/launch-bundle.mjs';

const build = process.argv.includes('--build');
const app = fileURLToPath(new URL('../', import.meta.url));
const dist = build
  ? mkdtempSync(join(tmpdir(), 'tpbus-launch-'))
  : process.argv.find((a, i) => i > 1 && !a.startsWith('--')) || join(app, 'dist');
if (build) {
  process.on('exit', () => rmSync(dist, { recursive: true, force: true }));
  // the build the app ships: no perf, debug or test flags from the shell
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITE_')));
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: app,
    stdio: 'inherit',
    env: { ...env, TPBUS_PREDICTOR: 'reference', VITE_OTA: '0' },
  });
}
const budget = JSON.parse(readFileSync(new URL('./perf/launch-budget.json', import.meta.url), 'utf8')).bundle;
const files = launchFiles(readFileSync(join(dist, 'index.html'), 'utf8'));
const sizeOf = f => statSync(join(dist, f.replace(/^\//, ''))).size;
// exact bytes: a rounded KB figure hid how close the bundle was to its limit
const kb = n => `${n.toLocaleString('en-US')} bytes`;
const js = files.scripts.reduce((n, f) => n + sizeOf(f), 0),
  css = files.styles.reduce((n, f) => n + sizeOf(f), 0);
console.log(
  `launch: ${kb(js)} script in ${files.scripts.length} file(s) (budget ${kb(budget.scriptBytes)}), ${kb(css)} style (budget ${kb(budget.styleBytes)})`,
);
const over = checkLaunchBundle(files, sizeOf, budget);
for (const o of over)
  console.error(
    `over budget: ${o.what}: ${typeof o.value === 'number' ? kb(o.value) : o.value} > ${typeof o.limit === 'number' ? kb(o.limit) : o.limit}`,
  );
if (!files.scripts.length) {
  console.error('no entry script found in index.html');
  process.exitCode = 1;
}
if (over.length) process.exitCode = 1;
