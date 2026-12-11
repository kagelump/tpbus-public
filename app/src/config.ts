/** Deployment configuration. Kept in one place so origins are not scattered through the data layer. */
/**
 * Native regression builds with a replay server (native-e2e/run.mjs): the server's origin, from `VITE_NATIVE_E2E_REPLAY` in a
 * `VITE_NATIVE_E2E=1` build only. It stands in for the bus-data blob host and the OTA host, so the gate can replay recorded datasets
 * and OTA manifests. Empty in every other build, where Vite folds the branches below to the production values.
 */
export const NATIVE_E2E_REPLAY: string =
  import.meta.env.VITE_NATIVE_E2E === '1' ? String(import.meta.env.VITE_NATIVE_E2E_REPLAY ?? '').replace(/\/$/, '') : '';
/** Taipei's container on the Taipei bus-data blob host: static data, ETAs and bus GPS. Gzip bytes without Content-Encoding. */
export const TAIPEI_BLOB = NATIVE_E2E_REPLAY ? `${NATIVE_E2E_REPLAY}/blobbus` : 'https://tcgbusfs.blob.core.windows.net/blobbus';
/** New Taipei's own container on the Taipei bus-data blob host: same file names and format as Taipei's, CORS-open. Static data, ETAs and bus GPS all come from here. */
export const NTPC_BLOB = NATIVE_E2E_REPLAY ? `${NATIVE_E2E_REPLAY}/ntpcbus` : 'https://tcgbusfs.blob.core.windows.net/ntpcbus';

/** Static site (../site) hosting the privacy policy, support page and ODbL data downloads. The About page and the store listings link here. */
export const SITE_ORIGIN = 'https://tpbus.hinoka.org';

/**
 * The trusted clock the device clock is checked against when a feed reads stale (#263, data/trusted-time.ts): the New Taipei proxy's
 * `GET /ntpc/time` (`{"now": ms}`, CORS-open, never cached). The dev server answers the same path itself (vite.config.ts), so dev builds
 * ask their own origin, as do the test builds that carry `?fixture` (`__FIXTURES__`: `?fixture` asks no other host, and a test build
 * never spends the production Worker's quota); a native-e2e replay build asks its replay server.
 */
export const TRUSTED_TIME_URL: string = NATIVE_E2E_REPLAY
  ? `${NATIVE_E2E_REPLAY}/ntpc/time`
  : import.meta.env.DEV || __FIXTURES__
    ? '/ntpc/time'
    : `${SITE_ORIGIN}/ntpc/time`;

/** Over-the-air web-bundle updates (see docs/release.md): the official builds and a native-e2e replay build only (vite.config.ts `otaIn`). */
export const OTA_ENABLED: boolean = __OTA__ || !!NATIVE_E2E_REPLAY;
export const OTA_BASE = NATIVE_E2E_REPLAY ? `${NATIVE_E2E_REPLAY}/ota` : `${SITE_ORIGIN}/ota`;
/**
 * Ed25519 public key (hex) that every OTA manifest must be signed with. The private half lives in ~/.tpbus-signing, outside the repo;
 * changing this needs a store release. A replay build takes the runner's own key for that run (`VITE_NATIVE_E2E_OTA_KEY`).
 */
export const OTA_PUBLIC_KEY: string = NATIVE_E2E_REPLAY
  ? String(import.meta.env.VITE_NATIVE_E2E_OTA_KEY ?? '')
  : '91a5be1256076719fdccb5e8e11a1cc330ae86aae28e261f25c31a3aed11d29e';

/**
 * The host of the published static data packs (step 4.4a, data/pack-publisher.ts; renderer contract §19.3): `<base>/manifest.json`
 * and the region packs `scripts/build-packs.mjs` writes. Empty while no host publishes them: the worker then keeps the live-feed refresh
 * as the producer of the region's pack, and runs no pack check.
 */
export const PACKS_BASE: string = '';

/** The tpbus-geodata release the app's place data comes from (scripts/build-places.mjs copies it into public/places/). */
export const PLACES_RELEASE = 'v2-20261211';
/** Where place search reads that data: the app's own copy (Ryan, 2026-12-11: ship it inside the app). `VITE_PLACES_BASE` overrides it. */
export const PLACES_BASE: string = String(import.meta.env.VITE_PLACES_BASE ?? '') || 'places/';

/** The tpbus-geodata walking-graph release the planner's walks come from (scripts/build-walk.mjs copies it into public/walk/). */
export const WALK_RELEASE = 'walk-20261211';
/** Where the planner reads the walking graph: the app's own copy, like the place data. `VITE_WALK_BASE` overrides it. */
export const WALK_BASE: string = String(import.meta.env.VITE_WALK_BASE ?? '') || 'walk/';
