import { afterEach, describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  rollBucket,
  isCheckDue,
  cmpVersion,
  isManifest,
  shouldUpdate,
  verifyManifest,
  otaVerdict,
  requiredNative,
  pendingNativeUpdate,
  storeUpdateLink,
} from '../src/ota';
import { manifestPayload, platformPayload } from '../src/ota-payload.mjs';
import { OTA_BASE } from '../src/config';

const good = { version: '1.0.1', url: `${OTA_BASE}/production/1.0.1.zip`, sha256: 'a'.repeat(64), signature: 'b'.repeat(128) };
describe('ota decisions', () => {
  it('compares versions', () => {
    expect(cmpVersion('1.0.1', '1.0.0')).toBe(1);
    expect(cmpVersion('1.10.0', '1.9.9')).toBe(1);
    expect(cmpVersion('1.0.0', '1.0.0')).toBe(0);
    expect(cmpVersion('1.0.0-x', '2.0.0')).toBe(0);
  });
  it('only accepts well-formed manifests from our own origin', () => {
    expect(isManifest(good)).toBe(true);
    expect(isManifest({ ...good, url: 'https://evil.example/x.zip' })).toBe(false);
    expect(isManifest({ ...good, sha256: 'xyz' })).toBe(false);
    expect(isManifest({ ...good, version: 'latest' })).toBe(false);
    expect(isManifest(null)).toBe(false);
  });
  it('refuses a native-version requirement it cannot read, instead of reading it as none', () => {
    expect(isManifest({ ...good, minNativeVersion: '1.2.0' })).toBe(true);
    expect(isManifest({ ...good, minNativeVersion: '1.2' })).toBe(false);
    expect(isManifest({ ...good, minNativeVersion: '1.2.0-beta' })).toBe(false);
    expect(isManifest({ ...good, minNativeVersion: '' })).toBe(false);
    expect(isManifest({ ...good, minNativeVersion: 120 })).toBe(false);
  });
  it('updates only to a newer version the native build can run', () => {
    const ctx = { webVersion: '1.0.0', nativeVersion: '1.0.0', roll: 5 };
    expect(shouldUpdate(good, ctx)).toBe(true);
    expect(shouldUpdate(good, { ...ctx, webVersion: '1.0.1' })).toBe(false);
    expect(shouldUpdate({ ...good, minNativeVersion: '1.1.0' }, ctx)).toBe(false);
    expect(shouldUpdate({ ...good, minNativeVersion: '1.0.0' }, ctx)).toBe(true);
  });
  it('says why a bundle is not taken', () => {
    const ctx = { webVersion: '1.0.0', nativeVersion: '1.0.0', roll: 5 };
    expect(otaVerdict(good, ctx)).toBe('take');
    expect(otaVerdict(good, { ...ctx, webVersion: '9.0.0' })).toBe('not-newer');
    expect(otaVerdict({ ...good, minNativeVersion: '1.1.0' }, ctx)).toBe('needs-native');
    expect(otaVerdict({ ...good, minNativeVersion: '1.1.0', rolloutPercent: 5 }, ctx)).toBe('outside-rollout');
  });
  it("reads the shipped binaries' version (native-version.json: Android versionName, iOS MARKETING_VERSION) as a plain version", () => {
    const nv = JSON.parse(readFileSync(new URL('../native-version.json', import.meta.url), 'utf8')) as { version: string };
    const m = { ...good, minNativeVersion: nv.version }; // what scripts/ota-publish.mjs writes
    expect(isManifest(m)).toBe(true);
    expect(otaVerdict(m, { webVersion: '1.0.0', nativeVersion: nv.version, roll: 5 })).toBe('take');
  });
  it('holds a bundle back from a binary whose version cannot be read', () => {
    const ctx = { webVersion: '1.0.0', roll: 5 };
    expect(otaVerdict({ ...good, minNativeVersion: '1.0.0' }, { ...ctx, nativeVersion: '' })).toBe('needs-native');
    expect(otaVerdict({ ...good, minNativeVersion: '1.0.0' }, { ...ctx, nativeVersion: '1.0' })).toBe('needs-native');
    expect(otaVerdict(good, { ...ctx, nativeVersion: '' })).toBe('take'); // no requirement, nothing to meet
  });
  it('keeps a native-update record only while the binary is older than it needs', () => {
    const raw = JSON.stringify({ bundle: '1.2.0', minNative: '1.2.0' });
    expect(pendingNativeUpdate(raw, '1.1.9')).toEqual({ bundle: '1.2.0', minNative: '1.2.0' });
    expect(pendingNativeUpdate(raw, '1.2.0')).toBeNull();
    expect(pendingNativeUpdate(raw, null)).toBeNull();
    expect(pendingNativeUpdate('', '1.0.0')).toBeNull();
    expect(pendingNativeUpdate('{not json', '1.0.0')).toBeNull();
    expect(pendingNativeUpdate('{"bundle":1}', '1.0.0')).toBeNull();
  });
  it('honours the rollout slice', () => {
    const ctx = { webVersion: '1.0.0', nativeVersion: '1.0.0' };
    expect(shouldUpdate({ ...good, rolloutPercent: 10 }, { ...ctx, roll: 9 })).toBe(true);
    expect(shouldUpdate({ ...good, rolloutPercent: 10 }, { ...ctx, roll: 10 })).toBe(false);
  });
  it('verifies manifest signatures', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
    const unsigned = { ...good, minNativeVersion: '1.0.0' };
    const signed = { ...unsigned, signature: sign(null, Buffer.from(manifestPayload(unsigned)), privateKey).toString('hex') };
    expect(await verifyManifest(signed, pub)).toBe(true);
    expect(await verifyManifest({ ...signed, url: `${OTA_BASE}/bundles/9.9.9.zip` }, pub)).toBe(false); // any signed field changed
    expect(await verifyManifest({ ...signed, rolloutPercent: 100 }, pub)).toBe(false);
    expect(await verifyManifest({ ...signed, signature: 'zz' }, pub)).toBe(false);
    expect(await verifyManifest(signed, 'a'.repeat(64))).toBe(false); // another key
  });
  it('checks for updates at most every 6 hours', () => {
    const t = 1_000_000_000_000;
    expect(isCheckDue(0, t)).toBe(true);
    expect(isCheckDue(NaN, t)).toBe(true);
    expect(isCheckDue(t, t + 3600_000)).toBe(false);
    expect(isCheckDue(t, t + 6 * 3600_000)).toBe(true);
    expect(isCheckDue(t + 1000, t)).toBe(true); // clock went backwards: check rather than stall forever
  });
  it('gives a fresh install a random persisted rollout bucket, not zero', () => {
    let saved: string | null = null;
    expect(
      rollBucket(
        () => saved,
        v => {
          saved = v;
        },
        () => 0.575,
      ),
    ).toBe(57);
    expect(saved).toBe('57');
    expect(
      rollBucket(
        () => saved,
        () => {
          throw new Error('must not rewrite');
        },
        () => 0.01,
      ),
    ).toBe(57); // stable once stored
    for (const bad of ['', '  ', 'abc', '-1', '100', '3.5']) {
      saved = bad;
      expect(
        rollBucket(
          () => saved,
          v => {
            saved = v;
          },
          () => 0.425,
        ),
      ).toBe(42);
      expect(saved).toBe('42');
    }
    expect(
      rollBucket(
        () => null,
        () => {},
        () => 0.999999,
      ),
    ).toBe(99);
    // the rollout gate: a 10% slice must not take a fresh install by default
    const fresh = rollBucket(
      () => null,
      () => {},
      () => 0.5,
    );
    expect(shouldUpdate({ ...good, rolloutPercent: 10 }, { webVersion: '1.0.0', nativeVersion: '1.0.0', roll: fresh })).toBe(false);
  });
});

