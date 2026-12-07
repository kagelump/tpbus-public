// Runs the real release script against a throwaway git repo that mimics the parts of app/ it touches.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error plain .mjs, no types
import { applyRelease, nativeFingerprint, nativeLockEntries, verifyRelease } from '../scripts/version-lib.mjs';

const RELEASE = resolve(__dirname, '../scripts/release.mjs');
let dir = '';
const sh = (c: string, a: string[]) => execFileSync(c, a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (f: string, s: string | Buffer) => {
  mkdirSync(join(dir, f, '..'), { recursive: true });
  writeFileSync(join(dir, f), s);
};
const commit = (m: string) => {
  sh('git', ['add', '-A']);
  sh('git', ['commit', '-q', '-m', m]);
};
const release = (...a: string[]) => spawnSync('node', [RELEASE, ...a, '--skip-checks'], { cwd: dir, encoding: 'utf8' });
const PBX = 'ios/App/App.xcodeproj/project.pbxproj';
const pbx = (v: string, b: number) =>
  `MARKETING_VERSION = ${v};\nCURRENT_PROJECT_VERSION = ${b};\nMARKETING_VERSION = ${v};\nCURRENT_PROJECT_VERSION = ${b};\n`;
const lock = (geo: string, vite = '1.0.0') =>
  JSON.stringify({
    version: '1.0.0',
    packages: {
      '': { version: '1.0.0' },
      'node_modules/@capacitor/geolocation': { version: geo, resolved: `https://r/${geo}`, integrity: `sha-${geo}` },
      'node_modules/vite': { version: vite },
    },
  });
const tagMsg = (t: string) => sh('git', ['tag', '-l', '--format=%(contents)', t]);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tpbus-rel-'));
  sh('git', ['init', '-q', '-b', 'main']);
  sh('git', ['config', 'user.email', 't@t']);
  sh('git', ['config', 'user.name', 't']);
  write(
    'package.json',
    JSON.stringify(
      {
        name: 'x',
        version: '1.0.0',
        scripts: { build: `node -e "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/index.html','x')"` },
        dependencies: { '@capacitor/geolocation': '^8.0.0' },
      },
      null,
      2,
    ),
  );
  write('package-lock.json', lock('8.2.5'));
  write('native-version.json', JSON.stringify({ version: '1.0.0', build: 1000000 }));
  write(PBX, pbx('1.0.0', 1000000));
  write('ios/App/App/Assets.xcassets/Splash.png', Buffer.from([1, 2, 3]));
  write('.gitignore', 'dist/\n');
  commit('init');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Each test runs several git and node processes: up to ~4 s alone on Windows, past vitest's 5 s default under a full presubmit run.
describe('release script workflows', { timeout: 20_000 }, () => {
  it('cuts the very first release at the version already in package.json (nothing to commit)', () => {
    const r = release('1.0.0', '--store');
    expect(r.status, r.stderr).toBe(0);
    expect(sh('git', ['tag', '-l'])).toBe('v1.0.0');
    expect(tagMsg('v1.0.0')).toMatch(/type: store\nbuild: 1000000/);
    expect(sh('git', ['log', '-1', '--format=%s'])).toBe('Release v1.0.0 (store)');
  });
  it('leaves untracked files out of the release commit', () => {
    write('scratch/notes.json', '{}');
    write('profile.json', '{}');
    const r = release('patch', '--store');
    expect(r.status, r.stderr).toBe(0);
    const files = sh('git', ['show', '--name-only', '--format=', 'HEAD']).split('\n');
    expect(files).toEqual(expect.arrayContaining(['package.json', 'native-version.json', PBX]));
    expect(files.filter(f => f.startsWith('scratch/') || f === 'profile.json')).toEqual([]);
    expect(sh('git', ['status', '--porcelain'])).toBe('?? profile.json\n?? scratch/');
  });
  it('re-uploads the same marketing version with a higher build number under its own tag', () => {
    expect(release('1.0.0', '--store').status).toBe(0);
    expect(release('1.0.0', '--store').status).not.toBe(0); // plain repeat is still refused
    const r = release('1.0.0', '--store', '--rebuild', '1');
    expect(r.status, r.stderr).toBe(0);
    expect(sh('git', ['tag', '-l', 'v1.0.0-r1'])).toBe('v1.0.0-r1');
    expect(tagMsg('v1.0.0-r1')).toMatch(/build: 1000001/);
    expect(JSON.parse(readFileSync(join(dir, 'native-version.json'), 'utf8'))).toEqual({ version: '1.0.0', build: 1000001 });
    expect(readFileSync(join(dir, PBX), 'utf8')).toContain('CURRENT_PROJECT_VERSION = 1000001;');
    expect(release('1.0.0', '--store', '--rebuild', '1').status).not.toBe(0); // same tag/build again
    expect(release('patch', '--store', '--rebuild', '1').status).not.toBe(0); // a rebuild never changes the version
  });
  it('compares against the highest store build, so a rebuild tag cannot be undercut', () => {
    expect(release('1.0.0', '--store').status).toBe(0);
    expect(release('1.0.0', '--store', '--rebuild', '2').status).toBe(0);
    const r = release('1.0.1', '--store');
    expect(r.status, r.stderr).toBe(0); // 1000100 > 1000002
    expect(tagMsg('v1.0.1')).toMatch(/build: 1000100/);
  });
  it('rejects an untagged OTA or store downgrade after a version was skipped', () => {
    const first = release('1.0.2', '--store');
    expect(first.status, first.stderr).toBe(0);
    for (const mode of ['--ota', '--store']) {
      const r = release('1.0.1', mode, '--dry-run');
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('must be newer');
    }
  });
  it('refreshes upstream tags before evaluating a release from a clone without tags', () => {
    sh('git', ['tag', '-a', 'v1.0.2', '-m', 'type: store\nbuild: 1000200']);
    sh('git', ['clone', '-q', '--no-tags', dir, 'clone']);
    const clone = join(dir, 'clone');
    const run = (...a: string[]) =>
      spawnSync('node', [RELEASE, 'patch', '--store', '--skip-checks', ...a], { cwd: clone, encoding: 'utf8' });
    // a dry run fetches nothing: it names the tags this clone lacks
    const dry = run('--dry-run');
    expect(dry.status).not.toBe(0);
    expect(dry.stderr).toContain('lacks (v1.0.2)');
    expect(execFileSync('git', ['tag', '-l'], { cwd: clone, encoding: 'utf8' })).toBe('');
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('must be newer');
  });
  it('a dry run asks the remote, so it sees a stale clone without fetching, and ignores v* tags that are not releases', () => {
    sh('git', ['clone', '-q', dir, 'clone']);
    const clone = join(dir, 'clone');
    const cl = (a: string[]) => execFileSync('git', a, { cwd: clone, encoding: 'utf8' }).trim();
    cl(['config', 'user.email', 't@t']);
    cl(['config', 'user.name', 't']);
    const run = () => spawnSync('node', [RELEASE, 'patch', '--store', '--skip-checks', '--dry-run'], { cwd: clone, encoding: 'utf8' });
    sh('git', ['tag', 'vnext-experiment']);
    const ok = run();
    expect(ok.status, ok.stderr).toBe(0);
    write('notes.txt', 'upstream moved');
    commit('upstream moves');
    const before = cl(['for-each-ref']);
    const behind = run();
    expect(behind.status).not.toBe(0);
    expect(behind.stderr).toContain('behind origin main');
    expect(cl(['for-each-ref'])).toBe(before);
  });
  it('wants a value after --plan, --tag-repo and --rebuild, and never falls through to a release', () => {
    for (const a of [['--plan'], ['--plan', '--dry-run'], ['--tag-repo'], ['--rebuild'], ['--rebuild', '--dry-run']]) {
      const r = release('patch', '--store', ...a);
      expect(r.status, a.join(' ')).not.toBe(0);
      expect(r.stderr).toContain(`${a[0]} needs a value`);
    }
    for (const n of ['-1', '1.5', 'x', '100']) expect(release('1.0.0', '--store', '--rebuild', n).stderr).toContain('--rebuild must be');
    expect(sh('git', ['tag', '-l'])).toBe('');
    expect(sh('git', ['log', '--format=%s'])).toBe('init');
  });
  it('a dry run writes nothing', () => {
    expect(release('1.0.0', '--store').status).toBe(0);
    const state = () => [
      sh('git', ['for-each-ref']),
      sh('git', ['status', '--porcelain', '--ignored']),
      readFileSync(join(dir, PBX), 'utf8'),
    ];
    const before = state();
    for (const a of [
      ['patch', '--store'],
      ['patch', '--ota'],
      ['2.0.0', '--store'],
    ]) {
      const r = release(...a, '--dry-run');
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('dry run, nothing written');
    }
    expect(state()).toEqual(before);
  });
  it('checks both root lockfile versions against package.json', () => {
    const first = release('1.0.2', '--store');
    expect(first.status, first.stderr).toBe(0);
    const filename = join(dir, 'package-lock.json');
    const changed = JSON.parse(readFileSync(filename, 'utf8'));
    changed.packages[''].version = '1.0.1';
    writeFileSync(filename, JSON.stringify(changed));
    const result = release('--check');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('package-lock.json version');
  });
  it('refuses OTA after any native change, including an icon/splash image or a re-resolved plugin', () => {
    expect(release('1.0.0', '--store').status).toBe(0);
    let r = release('patch', '--ota');
    expect(r.status, r.stderr).toBe(0); // web-only: fine
    write('ios/App/App/Assets.xcassets/Splash.png', Buffer.from([9, 9, 9]));
    commit('new splash');
    r = release('patch', '--ota');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('needs a store release');
    sh('git', ['checkout', '-q', 'HEAD~1', '--', 'ios']);
    commit('revert splash');
    write('package-lock.json', lock('8.2.6'));
    commit('bump plugin in lockfile only');
    r = release('patch', '--ota');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('needs a store release');
  });
});

// A checkout whose release tags live in another repository (its maintainers build it with files of their own laid over it): the script
// reads the tags there, plans, and leaves bumping, committing and tagging to the caller.
describe('release plans for another tag repository', { timeout: 20_000 }, () => {
  let tagDir = '';
  const tg = (a: string[]) => execFileSync('git', a, { cwd: tagDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  beforeEach(() => {
    tagDir = mkdtempSync(join(tmpdir(), 'tpbus-tags-'));
    tg(['init', '-q', '-b', 'main']);
    tg(['config', 'user.email', 't@t']);
    tg(['config', 'user.name', 't']);
    tg(['commit', '-q', '--allow-empty', '-m', 'init']);
  });
  afterEach(() => rmSync(tagDir, { recursive: true, force: true }));
  const plan = (...a: string[]) => {
    const file = join(tagDir, 'plan.json');
    const r = release(...a, '--tag-repo', tagDir, '--plan', file);
    return { r, plan: r.status === 0 ? JSON.parse(readFileSync(file, 'utf8')) : null };
  };
  const untouched = () => {
    expect(sh('git', ['status', '--porcelain'])).toBe('');
    expect(sh('git', ['tag', '-l'])).toBe('');
    expect(sh('git', ['log', '--format=%s'])).toBe('init');
  };

  it('plans from the tag repository and writes nothing in this checkout', () => {
    write('scratch.txt', 'untracked'); // this checkout's own state is the caller's business
    sh('git', ['switch', '-q', '-c', 'elsewhere']);
    const { r, plan: p } = plan('1.0.1', '--store');
    expect(r.status, r.stderr).toBe(0);
    expect(p).toMatchObject({ tag: 'v1.0.1', type: 'store', from: '1.0.0', version: '1.0.1', rebuild: 0 });
    expect(p.native).toEqual({ version: '1.0.1', build: 1000100 });
    expect(p.fingerprint).toBe(nativeFingerprint(dir));
    expect(p.message).toBe(`Release v1.0.1\n\ntype: store\nbuild: 1000100\nnative: 1.0.1\nfingerprint: ${p.fingerprint}`);
    sh('git', ['switch', '-q', 'main']);
    rmSync(join(dir, 'scratch.txt'));
    untouched();
  });
  it('reads the version floor and the last store fingerprint from the tag repository', () => {
    tg([
      'tag',
      '-a',
      'v1.0.4',
      '-m',
      `Release v1.0.4\n\ntype: store\nbuild: 1000400\nnative: 1.0.4\nfingerprint: ${nativeFingerprint(dir)}`,
    ]);
    expect(plan('1.0.3', '--store').r.stderr).toContain('must be newer');
    expect(plan('1.0.4', '--store').r.stderr).toContain('tag v1.0.4 already exists');
    const ota = plan('1.0.5', '--ota');
    expect(ota.r.status, ota.r.stderr).toBe(0);
    expect(ota.plan.native).toEqual({ version: '1.0.0', build: 1000000 }); // an OTA keeps the configured native version
    write('ios/App/App/Assets.xcassets/Splash.png', Buffer.from([4]));
    commit('new splash');
    expect(plan('1.0.5', '--ota').r.stderr).toContain('needs a store release');
  });
  it('still wants this checkout clean (tracked files)', () => {
    write('native-version.json', JSON.stringify({ version: '1.0.0', build: 1000000, x: 1 }));
    expect(plan('1.0.1', '--store').r.stderr).toContain('uncommitted changes');
    sh('git', ['add', '-A']);
    expect(plan('1.0.1', '--store').r.stderr).toContain('uncommitted changes'); // staged counts too
  });
  it('refuses to commit or tag for another repository, and a dry run there writes no plan', () => {
    const r = release('patch', '--store', '--tag-repo', tagDir);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('needs --plan or --dry-run');
    const file = join(tagDir, 'plan.json');
    const dry = release('patch', '--store', '--tag-repo', tagDir, '--plan', file, '--dry-run');
    expect(dry.status, dry.stderr).toBe(0);
    expect(() => readFileSync(file)).toThrow();
    untouched();
  });
  it('applies a plan with applyRelease to any app folder', () => {
    const { plan: p } = plan('1.0.1', '--store');
    expect(applyRelease(p, dir).sort()).toEqual([PBX, 'native-version.json', 'package-lock.json', 'package.json'].sort());
    expect(release('--check').status).toBe(0);
    expect(nativeFingerprint(dir)).toBe(p.fingerprint);
    expect(applyRelease(p, dir)).toEqual([]); // already applied
    expect(verifyRelease(p, dir)).toEqual([]);
    write('ios/App/App/Assets.xcassets/Splash.png', Buffer.from([5]));
    expect(verifyRelease(p, dir)).toEqual([expect.stringContaining('native fingerprint')]);
  });
  it('applyRelease refuses a folder at another version, and counts a missing native-version.json as changed', () => {
    const { plan: p } = plan('1.0.1', '--store');
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, version: '0.9.0' }));
    expect(() => applyRelease(p, dir)).toThrow(/at 0\.9\.0, but the release plan goes from 1\.0\.0 to 1\.0\.1/);
    sh('git', ['checkout', '--', 'package.json']);
    rmSync(join(dir, 'native-version.json'));
    expect(applyRelease(p, dir)).toContain('native-version.json');
    expect(verifyRelease(p, dir, { fingerprint: false })).toEqual([]);
  });
});

