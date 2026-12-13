// The presubmit step "android unit tests": Gradle's testDebugUnitTest in app/android (with TPBUS_NATIVE_COVERAGE=1, JaCoCo coverage).
// Gradle needs Capacitor's git-ignored generated files (android/capacitor-cordova-android-plugins and app/src/main/assets/*, written by
// `npx cap sync android` from a web build). A fresh checkout (or CI after `git clean`) lacks them, so make them first when missing.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, WINDOWS, spawn } from './lib.mjs';

const app = join(ROOT, 'app'),
  android = join(app, 'android');
const run = (cmd, args, cwd) => {
  console.log(`  ${cwd === ROOT ? '.' : cwd.slice(ROOT.length + 1)}$ ${cmd} ${args.join(' ')}`);
  const r = spawn(cmd, args, { cwd, stdio: 'inherit' });
  if (r.error) console.error(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (
  !existsSync(join(android, 'capacitor-cordova-android-plugins')) ||
  !existsSync(join(android, 'app/src/main/assets/capacitor.plugins.json'))
) {
  console.log('Capacitor Android files missing: building the web app and syncing them');
  run('npm', ['run', '--silent', 'build'], app);
  run('npx', ['--no-install', 'cap', 'sync', 'android'], app);
}
// Node refuses to spawn a .bat directly (EINVAL), so on Windows go through cmd.
const gradlew = WINDOWS ? ['cmd', '/c', 'gradlew.bat'] : ['./gradlew'];
// TPBUS_NATIVE_COVERAGE=1 (CI): the same tests with JaCoCo, then the line coverage, overall and per file, lowest first.
const coverage = process.env.TPBUS_NATIVE_COVERAGE === '1';
const task = coverage ? ['createDebugUnitTestCoverageReport', '-PtpbusCoverage'] : ['testDebugUnitTest'];
run(gradlew[0], [...gradlew.slice(1), ...task, '--console=plain', '--quiet'], android);
if (coverage) {
  const xml = readFileSync(join(android, 'app/build/reports/coverage/test/debug/report.xml'), 'utf8');
  const lines = s => {
    const m = [...s.matchAll(/<counter type="LINE" missed="(\d+)" covered="(\d+)"\/>/g)].at(-1);
    return m ? { missed: +m[1], covered: +m[2] } : { missed: 0, covered: 0 }; // JaCoCo leaves out a counter that would be zero
  };
  const pct = c => (c.covered + c.missed ? (100 * c.covered) / (c.covered + c.missed) : 0).toFixed(1);
  const files = [...xml.matchAll(/<package name="([^"]*)">([\s\S]*?)<\/package>/g)].flatMap(([, pkg, body]) =>
    [...body.matchAll(/<sourcefile name="([^"]*)">([\s\S]*?)<\/sourcefile>/g)].map(([, name, f]) => ({
      file: `${pkg}/${name}`,
      ...lines(f),
    })),
  );
  const total = lines(xml.replace(/<package[\s\S]*<\/package>/, ''));
  const report = [
    `Android JVM unit-test line coverage: ${pct(total)}% (${total.covered} of ${total.covered + total.missed} lines)`,
    ...files
      .filter(f => f.covered + f.missed > 0)
      .sort((a, b) => pct(a) - pct(b))
      .map(f => `  ${pct(f).padStart(5)}%  ${f.file} (${f.covered}/${f.covered + f.missed})`),
  ].join('\n');
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + report + '\n```\n');
}
