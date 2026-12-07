# Releasing Dabala! / 搭巴啦！

## Versions

`app/package.json` `version` (semver) is the single source of truth for the web app and shows in About. Everything native is **derived**, never hand-edited:

| Thing | Where it lives | Moves on |
|---|---|---|
| Web/app version | `app/package.json` | every release (store or OTA) |
| Native version + build number | `app/native-version.json` → Android `versionName`/`versionCode` (read by `build.gradle`), iOS `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` (written by the script) | store releases only |

Build number = `M·1 000 000 + m·10 000 + p·100 + r` (`r` = rebuild counter 0–99 for re-uploading the same version). Deterministic, always rising, well under Play's 2.1 billion cap. 1.2.3 → 1020300.

Tags are annotated `vX.Y.Z` (a same-version store rebuild is `vX.Y.Z-rN`) with `type:`, `build:`, `native:` and `fingerprint:` lines in the message.

## Cutting a release (`app/`)

```bash
npm run release -- patch --store          # new binaries for both stores
npm run release -- patch --ota            # web bundle only
npm run release -- 1.0.0 --store --rebuild 1   # re-upload the same version with a higher build number (tag v1.0.0-r1)
npm run release -- patch --store --dry-run
npm run version:check                     # package.json, lockfile, native-version and iOS settings agree
```

The release command fetches upstream tags and requires a clean tree and an up-to-date `main` (`--allow-branch` permits a release branch). A new store or OTA version must advance past the configured and tagged versions. An explicit `--rebuild N` keeps the current store version and must increase its native build number. The first release can use the version already in `package.json`.

For OTA, the native fingerprint must match the store tag with the highest build number. The fingerprint covers the Capacitor and Capgo package ranges and resolved versions, Capacitor config, and tracked iOS, Android and shared native source and assets. It excludes generated files, synced web files, and version lines. The script verifies, builds, commits and tags the release, then prints the push command. Push the tag successfully before uploading artifacts so the next release sees it.

After a `--store` release, build the binaries **from that tag**: `npm run build && npx cap sync`, then Xcode archive (needs Xcode 26) and `cd android && ./gradlew bundleRelease`. CocoaPods needs a UTF-8 locale: run `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` first, or `cap sync` fails in `pod install` with an `ASCII-8BIT` encoding error.

## Pre-release feed checks

Before cutting a store or OTA release, check the data sources ([launch-load-reliability.md](launch-load-reliability.md) explains the numbers and the runbook):

```bash
cd observatory && python -m obs.feed_health --since 7d     # availability, frozen clocks, size/row drift of the six blob feeds
cd app && node scripts/probe-feeds.mjs --minutes 2 --out /tmp/probe.json   # exit 1: New Taipei stops truncated at the source
```

