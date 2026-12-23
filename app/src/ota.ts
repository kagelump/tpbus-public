// OTA web-bundle updates via a self-hosted @capgo/capacitor-updater (manual mode: no Capgo cloud, no stats, no device id sent anywhere).
// Keep this file small: a bundle that breaks the updater cannot be rolled back by the updater. The decision logic is pure and unit-tested.
import { OTA_ENABLED, OTA_BASE, OTA_PUBLIC_KEY } from './config';
import { manifestPayload, platformPayload } from './ota-payload.mjs';
import { timeoutSignal } from './platform/timeout-signal';
import { APP_STORE_URL, PLAY_STORE_URL } from './store-links.mjs';
import type { ErrorCause } from './observability';

export { APP_STORE_URL, PLAY_STORE_URL };

export interface OtaManifest {
  version: string;
  url: string;
  sha256: string;
  signature: string;
  /** The native version every install needs, unless `minNativeByPlatform` names its platform. Old apps read only this one. */
  minNativeVersion?: string;
  /** Per-platform requirement, replacing `minNativeVersion` for that platform (e.g. Android runs the GL JS, so a native wire change need not hold it back). Signed by `platformSignature`. */
  minNativeByPlatform?: { ios?: string; android?: string };
  platformSignature?: string;
  rolloutPercent?: number;
}
export type OtaChannel = 'production' | 'beta';

/** A plain x.y.z version: the only form the manifest, the store binaries (native-version.json) and cmpVersion use. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
/** Compares plain x.y.z versions; anything else compares as 0 (never newer). */
export function cmpVersion(a: string, b: string): number {
  const p = (s: string) => VERSION.exec(s)?.slice(1).map(Number);
  const x = p(a),
    y = p(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}
export function isManifest(m: unknown): m is OtaManifest {
  const o = m as Record<string, unknown> | null;
  return (
    !!o &&
    typeof o.version === 'string' &&
    VERSION.test(o.version) &&
    typeof o.url === 'string' &&
    o.url.startsWith(`${OTA_BASE}/`) &&
    typeof o.sha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(o.sha256) &&
    typeof o.signature === 'string' &&
    /^[0-9a-f]{128}$/i.test(o.signature) &&
    // A requirement this app cannot read is not met: such a manifest is refused, never taken as needing nothing.
    (o.minNativeVersion === undefined || (typeof o.minNativeVersion === 'string' && VERSION.test(o.minNativeVersion))) &&
    (o.minNativeByPlatform === undefined || isPlatformMins(o.minNativeByPlatform, o.platformSignature))
  );
}
/** The per-platform map: only ios/android, each a plain x.y.z, with a platformSignature that is well-formed. */
function isPlatformMins(v: unknown, sig: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const e = Object.entries(v);
  return (
    e.length > 0 &&
    e.every(([k, x]) => (k === 'ios' || k === 'android') && typeof x === 'string' && VERSION.test(x)) &&
    typeof sig === 'string' &&
    /^[0-9a-f]{128}$/i.test(sig)
  );
}
/** The native version `platform` needs for this manifest: its own entry if the manifest has one, else the common `minNativeVersion`. */
export const requiredNative = (m: OtaManifest, platform?: string): string | undefined =>
  (platform === 'ios' || platform === 'android' ? m.minNativeByPlatform?.[platform] : undefined) ?? m.minNativeVersion;
const hex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], b => parseInt(b, 16));
/** The manifest must carry a valid Ed25519 signature from the key whose public half is compiled in; a compromised host cannot push code without it.
 *  The signature code loads here, with the first manifest to check, not at launch; if it cannot load, nothing is verified and the check throws. */
export async function verifyManifest(m: OtaManifest, publicKeyHex: string = OTA_PUBLIC_KEY): Promise<boolean> {
  const ed = await import('@noble/ed25519');
  ed.hashes.sha512Async = async b => new Uint8Array(await crypto.subtle.digest('SHA-512', b as BufferSource));
  try {
    const key = hex(publicKeyHex);
    if (!(await ed.verifyAsync(hex(m.signature), new TextEncoder().encode(manifestPayload(m)), key))) return false;
    // A per-platform requirement is trusted only with its own signature; otherwise the manifest is refused, not read as the common one.
    return (
      !m.minNativeByPlatform || (await ed.verifyAsync(hex(m.platformSignature ?? ''), new TextEncoder().encode(platformPayload(m)), key))
    );
  } catch {
    return false;
  }
}
/**
 * What this install does with a verified manifest: `take` the bundle (newer than the running web version, built for native code at
 * least as old as this binary, inside the rollout slice: `roll` is a stable 0–99 number stored on the device, never reported); or not,
 * because it is `not-newer`, the install is `outside-rollout`, or it `needs-native`: a newer bundle this install would get, but only
 * with a newer binary from the store. The rollout comes first, so only installs the bundle is meant for are told to update.
 */
