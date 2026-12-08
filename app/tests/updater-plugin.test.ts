// The updater plugin as the device has it: a Capacitor plugin is a Proxy that answers every property, `then` too. The runtime must never
// resolve a promise with it (the promise would call a native `then` and never settle), so the check and nativeVersion still finish.
import { describe, it, expect, vi } from 'vitest';

const calls: string[] = [];
vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === 'getBuiltinVersion' ? async () => ({ version: '1.1.4' }) : (..._a: unknown[]) => void calls.push(String(prop)),
    },
  ),
}));

import { deviceOta, nativeVersion, otaAppReady } from '../src/ota';

describe('the updater plugin (a thenable Proxy)', () => {
  it('gives the native version and confirms startup without awaiting the plugin itself', async () => {
    const ota = deviceOta(true, 'android')!;
    const settle = <T>(p: Promise<T>) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('never settled')), 500))]);
    expect(await settle(nativeVersion(ota.updater))).toBe('1.1.4');
    vi.stubGlobal('localStorage', { getItem: () => String(Date.now()), setItem: () => {} }); // the check is not due: no fetch
    await settle(otaAppReady('1.1.4', ota));
    expect(calls).toContain('notifyAppReady');
    expect(calls).not.toContain('then');
    vi.unstubAllGlobals();
  });
});
