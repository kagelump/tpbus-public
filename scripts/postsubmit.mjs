// Postsubmit: CI runs it on every push to main (.github/workflows/ci.yml); run it locally to check browser flows before merging. Presubmit plus a production build, the website check
// and the browser flows in app/e2e. Needs Chromium (see app/e2e/run.mjs).
//   npm run postsubmit -- --flows=smoke,bus-canvas   # after a merge: only the flows that cover what changed
//   npm run postsubmit -- --flows=none               # a change no flow covers: skip the browser flows
//   npm run postsubmit                               # every flow (before a release); several minutes
//   npm run postsubmit -- e2e                        # only steps whose name contains "e2e"
import { join } from 'node:path';
import { ROOT, runSteps } from './lib.mjs';
import { presubmitSteps } from './presubmit.mjs';

const app = join(ROOT, 'app'),
  site = join(ROOT, 'site'),
  support = join(ROOT, 'support');
/** `--flows=a,b`: the browser flows to run (substrings of names in app/e2e/run.mjs); `none` skips them; absent runs all. */
const flowsArg = process.argv.find(a => a.startsWith('--flows='))?.slice('--flows='.length);
const e2e =
  flowsArg === 'none' ? [] : [{ name: 'e2e browser flows (app)', cwd: app, cmd: ['node', 'e2e/run.mjs', ...(flowsArg ? [flowsArg] : [])] }];
runSteps('postsubmit', [
  ...presubmitSteps(),
  { name: 'build (app)', cwd: app, cmd: ['npx', '--no-install', 'vite', 'build', '--logLevel', 'warn'] },
  { name: 'site data sync', cwd: site, cmd: ['node', 'scripts/sync-data.mjs'] },
  { name: 'site check', cwd: site, cmd: ['node', 'scripts/check.mjs'] },
  { name: 'local R2 integration (support)', cwd: support, cmd: ['npm', 'run', 'test:r2'] },
  ...e2e,
]);
