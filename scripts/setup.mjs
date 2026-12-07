// One-time (and after pulling dependency changes) setup for a fresh clone:
//   npm run setup             # JS deps for every package + Python .venv with requirements-dev.txt
//   npm run setup -- --hook   # also install a git pre-commit hook that runs `npm run presubmit`
//   npm run setup -- --reuse  # skip a package whose lockfile (and Node/Python version) is unchanged since its last install
// Node >= 22 and Python >= 3.12 are required (numpy 2.5 needs 3.12). Uses `uv` for Python when available, else `python3 -m venv` + pip.
// --reuse is what CI uses on its kept work folders (.github/workflows/ci.yml): a finished install leaves a stamp holding a
// hash of what it installed from, and a matching stamp means the install is still current. Without --reuse every install runs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, SYSTEM_PYTHON, spawn, venvPython } from './lib.mjs';

const reuse = process.argv.includes('--reuse');
const run = (cwd, cmd, ...args) => {
  console.log(`\n▶ ${cwd === ROOT ? '.' : cwd.slice(ROOT.length + 1)}$ ${[cmd, ...args].join(' ')}`);
  const r = spawn(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\nsetup failed at: ${cmd} ${args.join(' ')}`);
    process.exit(1);
  }
};
const has = cmd => spawn(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
const version = (cmd, ...args) => spawn(cmd, [...args, '--version'], { encoding: 'utf8' }).stdout?.trim() ?? '';

/** Runs install() unless --reuse, `usable` and the stamp in `dir` matches `key`; writes the stamp after a successful install. */
function installOnce(label, dir, key, install, usable = true) {
  const stamp = join(dir, '.tpbus-setup-stamp');
  const want = createHash('sha256').update(key).digest('hex');
  if (reuse && usable && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === want) {
    console.log(`\n✓ ${label}: unchanged since the last install, reused`);
    return;
  }
  install();
  writeFileSync(stamp, want + '\n');
}

for (const dir of ['.', 'app', 'proxy', 'ota', 'watch', 'support', 'web']) {
  const cwd = join(ROOT, dir);
  if (!existsSync(join(cwd, 'package-lock.json'))) continue; // a package this checkout does not have (the public app repo, #543)
  // The stamp lives in node_modules, which `npm ci` deletes first, so an interrupted install never looks current.
  installOnce(
    `${dir} node_modules`,
    join(cwd, 'node_modules'),
    readFileSync(join(cwd, 'package-lock.json'), 'utf8') + process.version,
    () => run(cwd, 'npm', 'ci', '--no-audit', '--no-fund'),
  );
}

const venv = join(ROOT, '.venv'),
  py = venvPython(venv);
const pyKey = readFileSync(join(ROOT, 'requirements-dev.txt'), 'utf8') + version(SYSTEM_PYTHON) + (has('uv') ? 'uv' : 'pip');
// A venv whose interpreter no longer runs (the system Python changed) is never reused.
const venvWorks = existsSync(py) && spawn(py, ['-c', 'import numpy, duckdb, cv2, ruff'], { stdio: 'ignore' }).status === 0;
installOnce(
  '.venv',
  venv,
  pyKey,
  () => {
    if (has('uv')) {
      // Without --python uv may pick an older interpreter it already has, which then cannot install the requirements.
      if (!existsSync(py)) run(ROOT, 'uv', 'venv', '--python', '>=3.12', venv);
      run(ROOT, 'uv', 'pip', 'install', '--python', py, '-r', 'requirements-dev.txt');
    } else {
      if (!existsSync(py)) run(ROOT, SYSTEM_PYTHON, '-m', 'venv', venv);
      run(ROOT, py, '-m', 'pip', 'install', '-q', '-r', 'requirements-dev.txt');
    }
  },
  venvWorks,
);

run(ROOT, 'git', 'config', 'blame.ignoreRevsFile', '.git-blame-ignore-revs');
if (process.argv.includes('--hook')) {
  run(ROOT, 'git', 'config', 'core.hooksPath', '.githooks');
  console.log('\npre-commit hook installed (.githooks/pre-commit). Skip once with `git commit --no-verify`.');
}
console.log('\nSetup done. Next: `npm run presubmit` (all checks) or `cd app && npm run dev`. See CONTRIBUTING.md.');
