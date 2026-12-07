// The presubmit step "android unit tests": Gradle's testDebugUnitTest in app/android.
// Gradle needs Capacitor's git-ignored generated files (android/capacitor-cordova-android-plugins and app/src/main/assets/*, written by
// `npx cap sync android` from a web build). A fresh checkout (or CI after `git clean`) lacks them, so make them first when missing.
import { existsSync } from 'node:fs';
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
run(gradlew[0], [...gradlew.slice(1), 'testDebugUnitTest', '--console=plain', '--quiet'], android);
