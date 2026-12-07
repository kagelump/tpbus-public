// Presubmit: run before every commit; it is the merge gate (CI runs postsubmit after merge, .github/workflows/ci.yml). About a minute on a laptop.
//   npm run presubmit                # everything below
//   npm run presubmit -- vitest lint # only steps whose name contains one of the words
//   npm run presubmit -- --list      # list the steps
//   npm run presubmit -- --skip=swift,android   # all but the steps whose name contains one of the words
// Fix formatting with `npm run format` (Prettier) and `.venv/bin/ruff format .` (Python).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_CHECKOUT, ROOT, findJdk21, findPython, hasAndroidSdk, runSteps, runs } from './lib.mjs';

export function presubmitSteps() {
  const app = join(ROOT, 'app'),
    npx = (cwd, ...args) => ({ cwd, cmd: ['npx', '--no-install', ...args] });
  const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');
  const py = findPython();
  const noPy = 'no Python with requirements-dev.txt installed; run `npm run setup` (or set TPBUS_PYTHON)';
  // Without Python a Python step fails, except in the public app repo, which has no Python of its own (ruff then has nothing to check).
  const pyStep = (name, cwd, ...args) =>
    py ? { name, cwd, cmd: [py, ...args] } : PUBLIC_CHECKOUT ? { name, cwd, optional: noPy } : { name, cwd, skip: noPy };
  // Native suites run where their toolchain exists and are skipped (not failed) elsewhere: Swift needs macOS with Xcode or the
  // command-line tools; Android needs an SDK and a JDK 21 (Android Studio's bundled JBR is found on its own).
  const mac = process.platform === 'darwin',
    swift = mac && runs('swift', ['--version']),
    noSwift = mac ? 'no Swift toolchain (install Xcode or its command-line tools)' : 'Swift suites run on macOS only';
  const jdk = findJdk21(),
    sdk = hasAndroidSdk(),
    capacitorAndroid = existsSync(join(app, 'node_modules/@capacitor/android'));
  const noAndroid = !sdk
    ? 'no Android SDK (app/android/local.properties sdk.dir or $ANDROID_HOME)'
    : !jdk
      ? 'no JDK 21 (install Android Studio, or set $TPBUS_JAVA_HOME)'
      : 'app/node_modules missing; run `npm run setup`';
  return [
    { name: 'format (prettier)', ...npx(ROOT, 'prettier', '--check', '--log-level', 'warn', '.') },
    pyStep('format (ruff)', ROOT, '-m', 'ruff', 'format', '--check', '.'),
    { name: 'lint (eslint)', ...npx(ROOT, 'eslint', '--quiet', '.') },
    pyStep('lint (ruff)', ROOT, '-m', 'ruff', 'check', '.'),
    { name: 'doc links', cwd: ROOT, cmd: ['node', 'scripts/check-doc-links.mjs'] },
    { name: 'typecheck (app)', ...npx(app, 'tsc', '--noEmit') },
    // the app on the public reference predictor (#543): what the public repo builds
    { name: 'typecheck (app, reference predictor)', ...npx(app, 'tsc', '--noEmit', '-p', 'tsconfig.reference.json') },
    // The Workers have no TypeScript of their own (vitest strips types without checking them): the repo's compiler checks each against its tsconfig.
    ...['proxy', 'ota', 'watch', 'support'].map(w => ({ name: `typecheck (${w})`, cwd: join(ROOT, w), cmd: ['node', tsc, '-p', '.'] })),
    { name: 'vitest (app)', ...npx(app, 'vitest', 'run') },
    { name: 'perf scripts (app)', cwd: app, cmd: ['npm', 'run', '--silent', 'test:perf'] },
    { name: 'versions (app)', cwd: app, cmd: ['node', 'scripts/release.mjs', '--check'] },
    { name: 'vitest (proxy)', ...npx(join(ROOT, 'proxy'), 'vitest', 'run') },
    { name: 'vitest (ota)', ...npx(join(ROOT, 'ota'), 'vitest', 'run') },
    { name: 'vitest (watch)', ...npx(join(ROOT, 'watch'), 'vitest', 'run') },
    { name: 'vitest (support)', ...npx(join(ROOT, 'support'), 'vitest', 'run') },
    { name: 'offline text replay (support)', cwd: join(ROOT, 'support'), cmd: ['npm', 'run', '--silent', 'csr:eval'] },
    { name: 'offline prompt cache replay (support)', cwd: join(ROOT, 'support'), cmd: ['npm', 'run', '--silent', 'csr:cache-benchmark'] },
    { name: 'offline screenshot replay (support)', cwd: join(ROOT, 'support'), cmd: ['npm', 'run', '--silent', 'csr:vision-eval'] },
    swift
      ? { name: 'swift (BusOverlay)', cwd: join(app, 'native/BusOverlay'), cmd: ['swift', 'test', '--quiet'] }
      : { name: 'swift (BusOverlay)', optional: noSwift },
    swift
      ? { name: 'swift (app tests)', cwd: app, cmd: ['node', 'scripts/native-swift-tests.mjs'] }
      : { name: 'swift (app tests)', optional: noSwift },
    jdk && sdk && capacitorAndroid
      ? {
          name: 'android unit tests',
          cwd: ROOT,
          cmd: ['node', 'scripts/android-unit-tests.mjs'],
          env: { JAVA_HOME: jdk },
        }
      : // On CI (TPBUS_CI=1, set by ci/runner/Dockerfile) the runner image is meant to have the toolchain: a missing one is a failure,
        // so a broken image cannot turn the step into a silent skip on main. Elsewhere it is a platform skip.
        process.env.TPBUS_CI
        ? { name: 'android unit tests', skip: `CI image lacks the Android toolchain: ${noAndroid}` }
        : { name: 'android unit tests', optional: noAndroid },
    // only where the checkout has Python pipelines (the public app repo has none, #543)
    ...(readdirSync(join(app, 'scripts')).some(f => /^test_.*\.py$/.test(f))
      ? [pyStep('python (app/scripts)', join(app, 'scripts'), '-m', 'unittest', 'discover', '-q', '-p', 'test_*.py')]
      : []),
    pyStep('pytest (observatory)', join(ROOT, 'observatory'), '-m', 'pytest', '-q', 'tests'),
  ];
}

// pathToFileURL, not `file://${argv[1]}`: on Windows the URL is file:///C:/… and argv[1] is C:\…, so presubmit ran no step and passed.
if (import.meta.url === pathToFileURL(process.argv[1]).href) runSteps('presubmit', presubmitSteps());
