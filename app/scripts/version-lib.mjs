// Version arithmetic and file sync shared by release.mjs and the tests. No git except nativeFingerprint()'s file list; the only writes
// are writeNativeVersion() and applyRelease().
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
/** "M.m.p" (+ rebuild counter r, default 0) → M*1_000_000 + m*10_000 + p*100 + r. Monotonic, deterministic, far below Play's 2.1e9 cap and Apple's integer build-number limits. */
export function buildNumber(version, rebuild = 0) {
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`not a plain x.y.z version: ${version}`);
  const [M, mi, p] = m.slice(1).map(Number);
  if (M > 2000 || mi > 99 || p > 99 || rebuild < 0 || rebuild > 99)
    throw new Error(`version out of range for the build-number scheme: ${version} r${rebuild}`);
  return M * 1_000_000 + mi * 10_000 + p * 100 + rebuild;
}
export function bump(version, kind) {
  if (SEMVER.test(kind)) return kind;
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`not a plain x.y.z version: ${version}`);
  let [M, mi, p] = m.slice(1).map(Number);
  if (kind === 'major') {
    M++;
    mi = 0;
    p = 0;
  } else if (kind === 'minor') {
    mi++;
    p = 0;
  } else if (kind === 'patch') p++;
  else throw new Error(`unknown bump "${kind}" (use patch, minor, major or x.y.z)`);
  return `${M}.${mi}.${p}`;
}

