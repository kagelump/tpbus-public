#!/usr/bin/env node
// Cut a release. package.json "version" is the one source of truth; native-version.json (Android versionCode/versionName, iOS build settings) is derived from it, and only moves on store releases.
//   node scripts/release.mjs <patch|minor|major|x.y.z> [--store | --ota] [--rebuild N] [--skip-checks] [--allow-branch] [--dry-run]
//   node scripts/release.mjs --sync         rewrite the iOS project from native-version.json
//   node scripts/release.mjs --check        verify package.json / native-version.json / iOS project agree
// --store: new binaries for both stores (native version moves). --ota: web-bundle only; refused if anything native changed since the last store tag.
// --dry-run writes nothing: no files, no commit, no tag, and no fetch. It asks the remote for its release tags and branch tip instead,
// and stops if this clone lacks some tags or is behind the remote branch.
// For a checkout that keeps its release tags in another repository (one that builds this app with files of its own laid over it):
//   --tag-repo DIR   read release tags from the git repository at DIR. The caller checks that repository (branch, fetch, up to date) and
//                    commits; this script still requires a clean tree here (tracked files), and skips its branch, fetch and upstream
//                    checks, commit and tag.
//   --plan FILE      after the checks, write the release plan (tag, versions, fingerprint, tag message) to FILE as JSON instead of
//                    bumping, building, committing and tagging. The caller must apply it with version-lib's applyRelease(), call
//                    verifyRelease() in this tree (the native fingerprint), and build (npm run build, dist/index.html) before it
//                    commits.
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import {
  applyRelease,
  bump,
  buildNumber,
  nativeFingerprint,
  SEMVER,
  writeNativeVersion,
  readJson,
  verifyRelease,
  versionProblems,
} from './version-lib.mjs';

const die = m => {
  console.error(`release: ${m}`);
  process.exit(1);
};
const args = process.argv.slice(2),
  flag = f => args.includes(f),
  val = f => {
    const i = args.indexOf(f);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) die(`${f} needs a value`);
    return v;
  };
const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: o.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], ...o });
const git = (...a) => sh('git', a).trim();
const tagRepo = val('--tag-repo');
/** git in the repository that holds the release tags: this checkout, or --tag-repo's. */
const tagGit = (...a) => (tagRepo ? git('-C', tagRepo, ...a) : git(...a));
const gitOk = (...a) => {
  try {
    git(...a);
    return true;
  } catch {
    return false;
  }
};
const check = () => versionProblems('.');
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

const kind = args.find(a => !a.startsWith('--') && ![val('--rebuild'), tagRepo, val('--plan')].includes(a));
const type = flag('--ota') ? 'ota' : flag('--store') ? 'store' : die('pass --store or --ota');
if (!kind) die('pass patch, minor, major or an explicit x.y.z');
const dry = flag('--dry-run'),
  planFile = val('--plan'),
  rebuildArg = val('--rebuild') ?? '0',
  rebuild = Number(rebuildArg);
if (!/^\d+$/.test(rebuildArg) || rebuild > 99) die('--rebuild must be an integer from 0 to 99');
const pkg = readJson('package.json'),
  next = bump(pkg.version, kind);
if (tagRepo && !dry && !planFile) die('--tag-repo needs --plan or --dry-run: this script does not commit or tag in another repository');

// ── preflight ────────────────────────────────────────────────────────────────
/** A release tag name (vX.Y.Z or vX.Y.Z-rN): other v* tags are not releases. */
const isRelease = t => SEMVER.test(t.slice(1).replace(/-r\d+$/, ''));
// Tracked files must be committed: with --tag-repo too, since this tree is what gets planned and built. A checkout with no commit yet
// (a generated tree with every file staged) is clean when the files match the index.
if (!gitOk('diff', '--quiet') || (gitOk('rev-parse', '--verify', '-q', 'HEAD') && !gitOk('diff', '--cached', '--quiet', 'HEAD')))
  die('working tree has uncommitted changes');