describe('storeUpdateLink', () => {
  it("links each platform's store page, the App Store without a country (Apple picks the person's storefront)", () => {
    expect(storeUpdateLink('ios')).toEqual({ store: 'ios', href: 'https://apps.apple.com/app/id6838646580' });
    expect(storeUpdateLink('android')).toEqual({
      store: 'android',
      href: 'https://play.google.com/store/apps/details?id=org.hinoka.tpbus',
    });
  });
});

describe('per-platform native requirement', () => {
  const ctx = { webVersion: '1.0.0', roll: 0 };
  const m = { ...good, minNativeVersion: '1.3.0', minNativeByPlatform: { android: '1.0.0' }, platformSignature: 'c'.repeat(128) };
  it('uses the platform entry, falling back to the common minimum', () => {
    expect(requiredNative(m, 'android')).toBe('1.0.0');
    expect(requiredNative(m, 'ios')).toBe('1.3.0');
    expect(requiredNative(m)).toBe('1.3.0');
    expect(requiredNative({ ...good }, 'ios')).toBeUndefined();
  });
  it('lets Android take a bundle iOS must wait for', () => {
    const c = { ...ctx, nativeVersion: '1.1.0' };
    expect(otaVerdict(m, { ...c, platform: 'android' })).toBe('take');
    expect(otaVerdict(m, { ...c, platform: 'ios' })).toBe('needs-native');
    expect(otaVerdict(m, c)).toBe('needs-native');
  });
  it('is unchanged for a manifest without the map', () => {
    const old = { ...good, minNativeVersion: '1.1.0' };
    expect(otaVerdict(old, { ...ctx, nativeVersion: '1.0.0', platform: 'android' })).toBe('needs-native');
  });
  it('accepts only a well-formed, signed-looking map', () => {
    expect(isManifest(m)).toBe(true);
    expect(isManifest({ ...m, platformSignature: undefined })).toBe(false);
    expect(isManifest({ ...m, minNativeByPlatform: {} })).toBe(false);
    expect(isManifest({ ...m, minNativeByPlatform: { web: '1.0.0' } })).toBe(false);
    expect(isManifest({ ...m, minNativeByPlatform: { android: '1.0' } })).toBe(false);
    expect(isManifest({ ...m, minNativeByPlatform: [] })).toBe(false);
  });
  it('signs the map separately, so an old app still verifies the v1 signature', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
    const base = { ...good, minNativeVersion: '1.3.0', minNativeByPlatform: { android: '1.0.0' } };
    const hex = (p: string) => sign(null, Buffer.from(p), privateKey).toString('hex');
    const signed = { ...base, signature: hex(manifestPayload(base)), platformSignature: hex(platformPayload(base)) };
    expect(await verifyManifest(signed, pub)).toBe(true);
    // what a pre-map app checks: the v1 payload over the fields it knows
    expect(
      await verifyManifest(
        { version: signed.version, url: signed.url, sha256: signed.sha256, minNativeVersion: '1.3.0', signature: signed.signature },
        pub,
      ),
    ).toBe(true);
    expect(await verifyManifest({ ...signed, minNativeByPlatform: { android: '0.0.1' } }, pub)).toBe(false); // map tampered
    expect(await verifyManifest({ ...signed, minNativeByPlatform: { android: '1.0.0', ios: '1.0.0' } }, pub)).toBe(false);
    expect(await verifyManifest({ ...signed, platformSignature: 'c'.repeat(128) }, pub)).toBe(false);
  });
});

// The signature code is a chunk of its own, loaded with the first manifest to check: one that cannot load must never pass a bundle.
describe('the signature code failing to load', () => {
  afterEach(() => {
    vi.doUnmock('@noble/ed25519');
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it('takes no bundle, and says so', async () => {
    vi.resetModules();
    vi.doMock('@noble/ed25519', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ota = await import('../src/ota');
    const manifest = { ...good, version: '99.0.0' };
    await expect(ota.verifyManifest(manifest, 'c'.repeat(64))).rejects.toThrow();
    const fetched = vi.fn(async () => ({ ok: true, json: async () => manifest }));
    vi.stubGlobal('fetch', fetched);
    const updater = {
      notifyAppReady: vi.fn(async () => {}),
      getBuiltinVersion: vi.fn(async () => ({ version: '1.0.0' })),
      download: vi.fn(async () => ({ id: 'x' })),
      next: vi.fn(async () => {}),
    };
    await ota.otaAppReady('1.0.0', { platform: 'ios', updater: async () => updater, enabled: true, publicKey: 'c'.repeat(64) });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(updater.notifyAppReady).toHaveBeenCalledTimes(1);
    expect(updater.download).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[tpbus] ota:', expect.any(String));
  });
});
