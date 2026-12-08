/**
 * `?ota-native=<ios|android>:<x.y.z>&ota-key=<hex>` (dev and test builds only, `__FIXTURES__`, and never on a device): the page runs
 * the OTA check as a device with that platform and native version, through a stand-in for the updater plugin, so a browser flow can
 * drive it (e2e/ota-hold-back.mjs). The manifest is fetched from `OTA_BASE` as on a device, and must be signed with the key whose public
 * half `ota-key` gives (the flow's own key: a store, OTA or web build never reads it). The stand-in's `download` fetches the bundle URL,
 * so a flow sees a bundle taken as a request; `next` stages nothing.
 */
import type { OtaRuntime, OtaUpdater } from '../ota';

export function devOta(q: URLSearchParams, report?: OtaRuntime['report']): OtaRuntime | null {
  const m = /^(ios|android):(\d+\.\d+\.\d+)$/.exec(q.get('ota-native') ?? '');
  const publicKey = q.get('ota-key') ?? '';
  if (!m || !/^[0-9a-f]{64}$/i.test(publicKey)) return null;
  const native = m[2]!;
  const updater: OtaUpdater = {
    notifyAppReady: async () => ({}),
    getBuiltinVersion: async () => ({ version: native }),
    download: async ({ url, version }) => {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`bundle download failed: ${res.status}`); // as the plugin's download fails
      return { id: version };
    },
    next: async () => ({}),
  };
  return { platform: m[1] as 'ios' | 'android', updater: async () => updater, enabled: true, publicKey, report };
}
