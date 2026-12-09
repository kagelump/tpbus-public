// What the manifest signature covers. Shared by the app (verify) and scripts/ota-publish.mjs (sign), so the two cannot drift.
export const manifestPayload = m =>
  ['tpbus-ota-v1', m.version, m.url, m.sha256, m.minNativeVersion ?? '', m.rolloutPercent ?? ''].join('\n');

// Covers the per-platform native requirement. A second signature, so a client that predates it still verifies `signature` (the v1 payload)
// and reads `minNativeVersion`, the floor for every platform. Platforms in a fixed order, so the signed bytes do not depend on key order.
export const platformPayload = m =>
  [
    manifestPayload(m),
    'tpbus-ota-platforms-v1',
    `ios=${m.minNativeByPlatform?.ios ?? ''}`,
    `android=${m.minNativeByPlatform?.android ?? ''}`,
  ].join('\n');
