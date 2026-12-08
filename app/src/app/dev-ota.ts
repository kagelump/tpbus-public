/**
 * `?ota-native=<ios|android>:<x.y.z>&ota-key=<hex>` (dev and test builds only, `__FIXTURES__`): the OTA check runs in the browser as
 * on a device with that platform and native version, against a stand-in for the updater plugin, so a browser flow can drive it
 * (e2e/ota-hold-back.mjs). The manifest is fetched from `OTA_BASE` as on a device, and must be signed with the key whose public half
 * `ota-key` gives (the flow's own key: a store, OTA or web build never reads it). The stand-in's `download` fetches the bundle URL, so
 * a flow sees a bundle taken as a request; `next` stages nothing.
 */
import type { OtaRuntime, OtaUpdater } from '../ota';

export interface DevOta {
  platform: 'ios' | 'android';
  nativeVersion: string;
  runtime: OtaRuntime;
}

export function devOta(q: URLSearchParams): DevOta | null {
  const m = /^(ios|android):(\d+\.\d+\.\d+)$/.exec(q.get('ota-native') ?? '');
  const publicKey = q.get('ota-key') ?? '';
  if (!m || !/^[0-9a-f]{64}$/i.test(publicKey)) return null;
  const nativeVersion = m[2]!;
  const updater: OtaUpdater = {
    notifyAppReady: async () => ({}),
    getBuiltinVersion: async () => ({ version: nativeVersion }),
    download: async ({ url, version }) => {
      await fetch(url, { cache: 'no-store' });
      return { id: version };
    },
    next: async () => ({}),
  };
  return { platform: m[1] as 'ios' | 'android', nativeVersion, runtime: { updater: async () => updater, enabled: true, publicKey } };
}