export type OtaVerdict = 'take' | 'not-newer' | 'outside-rollout' | 'needs-native';
export function otaVerdict(
  m: OtaManifest,
  ctx: { webVersion: string; nativeVersion: string; roll: number; platform?: string },
): OtaVerdict {
  if (cmpVersion(m.version, ctx.webVersion) <= 0) return 'not-newer';
  if (m.rolloutPercent !== undefined && ctx.roll >= m.rolloutPercent) return 'outside-rollout';
  // A binary whose version cannot be read does not meet a requirement (cmpVersion would call it equal).
  const need = requiredNative(m, ctx.platform);
  if (need && (!VERSION.test(ctx.nativeVersion) || cmpVersion(ctx.nativeVersion, need) < 0)) return 'needs-native';
  return 'take';
}
/** Whether this install should take the bundle (otaVerdict). */
export const shouldUpdate = (
  m: OtaManifest,
  ctx: { webVersion: string; nativeVersion: string; roll: number; platform?: string },
): boolean => otaVerdict(m, ctx) === 'take';

/** A newer bundle this install was offered but cannot run: the binary it needs. Kept across launches until the binary is updated. */
export interface NativeUpdate {
  /** The bundle's version. */
  bundle: string;
  /** The native version it needs. */
  minNative: string;
}
/** The stored record, if this binary still needs the update: a record the binary now satisfies (updated from the store) is spent. */
export function pendingNativeUpdate(raw: string | null, nativeVersion: string | null): NativeUpdate | null {
  if (!raw || !nativeVersion) return null;
  try {
    const r = JSON.parse(raw) as Partial<NativeUpdate>;
    if (typeof r.bundle !== 'string' || typeof r.minNative !== 'string') return null;
    return cmpVersion(nativeVersion, r.minNative) < 0 ? { bundle: r.bundle, minNative: r.minNative } : null;
  } catch {
    return null;
  }
}

const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};
const NATIVE_UPDATE_KEY = 'ota.nativeUpdate';
const NATIVE_UPDATE_DISMISSED_KEY = 'ota.nativeUpdate.dismissed';
/**
 * The update the person has not dismissed, if this binary needs one. Dismissing hides it until a bundle needs a newer binary than the
 * dismissed one did: the note names the store update, not the bundle, so a newer bundle needing the same binary is no news. A record stays
 * when a later check finds the install outside the rollout (a rollout pulled back): the binary is still behind what was published.
 */
export function nativeUpdateToShow(nativeVersion: string | null): NativeUpdate | null {
  const u = pendingNativeUpdate(store.get(NATIVE_UPDATE_KEY), nativeVersion);
  return u && store.get(NATIVE_UPDATE_DISMISSED_KEY) !== u.minNative ? u : null;
}
export const dismissNativeUpdate = (u: NativeUpdate) => store.set(NATIVE_UPDATE_DISMISSED_KEY, u.minNative);

/** The app's store page for the update note (store-links.mjs). */
export const storeUpdateLink = (platform: 'ios' | 'android') =>
  platform === 'ios' ? { store: 'ios' as const, href: APP_STORE_URL } : { store: 'android' as const, href: PLAY_STORE_URL };

export const getChannel = (): OtaChannel => (store.get('ota.channel') === 'beta' ? 'beta' : 'production');
export const setChannel = (c: OtaChannel) => {
  if (c !== getChannel()) store.set(NATIVE_UPDATE_KEY, ''); // another channel's bundle: its next check says what this one needs
  store.set('ota.channel', c);
};
/** Stable 0–99 rollout bucket for this install. Missing, empty or invalid storage gets a fresh random bucket that is then saved (Number(null) is 0, which would put every fresh install inside any rollout). */
export function rollBucket(read: () => string | null, write: (v: string) => void, rand: () => number = Math.random): number {
  const raw = read(),
    n = raw === null || raw.trim() === '' ? NaN : Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 99) return n;
  const r = Math.min(99, Math.floor(rand() * 100));
  write(String(r));
  return r;
}
const roll = () =>
  rollBucket(
    () => store.get('ota.roll'),
    v => store.set('ota.roll', v),
  );

/** At most one manifest request per install every few hours: keeps the host's request volume (and the user's data use) tiny however often the app is opened. */
export const CHECK_EVERY_MS = 6 * 3600_000;
export const isCheckDue = (last: number, now: number) => !(last > 0 && now >= last && now - last < CHECK_EVERY_MS);
function checkDue(channel: OtaChannel, now: number): boolean {
  const key = `ota.lastCheck.${channel}`;
  if (!isCheckDue(Number(store.get(key)), now)) return false;
  store.set(key, String(now));
  return true;
}