If the release rebuilds the seed (`npx vite-node scripts/build-seed.mjs`), it refuses to write one that fails the app's own refresh check against the committed seed; `--force` only after confirming the feeds really changed. A seed rebuild also rewrites the iOS renderer's stop catalog (`app/ios/App/App/stop-catalog.json`), which is part of the native fingerprint, so it needs a store release, not OTA ([renderer contract §18](../app/docs/renderer-contract.md#18-north-star-the-renderer-owns-static-transit-data-2026-11-30)).

## Telemetry privacy gate

Production analytics and diagnostics are off. Before a store or OTA release enables either signal, follow the [telemetry privacy release gate](privacy/release-gate.md) for owner approval, validated payloads, bilingual disclosures and confirmed store declarations. Changes to collection fields, SDKs, processing or retention reopen the relevant checks. A native analytics or diagnostics dependency still requires a compatible store binary.

## OTA strategy

Decision (from an Opus consult): **self-hosted `@capgo/capacitor-updater` in manual mode, serving static files from Cloudflare (R2 or Pages) under `tpbus.hinoka.org/ota/`.** No Capgo cloud, no accounts, no analytics: the privacy policy and the "Data not collected" store labels stay true.

- Config: `autoUpdate: false`, `statsUrl: ""`, `channelUrl: ""`, `resetWhenUpdate: true`, `appReadyTimeout` 30 s. The plugin's device ID is never sent anywhere.
- The app does a GET of `/ota/<channel>/manifest.json`. After verifying the signature, it checks the web version, minimum native version and rollout percentage. The plugin checks the ZIP's SHA-256 and queues the bundle for activation when the app backgrounds.
- Rollback: `notifyAppReady()` is called once the bundle has proven it can start (code running, map created, stop index loaded and handed to the map), deliberately before the slow map-idle wait, with a 30 s timeout for margin. Everything before the call is local (the bundled seed or the cache), so being offline does not delay it. No call within the timeout reverts to the previous bundle. `resetWhenUpdate` drops OTA bundles after any store update, so an old bundle never runs on new native code.
- Integrity: HTTPS plus SHA-256, with the checksum signed (Ed25519 or the plugin's RSA bundle signing). The private key stays outside the repo and is backed up like the upload keystore; the public key ships in the binary, so rotating it needs a store release.
- Channels: `beta` and `production` are two manifest paths. The app uses production by default. Tap the version in About seven times within four seconds to switch channels locally, then relaunch to check the selected channel. TestFlight groups control access to the iOS binary and do not select its OTA channel. Promoting copies the beta manifest to production, and refuses a test build (`--allow-untagged`). Restoring the previous production manifest stops further uptake of a bad bundle; devices already on it need a higher-version fix if it passed the startup health check (the app only ever takes a newer version, and `rollback` says so when it runs).
- Gating: the release script's fingerprint check at publish time, `minNativeVersion` on the device. An install inside the rollout that is offered a newer bundle it cannot run keeps the bundle it has and shows a dismissible note in the home sheet: a store update brings the new version (with a link to the App Store or Google Play page). The note stays across launches until the binary is updated or the manifest no longer needs a newer one; dismissing hides it until a newer bundle needs a newer binary (#426).
- Paperwork when it ships: one sentence in the privacy policy ("the app periodically downloads interface updates from tpbus.hinoka.org; requests carry no identifiers, and Cloudflare processes IP addresses transiently, as for the bus-data relay"). Play data safety and Apple privacy labels need no change.

Risks and rules:
1. A bundle that breaks the updater itself cannot be rolled back by it: keep the update code tiny and tested, and always go through beta first.
2. Never ship native changes as OTA; there is no `--force`.
3. Review the stores' rules for downloaded code before publishing an OTA update. Ship feature changes through a reviewed build, including significant updates to external TestFlight betas. See [Apple's App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), sections 2.2 and 2.5.2.
4. Back up the signing key. Keep the previous production manifest.

Server side (live): a Worker `tpbus-ota` (`ota/`, route `tpbus.hinoka.org/ota/*`) serves manifests and zips from a Workers KV namespace. R2 is not enabled on the account, hence KV (25 MiB per value; the bundle is ~5.5 MB). The app checks at most every 6 hours.

```bash
npm run ota:keygen                                  # once: signing key in ~/.tpbus-signing (back it up), public key goes in src/config.ts
npm run ota:publish -- --channel beta               # needs HEAD at the release tag; --dry-run to rehearse; --rollout 10 for a slice
npm run ota -- promote                              # beta → production (old production kept); refuses a test build
npm run ota:publish -- --channel production --rollout 50 --yes   # widen a rollout: same tag, the uploaded bundle is reused
npm run ota -- rollback                             # production ← previous (stops uptake; does not pull devices back)
npm run ota -- status
```

Manifests are Ed25519-signed (payload in `src/ota-payload.mjs`) and the app refuses an unsigned or altered one, so a compromised host alone cannot push code.

Publish rules (`scripts/ota-lib.mjs`, enforced by `ota-publish.mjs`):

- **A published release is immutable.** Each upload writes a record beside the zip (`bundle-meta:<version>`: its SHA-256 and whether it was a checked build). Publishing a released version again, to another channel or with another `--rollout`, reuses the uploaded zip and only rewrites the manifest. A fresh build never has the same hash, so re-uploading would break every manifest already pointing at that version. Bump the version for any change.
- **Only a checked build reaches production.** `--allow-untagged` (beta only) skips the clean-tree, tag and native-fingerprint checks for a test build. `promote` refuses it, and a production publish refuses to upload over it while beta still serves it: publish the release to beta first, then promote. A bundle uploaded before records existed counts as a release only if production serves or served it.
- **A failed KV read stops the command.** `publish`, `promote`, `rollback` and `status` (and `--dry-run`) need `wrangler login`; "key not found" is the only answer read as "nothing published". The three writes of a publish are not atomic: if it stops halfway it says so, and running it again repairs the channel. `status` downloads each channel's zip and checks it against the manifest.

Hosting trade-off: Pages/Static Assets would serve manifests and zips as free, unlimited static requests, while each Worker invocation counts toward the free 100k/day (then $5/month for 10M). The cost is that a Pages deploy replaces the whole site, so OTA history would be coupled to site deploys, and promote/rollback would become redeploys. If volume ever matters, move the bundles to R2 (still served by this Worker, or via an R2 custom domain) rather than Pages.

OTA checks first become available in the next native build. Deploy the updated privacy pages before distributing that build. For the first OTA, verify a signed update and startup rollback on iOS and Android using the beta channel before promoting a bundle to production.