const PBX = 'ios/App/App.xcodeproj/project.pbxproj';
/** Rewrites iOS MARKETING_VERSION / CURRENT_PROJECT_VERSION to match native-version.json. Returns the new text (caller writes). */
export function applyIosVersion(pbx, { version, build }) {
  return pbx
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`);
}
export function readIosVersions(pbx) {
  const all = re => [...new Set([...pbx.matchAll(re)].map(m => m[1].trim()))];
  return { marketing: all(/MARKETING_VERSION = ([^;]+);/g), build: all(/CURRENT_PROJECT_VERSION = ([^;]+);/g) };
}
export const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
export function writeNativeVersion(version, rebuild = 0, root = '.') {
  const nv = { version, build: buildNumber(version, rebuild) };
  writeFileSync(`${root}/native-version.json`, JSON.stringify(nv, null, 2) + '\n');
  writeFileSync(`${root}/${PBX}`, applyIosVersion(readFileSync(`${root}/${PBX}`, 'utf8'), nv));
  return nv;
}
/** The files a release bump writes, relative to the app folder. */
export const RELEASE_FILES = ['package.json', 'package-lock.json', 'native-version.json', PBX];
const readOrNull = f => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};
/** Where package.json, its lockfile, native-version.json and the iOS project disagree in the app folder at `root` (`--check`). */
export function versionProblems(root = '.') {
  const pkg = readJson(`${root}/package.json`),
    nv = readJson(`${root}/native-version.json`),
    ios = readIosVersions(readFileSync(`${root}/${PBX}`, 'utf8')),
    problems = [];
  if (existsSync(`${root}/package-lock.json`)) {
    const lock = readJson(`${root}/package-lock.json`);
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
/**
 * What is wrong with the app folder at `root` after a release `plan` (release.mjs --plan) was applied: the versions are not the plan's,
 * the version files disagree, or (unless `fingerprint: false`) the native fingerprint is not the plan's. The fingerprint is only
 * meaningful in the tree the plan was made from, so a caller that applies a plan elsewhere checks it there. Empty when all is well.
 */
export function verifyRelease(plan, root = '.', { fingerprint = true } = {}) {
  const problems = versionProblems(root).filter(p => plan.type === 'store' || !p.startsWith('package.json'));
  const pkg = readJson(`${root}/package.json`);
  if (pkg.version !== plan.version) problems.push(`package.json is ${pkg.version}, not the planned ${plan.version}`);
  const nv = readJson(`${root}/native-version.json`);
  if (plan.native && (nv.version !== plan.native.version || nv.build !== plan.native.build))
    problems.push(`native-version.json is ${nv.version}/${nv.build}, not the planned ${plan.native.version}/${plan.native.build}`);
  if (fingerprint) {
    const fp = nativeFingerprint(root);
    if (fp !== plan.fingerprint) problems.push(`native fingerprint ${fp} is not the planned ${plan.fingerprint}`);
  }
  return problems;
}
/**
 * Writes a release's version bump into the app folder at `root`: package.json and its lockfile move to `version`, and a store release
 * also moves native-version.json and the iOS project (with the rebuild counter). Refuses a folder whose package.json is at neither
 * `from` nor `version` (a plan made from another state). Then checks the versions (verifyRelease without the fingerprint, which the
 * caller checks in the plan's own tree) and throws on a problem. Returns the files it changed, relative to `root`.
 */
export function applyRelease(plan, root = '.') {
  const { version, type, rebuild = 0, from } = plan;
  const changed = [];
  const pkg = readJson(`${root}/package.json`);
  if (pkg.version !== from && pkg.version !== version)
    throw new Error(`${root}/package.json is at ${pkg.version}, but the release plan goes from ${from} to ${version}`);
  if (pkg.version !== version) {
    pkg.version = version;
    writeFileSync(`${root}/package.json`, JSON.stringify(pkg, null, 2) + '\n');
    changed.push('package.json');
    if (existsSync(`${root}/package-lock.json`)) {
      const l = readJson(`${root}/package-lock.json`);
      l.version = version;
      if (l.packages?.['']) l.packages[''].version = version;
      writeFileSync(`${root}/package-lock.json`, JSON.stringify(l, null, 2) + '\n');
      changed.push('package-lock.json');
    }
  }
  if (type === 'store') {
    const files = [`${root}/native-version.json`, `${root}/${PBX}`];
    const before = files.map(readOrNull); // a missing native-version.json counts as changed
    writeNativeVersion(version, rebuild, root);
    const after = files.map(readOrNull);
    if (before[0] !== after[0]) changed.push('native-version.json');
    if (before[1] !== after[1]) changed.push(PBX);
  }
  const problems = verifyRelease(plan, root, { fingerprint: false });
  if (problems.length) throw new Error(`after the bump: ${problems.join('; ')}`);
  return changed;
}
/** Generated or synced output that is not native source: dependency checkouts, build products, and the copy of the web bundle `cap sync` drops into each platform. */
const GENERATED =
  /^(ios\/App\/Pods\/|ios\/App\/build\/|ios\/App\/App\/public\/|android\/(\.gradle\/|build\/|app\/build\/|app\/src\/main\/assets\/public\/))|(^|\/)\.DS_Store$/;
/** Resolved versions of the native-facing packages from the lockfile, so a transitive or re-resolved plugin change is seen even when package.json ranges are unchanged. */
export function nativeLockEntries(lock) {
  const out = {};
  for (const [k, v] of Object.entries(lock?.packages ?? {}))
    if (/(^|\/)node_modules\/@(capacitor|capgo|capawesome[^/]*)\//.test(k)) out[k] = [v.version, v.resolved, v.integrity];
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
/** Everything that makes two native binaries differ: Capacitor/plugin package versions (manifest ranges and the resolved lockfile entries), capacitor.config, and every tracked file of the android/, ios/ and shared native/ projects including icons and splash images (minus generated output and the version lines this script owns). */
export function nativeFingerprint(root = '.') {
  const pkg = readJson(`${root}/package.json`);
  const deps = Object.fromEntries(
    Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
      .filter(([k]) => /^@(capacitor|capgo|capawesome)/.test(k))
      .sort(),
  );
  let lock = null;
  try {
    lock = readJson(`${root}/package-lock.json`);
  } catch {
    /* no lockfile */
  }
  const files = execFileSync('git', ['ls-files', '-z', '--', 'android', 'ios', 'native', 'capacitor.config.json'], { cwd: root })
    .toString()
    .split('\0')
    .filter(f => f && !GENERATED.test(f));
  const h = createHash('sha256');
  h.update(JSON.stringify(deps));
  h.update(JSON.stringify(nativeLockEntries(lock)));
  for (const f of files) {
    let s = readFileSync(`${root}/${f}`);
    if (f === PBX) s = Buffer.from(s.toString().replace(/MARKETING_VERSION = [^;]+;|CURRENT_PROJECT_VERSION = [^;]+;/g, ''));
    h.update(f);
    h.update(s);
  }
  return h.digest('hex').slice(0, 16);
}
