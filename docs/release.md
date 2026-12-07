# Releases

The maintainers cut official App Store, Play Store and over-the-air (OTA) releases from their own checkout, which adds the release-only
pieces this repository does not have: the signing keys, the OTA publishing tools and the production predictor.

What applies here:

- **Versions.** `app/package.json` holds the web/app version; the iOS and Android version fields are kept in step by
  `npm run version:sync` and checked by `npm run version:check` (part of presubmit). Never edit them by hand.
- **OTA is off in your builds.** A build from this repository never takes an OTA bundle, so the official bundle never replaces your
  build. `VITE_OTA=1` turns it on, against the official manifest and key in `app/src/config.ts`: only for testing the update path.
- **Native changes need a store release.** Anything that changes the native fingerprint (Capacitor packages or config, `app/ios`,
  `app/android`, the stop catalog) cannot ship as an OTA bundle.
- **Building for a device.** Set your own signing team in Xcode (`DEVELOPMENT_TEAM` is empty here) and your own keystore for an Android
  release build.
