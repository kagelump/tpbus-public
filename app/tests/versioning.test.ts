import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { buildNumber, bump, applyIosVersion, readIosVersions } from '../scripts/version-lib.mjs';

describe('release versioning', () => {
  it('derives a monotonic build number from semver', () => {
    expect(buildNumber('1.0.0')).toBe(1_000_000);
    expect(buildNumber('1.2.3')).toBe(1_020_300);
    expect(buildNumber('1.2.3', 2)).toBe(1_020_302);
    const seq = ['1.0.0', '1.0.1', '1.0.10', '1.1.0', '1.10.0', '2.0.0'].map(v => buildNumber(v));
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    expect(buildNumber('2000.99.99', 99)).toBeLessThan(2_100_000_000);
  });
  it('rejects versions the scheme cannot order', () => {
    expect(() => buildNumber('1.100.0')).toThrow();
    expect(() => buildNumber('1.0.0-beta')).toThrow();
    expect(() => buildNumber('1.0.0', 100)).toThrow();
  });
  it('bumps by kind or explicit version', () => {
    expect(bump('1.2.3', 'patch')).toBe('1.2.4');
    expect(bump('1.2.3', 'minor')).toBe('1.3.0');
    expect(bump('1.2.3', 'major')).toBe('2.0.0');
    expect(bump('1.2.3', '1.5.0')).toBe('1.5.0');
    expect(() => bump('1.2.3', 'bogus')).toThrow();
  });
  it('rewrites every iOS version setting', () => {
    const pbx = 'CURRENT_PROJECT_VERSION = 1;\n MARKETING_VERSION = 1.0;\n CURRENT_PROJECT_VERSION = 1;\n MARKETING_VERSION = 1.0;';
    const out = applyIosVersion(pbx, { version: '1.2.3', build: 1_020_300 });
    expect(readIosVersions(out)).toEqual({ marketing: ['1.2.3'], build: ['1020300'] });
  });
});