/** The part of @capgo/capacitor-updater the check drives. */
export interface OtaUpdater {
  notifyAppReady(): Promise<unknown>;
  getBuiltinVersion(): Promise<{ version: string }>;
  download(o: { url: string; version: string; checksum: string }): Promise<{ id: string }>;
  next(o: { id: string }): Promise<unknown>;
}
/** A check that held a bundle back without being able to tell the person why (observability's `ota_failed` cause): reported, never silent. */
export type OtaProblem = Extract<ErrorCause<'ota_failed'>, 'native_version'>;
/**
 * Where the check runs: a device (`deviceOta`: the updater plugin, `OTA_ENABLED`, `OTA_PUBLIC_KEY`) or a dev or test build's stand-in
 * (app/dev-ota.ts), and where it reports a problem. None off-device: there is nothing to update.
 */
export interface OtaRuntime {
  platform: 'ios' | 'android';
  updater: () => Promise<OtaUpdater>;
  /** Whether this build takes bundles: `OTA_ENABLED` on a device (a fork's build does not), always for the stand-in. */
  enabled: boolean;
  publicKey: string;
  report?: (problem: OtaProblem) => void;
}
/**
 * The plugin, wrapped. Never return the plugin object itself from an async function: a Capacitor plugin is a Proxy that answers every
 * property, `then` included, so resolving a promise with it calls a native method `then` that does not exist, and the promise never settles.
 */
const capacitorUpdater = async (): Promise<OtaUpdater> => {
  const { CapacitorUpdater: plugin } = await import('@capgo/capacitor-updater');
  return {
    notifyAppReady: () => plugin.notifyAppReady(),
    getBuiltinVersion: () => plugin.getBuiltinVersion(),
    download: o => plugin.download(o),
    next: o => plugin.next(o),
  };
};
/** This device's runtime, on iOS or Android; null off-device. */
export function deviceOta(isNative: boolean, platform: string, report?: OtaRuntime['report']): OtaRuntime | null {
  if (!isNative || (platform !== 'ios' && platform !== 'android')) return null;
  return { platform, updater: capacitorUpdater, enabled: OTA_ENABLED, publicKey: OTA_PUBLIC_KEY, report };
}

/** The updater plugin itself (on the web, its web implementation). */
export { capacitorUpdater };
/** The installed native binary's version (what the store shipped, not the OTA web bundle) through `updater` (an `OtaRuntime`'s, or
 *  the plugin's), or null with none or if the updater is unavailable. */
export async function nativeVersion(updater: (() => Promise<OtaUpdater>) | null | undefined): Promise<string | null> {
  if (!updater) return null;
  try {
    return (await (await updater()).getBuiltinVersion()).version || null;
  } catch {
    return null;
  }
}

/** Confirm startup, then check for a newer bundle. Call it only once the map is up and the stop index is loaded and on it: an OTA bundle that
 *  never gets this far within `appReadyTimeout` (capacitor.config.json) is reverted by the updater, and one that does is kept for good. */
export async function otaAppReady(webVersion: string, runtime: OtaRuntime | null, onNativeUpdate: () => void = () => {}): Promise<void> {
  if (!runtime) return;
  try {
    const CapacitorUpdater = await runtime.updater();
    await CapacitorUpdater.notifyAppReady();
    const channel = getChannel();
    if (!runtime.enabled || !checkDue(channel, Date.now())) return;
    const res = await fetch(`${OTA_BASE}/${channel}/manifest.json`, { cache: 'no-store', signal: timeoutSignal(10_000) });
    if (!res.ok) return;
    const m: unknown = await res.json();
    if (!isManifest(m) || !(await verifyManifest(m, runtime.publicKey))) return;
    const { version: nativeVersion } = await CapacitorUpdater.getBuiltinVersion();
    const verdict = otaVerdict(m, { webVersion, nativeVersion, roll: roll(), platform: runtime.platform });
    if (verdict === 'needs-native' && !VERSION.test(nativeVersion)) {
      // Held back because this binary's version cannot be read (a store build's is always x.y.z): no note can say what to update to,
      // and no record is kept, an earlier one dropped too (it would name a requirement not compared with this version). Reported instead.
      console.warn('[tpbus] ota: held back', m.version, 'native version unreadable:', JSON.stringify(nativeVersion));
      store.set(NATIVE_UPDATE_KEY, '');
      runtime.report?.('native_version');
    }
    // The last compatible bundle stays (it is the one running); the person is told a store update brings the newer one.
    else if (verdict === 'needs-native' && requiredNative(m, runtime.platform))
      store.set(NATIVE_UPDATE_KEY, JSON.stringify({ bundle: m.version, minNative: requiredNative(m, runtime.platform) }));
    else if (verdict !== 'outside-rollout') store.set(NATIVE_UPDATE_KEY, ''); // no longer needed: the channel moved on, or the bundle is takeable
    onNativeUpdate();
    if (verdict !== 'take') return;
    if (channel !== getChannel()) return;
    const bundle = await CapacitorUpdater.download({ url: m.url, version: m.version, checksum: m.sha256 });
    if (channel === getChannel()) await CapacitorUpdater.next({ id: bundle.id });
  } catch (e) {
    console.warn('[tpbus] ota:', String(e));
  }
}
