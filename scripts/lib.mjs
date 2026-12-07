// Shared helpers for setup / presubmit / postsubmit. Node built-ins only, so they run before `npm install`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WINDOWS = process.platform === 'win32';
/** A virtualenv's interpreter: bin/python, or Scripts\python.exe on Windows. */
export const venvPython = venv => join(venv, WINDOWS ? 'Scripts/python.exe' : 'bin/python');
/** The system Python's command: python3, or python on Windows (where python3 is usually the Store stub). */
export const SYSTEM_PYTHON = WINDOWS ? 'python' : 'python3';

/**
 * spawnSync that also runs npm and npx on Windows, where they are .cmd shims that Node only starts through a shell. The arguments are
 * plain words (no spaces or quotes), so the shell does not change them.
 */
export function spawn(cmd, args, options) {
  return spawnSync(cmd, args, { ...options, shell: WINDOWS && (cmd === 'npm' || cmd === 'npx') });
}

/** The Python with the dev requirements installed: $TPBUS_PYTHON, the repo .venv, the observatory .venv, then the system Python. */
export function findPython() {
  const candidates = [
    process.env.TPBUS_PYTHON,
    venvPython(join(ROOT, '.venv')),
    venvPython(join(ROOT, 'observatory/.venv')),
    SYSTEM_PYTHON,
  ];
  return candidates.find(
    c => c && (c === SYSTEM_PYTHON || existsSync(c)) && spawnSync(c, ['-c', PY_PROBE], { stdio: 'ignore' }).status === 0,
  );
}

/** True when `cmd args` starts and exits 0 (a toolchain probe). */
export const runs = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;

/**
 * A JDK 21 home for the Android build (the Capacitor plugins ask Gradle for a Java 21 toolchain): $TPBUS_JAVA_HOME, $JAVA_HOME,
 * macOS's `java_home -v 21`, then Android Studio's bundled JBR. Null when none is a Java 21.
 */
export function findJdk21() {
  const is21 = home => {
    if (!home) return false;
    const r = spawnSync(join(home, 'bin', WINDOWS ? 'java.exe' : 'java'), ['-version'], { encoding: 'utf8' });
    return r.status === 0 && /version "21[."]/.test(r.stderr);
  };
  const macHome = () => {
    const r = process.platform === 'darwin' ? spawnSync('/usr/libexec/java_home', ['-v', '21'], { encoding: 'utf8' }) : null;
    return r?.status === 0 ? r.stdout.trim() : null;
  };
  const candidates = [
    process.env.TPBUS_JAVA_HOME,
    process.env.JAVA_HOME,
    macHome(),
    '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
    join(homedir(), 'android-studio/jbr'),
    '/opt/android-studio/jbr',
    'C:\\Program Files\\Android\\Android Studio\\jbr',
  ];
  return candidates.find(is21) ?? null;
}

/** True when an Android SDK is configured for app/android (local.properties sdk.dir, $ANDROID_HOME or $ANDROID_SDK_ROOT). */
export function hasAndroidSdk() {
  const props = join(ROOT, 'app/android/local.properties');
  const dir = existsSync(props)
    ? readFileSync(props, 'utf8')
        .match(/^sdk\.dir=(.*)$/m)?.[1]
        ?.trim()
    : null;
  return [dir, process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].some(d => d && existsSync(d));
}

/** Run named steps in order, print a summary, and exit non-zero if any failed.
 *  Each step is { name, cwd, cmd: [bin, ...args], env? }, { name, skip: 'reason' } (counts as a failure: a required tool is missing) or
 *  { name, optional: 'reason' } (skipped without failing: a platform toolchain this machine does not have, such as Xcode on Linux).
 *  Pass step names on the command line to run a subset. */
/** The public app repo (#543): this repo exported without its private packages (scripts/export-public.mjs), so no production predictor. */
/**
 * A public-export glob (scripts/public-export.json) as a RegExp: `*` within a folder, `**` across folders, anchored at the repo root.
 * Shared by scripts/export-public.mjs and eslint.config.js (the predictor boundary), so both read the exclude list the same way.
 */
