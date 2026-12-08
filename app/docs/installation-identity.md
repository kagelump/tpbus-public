# Installation identity

The iOS and Android app starts a local UUID load when it builds the measurement ports. It never waits for that load to show the bus UI. There is no network or login requirement. Older native shells and browser builds offer no persistent identity; they do not create a substitute. The existing telemetry QA modes keep their original run-scoped identifiers.

The TypeScript [identity interface](../src/core/installation-identity.ts) has no Capacitor or vendor dependency. The Capacitor adapter delegates to one native file per install. Android uses an atomic file in `noBackupFilesDir`; iOS uses an atomic file inside an application-support directory marked excluded from backup. The UUID is not stored in Keychain, backed by advertising or hardware IDs, or available as a sign-in credential. An unreadable store leaves identity unavailable until a later launch or an explicit reset. Malformed stored IDs are replaced once, in the same private store.

Restart, app or OTA updates, and renderer recreation keep the same ID. Clearing data, reinstalling, or creating a new device installation creates a new ID. On iOS, offloading preserves app data; it is different from deleting the app. Native platform backup and transfer behavior must be checked on real release candidates. A new store build is required to add the native bridge; the TypeScript adapter tolerates older binaries.

## Collection and reset

[The privacy release gate](../../docs/privacy/release-gate.md) owns release authorization. The one collection choice covers PostHog, Sentry, and attaching the UUID to explicitly submitted feedback. Product preference is opt-out only where approved; otherwise affirmative permission or a disabled rollout applies. The previous preview choice does not carry over. No production adapter uses the identity today and the current Support payload is unchanged.

When an explicitly approved adapter is bound to the identity, PostHog uses it as the anonymous `distinct_id` and Sentry uses it as `user.id`. Do not identify PostHog person profiles, merge historical run IDs, or backfill events. Both adapters recheck eligibility at dispatch and stop an existing session on reset. A release host must stop and dispose both adapters on withdrawal before starting replacement sessions; it must drop any pending server work as part of its own release integration.

Reset clears the in-memory ID synchronously, closes bound adapter sessions, and serializes a persistent rotation with any first load. It does not remove past vendor records. If reset cannot persist a replacement, the app exposes no ID for the rest of that run unless a reset succeeds. UI copy for reset, retention and past-data requests is part of the privacy release gate.

Feedback owners should read the same identity port only at explicit submission and after checking `feedback_link`; they must still submit unlinked feedback if the identity or authorization is unavailable. Any privileged backend action requires a verified installation credential. A LINE handoff joins only the scoped support session and does not grant access to vendor telemetry. The native UUID is not the credential or the LINE token.

## Verification

Run the identity, rollout, preview and vendor adapter tests in `app/tests`. The shared-ID adapter test intercepts PostHog requests and Sentry envelopes; no persistent ID is sent to a real QA project. The macOS presubmit also runs the Foundation file lifecycle test. On a disposable QA install, verify first launch offline, force-quit/relaunch, reset, upgrade and OTA, clear data/reinstall and backup/restore to a second device. Check the native store and bridge agree without recording UUID values in evidence. Until those platform checks pass, keep production and live shared-ID QA disabled.
