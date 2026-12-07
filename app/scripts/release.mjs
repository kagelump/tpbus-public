#!/usr/bin/env node
// Cut a release. package.json "version" is the one source of truth; native-version.json (Android versionCode/versionName, iOS build settings) is derived from it, and only moves on store releases.
//   node scripts/release.mjs <patch|minor|major|x.y.z> [--store | --ota] [--rebuild N] [--skip-checks] [--allow-branch] [--dry-run]
//   node scripts/release.mjs --sync         rewrite the iOS project from native-version.json
//   node scripts/release.mjs --check        verify package.json / native-version.json / iOS project agree
// --store: new binaries for both stores (native version moves). --ota: web-bundle only; refused if anything native changed since the last store tag.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { bump, buildNumber, nativeFingerprint, SEMVER, writeNativeVersion, readJson, readIosVersions } from './version-lib.mjs';

const args = process.argv.slice(2),
  flag = f => args.includes(f),
  val = f => {
    const i = args.indexOf(f);
    return i < 0 ? undefined : args[i + 1];
  };
const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: o.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], ...o });
const git = (...a) => sh('git', a).trim();
const die = m => {
  console.error(`release: ${m}`);
  process.exit(1);
};
const PBX = 'ios/App/App.xcodeproj/project.pbxproj';

function check() {
  const pkg = readJson('package.json'),
    nv = readJson('native-version.json'),
    ios = readIosVersions(readFileSync(PBX, 'utf8')),
    problems = [];
  if (existsSync('package-lock.json')) {
    const lock = readJson('package-lock.json');
    if (lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version)
      problems.push(`package-lock.json version does not match package.json ${pkg.version}`);
  }
  if (nv.build !== buildNumber(nv.version, nv.build % 100))
    problems.push(`native-version.json build ${nv.build} does not match its version ${nv.version}`);
  if (ios.marketing.length !== 1 || ios.marketing[0] !== nv.version)
    problems.push(`iOS MARKETING_VERSION ${ios.marketing} != ${nv.version}`);
  if (ios.build.length !== 1 || ios.build[0] !== String(nv.build)) problems.push(`iOS CURRENT_PROJECT_VERSION ${ios.build} != ${nv.build}`);
  if (buildNumber(pkg.version) < nv.build - (nv.build % 100))
    problems.push(`package.json ${pkg.version} is older than the native version ${nv.version}`);
  return problems;
}
if (flag('--sync')) {
  const nv = readJson('native-version.json');
  writeNativeVersion(nv.version, nv.build % 100);
  console.log(`iOS synced to ${nv.version} (${nv.build})`);
  process.exit(0);
}
if (flag('--check')) {
  const p = check();
  if (p.length) die(p.join('\n'));
  console.log('versions consistent');
  process.exit(0);
}

const kind = args.find(a => !a.startsWith('--') && a !== val('--rebuild'));
const type = flag('--ota') ? 'ota' : flag('--store') ? 'store' : die('pass --store or --ota');
if (!kind) die('pass patch, minor, major or an explicit x.y.z');
const dry = flag('--dry-run'),
  rebuild = Number(val('--rebuild') ?? 0);
const pkg = readJson('package.json'),
  next = bump(pkg.version, kind);
if (!Number.isInteger(rebuild) || rebuild < 0 || rebuild > 99) die('--rebuild must be an integer from 0 to 99');

// ── preflight ────────────────────────────────────────────────────────────────
if (
  git('status', '--porcelain')
    .split('\n')
    .some(l => l && !l.includes('?? '))
)
  die('working tree has uncommitted changes');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main' && !flag('--allow-branch')) die(`on ${branch}, not main (use --allow-branch to override)`);
let remote;
try {
  remote = git('config', '--get', `branch.${branch}.remote`);
} catch {
  /* no upstream configured */
}
if (remote && remote !== '.') {
  try {
    git('fetch', '--tags', '--', remote);
  } catch (error) {
    die(`could not refresh release tags from ${remote}: ${String(error.stderr ?? error.message).trim()}`);
  }
}
let upstream;
try {
  upstream = git('rev-parse', '--abbrev-ref', '@{u}');
} catch {
  /* no upstream configured */
}
if (upstream) {
  const [, behind] = git('rev-list', '--left-right', '--count', `HEAD...${upstream}`).split(/\s+/).map(Number);
  if (behind) die(`behind ${upstream} by ${behind} commits`);
} else console.warn('release: no upstream to compare with');

