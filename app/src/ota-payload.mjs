// What the manifest signature covers. Shared by the app (verify) and scripts/ota-publish.mjs (sign), so the two cannot drift.
export const manifestPayload = m =>
  ['tpbus-ota-v1', m.version, m.url, m.sha256, m.minNativeVersion ?? '', m.rolloutPercent ?? ''].join('\n');
