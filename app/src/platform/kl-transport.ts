// How the page reaches Keelung eBus (services/intercity KlTransport). The site sends no CORS headers, so a browser page cannot read it:
// the native app asks through the Capacitor HTTP plugin (in @capacitor/core: no config change, so it ships over the air), the dev server
// through its own proxy (vite.config.ts `/__kl`), and a web build not at all (it shows the timetable, and says so).
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { KlTransport } from '../services/intercity';
import { timeoutSignal } from './timeout-signal';

export const KL_ORIGIN = 'https://ebus.klcba.gov.tw';
/** One route direction's stop rows with their ETAs. */
export const KL_ETA_PATH = '/IMP/jsp/rwd_api/ajax_routeinfo_pathattr.jsp';
/** The dev server's proxy to KL_ORIGIN. */
export const KL_DEV_PROXY = '/__kl';
const TIMEOUT_MS = 10_000;

const form = (path: number) => ({ id: String(path), goback: '0', prj: 'kl' });

/** Through the native HTTP plugin (an app on a device, including one loading the dev server). */
const nativeTransport: KlTransport = {
  async fetchPath(path) {
    const r = await CapacitorHttp.post({
      url: KL_ORIGIN + KL_ETA_PATH,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: form(path),
      connectTimeout: TIMEOUT_MS,
      readTimeout: TIMEOUT_MS,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`Keelung eBus HTTP ${r.status}`);
    return { body: r.data, receivedAt: Date.now() };
  },
};

/** Through the dev server's proxy (a browser on `npm run dev`). */
const devProxyTransport: KlTransport = {
  async fetchPath(path) {
    const r = await fetch(KL_DEV_PROXY + KL_ETA_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form(path)).toString(),
      signal: timeoutSignal(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`Keelung eBus HTTP ${r.status}`);
    return { body: await r.text(), receivedAt: Date.now() };
  },
};

/** This platform's way to Keelung eBus, or null when it has none (a web build). */
export function liveKlTransport(): KlTransport | null {
  if (Capacitor.isNativePlatform()) return nativeTransport;
  if (import.meta.env.DEV) return devProxyTransport;
  return null;
}