const currentNative = readJson('native-version.json');
if (rebuild > 0 && (type !== 'store' || next !== pkg.version || next !== currentNative.version))
  die('--rebuild requires the current web and native store version');
const tagName = rebuild > 0 ? `v${next}-r${rebuild}` : `v${next}`; // same-version rebuilds get their own tag; the marketing version is unchanged, the build number rises
if (git('tag', '-l', tagName)) die(`tag ${tagName} already exists`);
const tags = git('tag', '--list', 'v*')
  .split('\n')
  .filter(t => SEMVER.test(t.slice(1).replace(/-r\d+$/, '')));
const latestTagged = Math.max(0, ...tags.map(t => buildNumber(t.slice(1).replace(/-r\d+$/, ''))));
const versionFloor = Math.max(buildNumber(pkg.version), buildNumber(currentNative.version), latestTagged);
const nextVersion = buildNumber(next);
if (nextVersion < versionFloor || (nextVersion === versionFloor && tags.length && rebuild === 0))
  die(`version ${next} must be newer than the current and tagged releases`);
const info = t => {
  const m = git('tag', '-l', '--format=%(contents)', t);
  return { type: /^type: (\w+)/m.exec(m)?.[1], build: Number(/^build: (\d+)/m.exec(m)?.[1]), fp: /^fingerprint: (\w+)/m.exec(m)?.[1] };
};
const lastStore = tags
  .map(t => [t, info(t)])
  .filter(([, i]) => i.type === 'store')
  .sort((a, b) => b[1].build - a[1].build)[0]; // highest build number, not tag-name order
const fp = nativeFingerprint();
const nv = type === 'store' ? { version: next, build: buildNumber(next, rebuild) } : currentNative;
if (type === 'store' && (nv.build < currentNative.build || (nv.build === currentNative.build && (lastStore || rebuild > 0))))
  die(`build ${nv.build} must be higher than the configured native build ${currentNative.build}`);
if (type === 'store' && lastStore && nv.build <= lastStore[1].build)
  die(`build ${nv.build} is not higher than ${lastStore[0]}'s ${lastStore[1].build}`);
if (type === 'ota') {
  if (!lastStore) die('no store tag yet: cut the first release with --store');
  if (lastStore[1].fp !== fp)
    die(`native code changed since ${lastStore[0]} (fingerprint ${lastStore[1].fp} → ${fp}): this needs a store release, not OTA`);
}
if (!flag('--skip-checks'))
  for (const s of ['typecheck', 'test']) {
    console.log(`release: npm run ${s}`);
    sh('npm', ['run', s], { inherit: true });
  }

console.log(
  `release: ${type} ${pkg.version} → ${next}${type === 'store' ? ` (native build ${nv.build})` : ` (native stays ${nv.version}/${nv.build})`} fingerprint ${fp}`,
);
if (dry) {
  console.log('release: dry run, nothing written');
  process.exit(0);
}

// ── bump, verify, commit, tag ────────────────────────────────────────────────
if (next !== pkg.version) {
  pkg.version = next;
  writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  const lock = 'package-lock.json';
  if (existsSync(lock)) {
    const l = readJson(lock);
    l.version = next;
    if (l.packages?.['']) l.packages[''].version = next;
    writeFileSync(lock, JSON.stringify(l, null, 2) + '\n');
  }
}
if (type === 'store') writeNativeVersion(next, rebuild);
const fpAfter = nativeFingerprint();
if (fpAfter !== fp) die('internal: fingerprint changed by the version bump itself');
const problems = check().filter(p => type === 'store' || !p.startsWith('package.json'));
if (problems.length) die(problems.join('\n'));
sh('npm', ['run', 'build'], { inherit: true });
if (!existsSync('dist/index.html')) die('build produced no dist/index.html');
// Stage only tracked files: the preflight lets untracked files through, and they must not ride along in the release commit.
git('add', '-u');
git('commit', '--allow-empty', '-m', `Release ${tagName} (${type})`); // the first release changes nothing tracked; the tag still lands on a release commit
git('tag', '-a', tagName, '-m', `Release ${tagName}\n\ntype: ${type}\nbuild: ${nv.build}\nnative: ${nv.version}\nfingerprint: ${fp}`);
console.log(`release: committed and tagged ${tagName}. Push with:\n  git push origin ${branch} ${tagName}`);
if (type === 'store') console.log('Then: npm run build && npx cap sync, and archive iOS / run ./gradlew bundleRelease from this tag.');
else console.log('Then publish the bundle with: npm run ota:publish -- --channel beta');