describe('native fingerprint', () => {
  const fp = () => nativeFingerprint(dir);
  it('changes with native assets and with resolved native dependencies', () => {
    const base = fp();
    write('ios/App/App/Assets.xcassets/Splash.png', Buffer.from([7]));
    expect(fp()).not.toBe(base);
    commit('a');
    const b2 = fp();
    write('package-lock.json', lock('8.2.6'));
    sh('git', ['add', '-A']);
    expect(fp()).not.toBe(b2);
  });
  it('includes shared native code outside either platform project', () => {
    const base = fp();
    write('native/ride-reminder/matcher.c', 'int matcher_version = 1;');
    commit('shared native source');
    const first = fp();
    expect(first).not.toBe(base);
    write('native/ride-reminder/matcher.c', 'int matcher_version = 2;');
    expect(fp()).not.toBe(first);
  });
  it('ignores web-only lockfile churn, the version lines, and synced web output', () => {
    const base = fp();
    write('package-lock.json', lock('8.2.5', '2.0.0'));
    expect(fp()).toBe(base);
    write(PBX, pbx('9.9.9', 9999999));
    expect(fp()).toBe(base);
    write('ios/App/App/public/index.html', 'synced');
    write('android/app/src/main/assets/public/index.html', 'synced');
    sh('git', ['add', '-A', '-f']);
    expect(fp()).toBe(base);
  });
  it('keeps only native-facing lock entries', () => {
    expect(Object.keys(nativeLockEntries(JSON.parse(lock('8.2.5'))))).toEqual(['node_modules/@capacitor/geolocation']);
  });
});
