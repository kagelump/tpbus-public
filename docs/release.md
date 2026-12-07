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

## The release script

`app/scripts/release.mjs` (`npm run release` in `app/`) moves the versions. `app/package.json` `version` is the one source of truth;
`app/native-version.json` and the iOS `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` are derived from it and move only on store
releases. The build number is `M·1 000 000 + m·10 000 + p·100 + r`, where `r` is a rebuild counter for re-uploading the same version.

```bash
npm run release -- patch --store                 # new binaries for both stores
npm run release -- patch --ota                   # web bundle only
npm run release -- 1.0.0 --store --rebuild 1     # the same version again with a higher build number (tag v1.0.0-r1)
npm run release -- patch --store --dry-run       # checks and prints the plan; writes nothing, fetches nothing
```

Release tags are annotated `vX.Y.Z` (or `vX.Y.Z-rN`) with `type:`, `build:`, `native:` and `fingerprint:` lines. An OTA release is
refused when the native fingerprint differs from the store tag with the highest build. The fingerprint covers the Capacitor and Capgo
package ranges and resolved versions, Capacitor config, and the tracked files of `ios/`, `android/` and `native/` (minus generated output
and the version lines).

Run in a checkout of this repository alone, the script checks for a clean, up-to-date `main`, fetches tags, bumps, builds, commits and
tags there. A dry run does not fetch: it asks the remote for its release tags and branch tip, and stops if the clone lacks some tags or is behind.

The official builds lay files of their own over this tree, so their release tags live in the maintainers' repository, not here. Their
release command calls this script with two options and does the git work itself:

- `--tag-repo DIR` reads the release tags from the git repository at `DIR`. This checkout must still be clean (tracked files); the
  branch, fetch and upstream checks, the commit and the tag are the caller's.
- `--plan FILE` stops after the checks and writes the plan (tag, versions, native fingerprint, tag message) to `FILE` as JSON. The caller
  writes the bump into this repository with `applyRelease()` from `app/scripts/version-lib.mjs` (it refuses a folder at another
  version and checks the version files), calls `verifyRelease()` in the tree the plan was made from (the native fingerprint), builds,
  and commits it on a branch
  `release/<tag>`, which comes here as a pull request. Merge it with a merge commit, not a squash or rebase, so the commit the release tag
  was built from stays on `main`.

