// The OTA check on the dev and test builds' stand-in device (app/dev-ota.ts), as the ota-hold-back browser flow drives it: a signed
// manifest that needs a newer binary is held back (the bundle is never fetched) and remembered for the update note; one this binary
// can run is fetched. The production path (the updater plugin) is the same otaAppReady with the plugin as its updater.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { devOta } from '../src/app/dev-ota';
import { otaAppReady, nativeUpdateToShow, nativeVersion, type OtaRuntime } from '../src/ota';
import { manifestPayload } from '../src/ota-payload.mjs';
import { OTA_BASE } from '../src/config';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keyHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const signed = (m: { version: string; url: string; sha256: string; minNativeVersion?: string }) => ({
  ...m,
  signature: sign(null, Buffer.from(manifestPayload(m)), privateKey).toString('hex'),
});
const manifest = (minNativeVersion?: string) =>
  signed({
    version: '9.0.0',
    url: `${OTA_BASE}/bundles/9.0.0.zip`,
    sha256: 'a'.repeat(64),
    ...(minNativeVersion ? { minNativeVersion } : {}),
  });
const q = (s: string) => new URLSearchParams(s);

let storage: Map<string, string>;
let fetched: string[];
let body: unknown;
beforeEach(() => {
  storage = new Map([['ota.roll', '5']]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
  });
  fetched = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      return { ok: true, json: async () => body };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('devOta', () => {
  it('needs a platform, a plain native version and a key', async () => {
    expect(devOta(q(''))).toBeNull();
    expect(devOta(q(`ota-native=ios:1.1.0`))).toBeNull();
    expect(devOta(q(`ota-native=web:1.1.0&ota-key=${keyHex}`))).toBeNull();
    expect(devOta(q(`ota-native=ios:1.1&ota-key=${keyHex}`))).toBeNull();
    expect(devOta(q(`ota-native=ios:1.1.0&ota-key=xyz`))).toBeNull();
    const dev = devOta(q(`ota-native=android:1.1.0&ota-key=${keyHex}`));
    expect(dev).toMatchObject({ platform: 'android', enabled: true, publicKey: keyHex });
    expect(await nativeVersion(dev?.updater)).toBe('1.1.0');
    expect(await nativeVersion(null)).toBeNull(); // the web: no binary
    await otaAppReady('1.0.0', null); // nor a check
    expect(fetched).toEqual([]);
  });

  it('holds back a bundle that needs a newer binary, and remembers it for the update note', async () => {
    const dev = devOta(q(`ota-native=ios:1.1.0&ota-key=${keyHex}`))!;
    body = manifest('1.2.0');
    const told = vi.fn();
    await otaAppReady('1.0.0', dev, told);
    expect(fetched).toEqual([`${OTA_BASE}/production/manifest.json`]); // the manifest, never the bundle
    expect(told).toHaveBeenCalledOnce();
    expect(nativeUpdateToShow(await nativeVersion(dev.updater))).toEqual({ bundle: '9.0.0', minNative: '1.2.0' });
  });

  it('takes a bundle this binary can run', async () => {
    const dev = devOta(q(`ota-native=ios:1.2.0&ota-key=${keyHex}`))!;
    body = manifest('1.2.0');
    await otaAppReady('1.0.0', dev);
    expect(fetched).toEqual([`${OTA_BASE}/production/manifest.json`, `${OTA_BASE}/bundles/9.0.0.zip`]);
    expect(nativeUpdateToShow(await nativeVersion(dev.updater))).toBeNull();
  });

  it('refuses a manifest signed with another key', async () => {
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
    const dev = devOta(q(`ota-native=ios:1.1.0&ota-key=${other}`))!;
    body = manifest('1.2.0');
    const told = vi.fn();
    await otaAppReady('1.0.0', dev, told);
    expect(fetched).toHaveLength(1);
    expect(told).not.toHaveBeenCalled();
    expect(nativeUpdateToShow(await nativeVersion(dev.updater))).toBeNull();
  });

  it('reports a bundle held back because the binary version cannot be read, logs it and keeps no record', async () => {
    const dev = devOta(q(`ota-native=android:1.1.0&ota-key=${keyHex}`))!;
    const updater = await dev.updater();
    const report = vi.fn();
    const odd: OtaRuntime = {
      ...dev,
      report,
      updater: async () => ({ ...updater, getBuiltinVersion: async () => ({ version: '1.2' }) }),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    body = manifest('1.2.0');
    storage.set('ota.nativeUpdate', JSON.stringify({ bundle: '1.1.9', minNative: '1.1.5' })); // an earlier check's record
    await otaAppReady('1.0.0', odd);
    expect(fetched).toHaveLength(1); // held back
    expect(report).toHaveBeenCalledWith('native_version');
    expect(storage.get('ota.nativeUpdate') ?? '').toBe(''); // none kept, the earlier one dropped: no requirement compared with an unreadable version
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