// With --tag-repo the caller checks its repository (branch, fetch, up to date); this one only reads tags from it.
const branch = tagRepo ? null : preflight();
function preflight() {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== 'main' && !flag('--allow-branch')) die(`on ${branch}, not main (use --allow-branch to override)`);
  let remote;
  try {
    remote = git('config', '--get', `branch.${branch}.remote`);
  } catch {
    /* no upstream configured */
  }
  if (remote && remote !== '.') {
    if (dry) {
      // a dry run fetches nothing: it asks the remote for its release tags and the branch tip
      let theirs;
      try {
        theirs = git('ls-remote', '--tags', '--refs', remote, 'refs/tags/v*');
      } catch (error) {
        die(`could not list release tags on ${remote}: ${String(error.stderr ?? error.message).trim()}`);
      }
      const ours = new Set(git('tag', '--list', 'v*').split('\n'));
      const missing = theirs
        .split('\n')
        .filter(Boolean)
        .map(l => l.split('refs/tags/')[1])
        .filter(t => isRelease(t) && !ours.has(t));
      if (missing.length)
        die(`${remote} has release tags this clone lacks (${missing.join(', ')}): git fetch --tags ${remote}, then run again`);
      const merge = gitOk('config', '--get', `branch.${branch}.merge`) ? git('config', '--get', `branch.${branch}.merge`) : null;
      const tip = merge ? git('ls-remote', remote, merge).split(/\s/)[0] : '';
      if (!tip) console.warn(`release: ${remote} has no ${merge ?? 'upstream branch'} to compare with`);
      else if (!gitOk('cat-file', '-e', `${tip}^{commit}`) || !gitOk('merge-base', '--is-ancestor', tip, 'HEAD'))
        die(`behind ${remote} ${merge.replace('refs/heads/', '')} (its tip ${tip.slice(0, 9)} is not in HEAD): pull, then run again`);
      return branch;
    }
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
  return branch;
}

const currentNative = readJson('native-version.json');
if (rebuild > 0 && (type !== 'store' || next !== pkg.version || next !== currentNative.version))
  die('--rebuild requires the current web and native store version');
const tagName = rebuild > 0 ? `v${next}-r${rebuild}` : `v${next}`; // same-version rebuilds get their own tag; the marketing version is unchanged, the build number rises
if (tagGit('tag', '-l', tagName)) die(`tag ${tagName} already exists`);
const tags = tagGit('tag', '--list', 'v*').split('\n').filter(isRelease);
const latestTagged = Math.max(0, ...tags.map(t => buildNumber(t.slice(1).replace(/-r\d+$/, ''))));
const versionFloor = Math.max(buildNumber(pkg.version), buildNumber(currentNative.version), latestTagged);
const nextVersion = buildNumber(next);
if (nextVersion < versionFloor || (nextVersion === versionFloor && tags.length && rebuild === 0))
  die(`version ${next} must be newer than the current and tagged releases`);
const info = t => {
  const m = tagGit('tag', '-l', '--format=%(contents)', t);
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
const message = `Release ${tagName}\n\ntype: ${type}\nbuild: ${nv.build}\nnative: ${nv.version}\nfingerprint: ${fp}`;
if (dry) {
  console.log('release: dry run, nothing written');
  process.exit(0);
}
const plan = { tag: tagName, type, from: pkg.version, version: next, rebuild, native: nv, fingerprint: fp, message };
if (planFile) {
  writeFileSync(planFile, JSON.stringify(plan, null, 2) + '\n');
  console.log(`release: plan written to ${planFile}`);
  process.exit(0);
}

// ── bump, verify, commit, tag ────────────────────────────────────────────────
try {
  applyRelease(plan);
} catch (e) {
  die(e.message);
}
const problems = verifyRelease(plan); // the versions again, and the native fingerprint unchanged by the bump
if (problems.length) die(problems.join('\n'));
sh('npm', ['run', 'build'], { inherit: true });
if (!existsSync('dist/index.html')) die('build produced no dist/index.html');
// Stage only tracked files: the preflight lets untracked files through, and they must not ride along in the release commit.
git('add', '-u');
git('commit', '--allow-empty', '-m', `Release ${tagName} (${type})`); // the first release changes nothing tracked; the tag still lands on a release commit
git('tag', '-a', tagName, '-m', message);
console.log(`release: committed and tagged ${tagName}. Push with:\n  git push origin ${branch} ${tagName}`);
if (type === 'store') console.log('Then: npm run build && npx cap sync, and archive iOS / run ./gradlew bundleRelease from this tag.');
else console.log('Then publish the bundle with: npm run ota:publish -- --channel beta');