export const exportGlobRe = g =>
  new RegExp(
    '^' +
      g
        .replace(/\*\*\//g, '\0')
        .split('**')
        .map(p =>
          p
            .split('*')
            .map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('[^/]*'),
        )
        .join('.*')
        .replace(/\0/g, '(?:.*/)?') +
      '$',
  );

export const PUBLIC_CHECKOUT = !existsSync(join(ROOT, 'app/src/prediction-production'));
/** The import that proves a Python has requirements-dev.txt installed: the public app repo's has only ruff (no Python pipelines). */
export const PY_PROBE = PUBLIC_CHECKOUT ? 'import ruff' : 'import numpy, duckdb, cv2, ruff';
const PRIVATE_PACKAGES = ['proxy', 'ota', 'watch', 'support', 'observatory', 'site'];

export function runSteps(title, steps) {
  const only = process.argv.slice(2).filter(a => !a.startsWith('-'));
  // In the public app repo (#543) the private packages' steps do not exist; anywhere else a missing package fails.
  const absent = s => PUBLIC_CHECKOUT && PRIVATE_PACKAGES.some(p => s.cwd?.startsWith(join(ROOT, p))) && !existsSync(s.cwd);
  steps = steps.filter(s => !absent(s));
  if (process.argv.includes('--list')) {
    for (const s of steps) console.log(s.name);
    return;
  }
  // --skip=a,b leaves out the steps whose name contains a or b (CI runs the slow native steps as jobs of their own); a word that
  // matches no step fails, so a renamed step is not silently dropped from a job that skips it.
  const skip = process.argv
    .filter(a => a.startsWith('--skip='))
    .flatMap(a => a.slice('--skip='.length).split(','))
    .filter(Boolean);
  if (process.argv.includes('--skip')) {
    // `--skip words` would read the words as the steps to run: the opposite
    console.error(`${title}: write --skip=words (with =), not --skip words`);
    process.exitCode = 1;
    return;
  }
  const unknown = skip.filter(w => !steps.some(s => s.name.includes(w)));
  if (unknown.length) {
    console.error(
      `${title}: --skip matches no step: ${unknown.map(w => `"${w}"`).join(', ')}. Steps:\n${steps.map(s => `  ${s.name}`).join('\n')}`,
    );
    process.exitCode = 1;
    return;
  }
  const chosen = (only.length ? steps.filter(s => only.some(o => s.name.includes(o))) : steps).filter(
    s => !skip.some(w => s.name.includes(w)),
  );
  if (!chosen.length) {
    // A mistyped filter must not read as a pass ("All 0 steps passed").
    const why = only.length ? `no step matches ${only.map(o => `"${o}"`).join(', ')}` : '';
    const skipped = skip.length ? `--skip=${skip.join(',')} leaves no step` : '';
    console.error(
      `${title}: ${[why, skipped].filter(Boolean).join(' after the filter; ')}. Steps:\n${steps.map(s => `  ${s.name}`).join('\n')}`,
    );
    process.exitCode = 1;
    return;
  }
  const results = [];
  const t0 = Date.now();
  for (const s of chosen) {
    if (s.skip) {
      results.push([s.name, 'FAIL', 0, s.skip]);
      console.log(`\n✗ ${s.name}: ${s.skip}`);
      continue;
    }
    if (s.optional) {
      results.push([s.name, 'skipped', 0, s.optional]);
      console.log(`\n– ${s.name}: skipped, ${s.optional}`);
      continue;
    }
    console.log(`\n▶ ${s.name}  (${s.cwd === ROOT ? '.' : s.cwd.slice(ROOT.length + 1)}$ ${s.cmd.join(' ')})`);
    const t = Date.now();
    const r = spawn(s.cmd[0], s.cmd.slice(1), { cwd: s.cwd, stdio: 'inherit', env: { ...process.env, FORCE_COLOR: '1', ...s.env } });
    results.push([s.name, r.status === 0 ? 'ok' : 'FAIL', (Date.now() - t) / 1000]);
  }
  console.log(`\n${title} summary (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  for (const [name, status, secs, why] of results)
    console.log(
      status === 'ok'
        ? `  ✓ ${name.padEnd(22)} ${secs.toFixed(1)}s`
        : status === 'skipped'
          ? `  – ${name.padEnd(22)} skipped - ${why}`
          : `  ✗ ${name.padEnd(22)} FAIL${why ? ` - ${why}` : ''}`,
    );
  const failed = results.filter(r => r[1] === 'FAIL').length,
    skipped = results.filter(r => r[1] === 'skipped').length;
  console.log(failed ? `\n${failed} step(s) failed.` : `\nAll ${results.length - skipped} steps that ran passed.`);
  // A skipped step did not run and proves nothing: name it, so a log reader (or CI) cannot take it for a pass.
  if (skipped) {
    const whys = results.filter(r => r[1] === 'skipped').map(r => `${r[0]} (${r[3]})`);
    console.log(`NOT RUN (${skipped}; not passes): ${whys.join(', ')}.`);
  }
  process.exitCode = failed ? 1 : 0;
}
