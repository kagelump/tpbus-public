import Foundation
import Sentry

/// Native crash and hang reporting (#430) behind the shared "Share usage and diagnostics" switch (#432, #502).
///
/// Sentry starts only when this binary carries a DSN (`TPBusSentryDSN`, from the `TPBUS_SENTRY_DSN` build setting; empty in a
/// stock build, so a stock binary can never send) and the app last switched diagnostics on. The WebView decides that, through the
/// rollout gate, and the choice is saved here so the next launch can start before the WebView loads. On the very first launch
/// nothing is captured until the WebView has decided. Switching off closes the SDK and deletes reports not yet sent.
enum NativeDiagnostics {
    private static let enabledKey = "tpbus.native-diagnostics.enabled"
    private static let lock = NSLock()

    /// A Sentry Cloud ingest DSN, or nil.
    static var dsn: String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "TPBusSentryDSN") as? String,
              let url = URL(string: value), url.scheme == "https", let host = url.host,
              host.hasSuffix(".sentry.io"), host.contains(".ingest."), url.user != nil, url.password == nil
        else { return nil }
        return value
    }

    static var enabled: Bool { UserDefaults.standard.bool(forKey: enabledKey) }

    private static var cacheRoot: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("tpbus-sentry", isDirectory: true)
    }

    /// From `application(_:didFinishLaunchingWithOptions:)`.
    static func startIfEnabled() {
        lock.lock()
        defer { lock.unlock() }
        if enabled { start() }
    }

    static func setEnabled(_ on: Bool) {
        lock.lock()
        defer { lock.unlock() }
        UserDefaults.standard.set(on, forKey: enabledKey)
        if on {
            if !SentrySDK.isEnabled { start() }
        } else {
            stop()
        }
    }

    /// The installation ID was rotated: reports queued under the old ID are dropped, and reporting restarts under the new one.
    static func identityChanged() {
        lock.lock()
        defer { lock.unlock() }
        guard SentrySDK.isEnabled else { return }
        stop()
        start()
    }

    private static func start() {
        guard let dsn, let id = try? InstallationIdentityStore.load() else { return }
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        // One cache per installation ID. Sentry names release-health sessions by the INSTALLATION file in its cache (and keeps
        // it in memory per path), so writing ours there stops it minting a second persistent ID (#502).
        let cacheDirectory = cacheRoot.appendingPathComponent(id, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
            try Data(id.utf8).write(to: cacheDirectory.appendingPathComponent("INSTALLATION"), options: .atomic)
        } catch { return }
        SentrySDK.start { options in
            options.dsn = dsn
            #if DEBUG
            options.environment = "qa"
            #else
            options.environment = "production"
            #endif
            options.releaseName = "org.hinoka.tpbus@\(version)+\(build)"
            options.cacheDirectoryPath = cacheDirectory.path
            // Crashes, hangs and watchdog terminations, with release health. Nothing that can carry screen contents, places or URLs.
            options.sendDefaultPii = false
            options.attachScreenshot = false
            options.attachViewHierarchy = false
            options.enableAutoBreadcrumbTracking = false
            options.enableNetworkBreadcrumbs = false
            options.enableNetworkTracking = false
            options.enableCaptureFailedRequests = false
            options.enableAutoPerformanceTracing = false
            options.tracesSampleRate = nil
            options.enableAppHangTracking = true
            options.enableWatchdogTerminationTracking = true
            options.enableAutoSessionTracking = true
            options.sendClientReports = false
            options.initialScope = { scope in
                scope.setUser(User(userId: id))
                return scope
            }
            options.beforeSend = { event in
                // Only the installation ID identifies the event; no request data, device name or IP.
                let user = User(userId: id)
                event.user = user
                event.request = nil
                event.serverName = nil
                return event
            }
        }
    }

    private static func stop() {
        if SentrySDK.isEnabled { SentrySDK.close() }
        try? FileManager.default.removeItem(at: cacheRoot)
    }
}

#if canImport(Capacitor)
import Capacitor

@objc(NativeDiagnosticsPlugin)
final class NativeDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeDiagnosticsPlugin"
    let jsName = "NativeDiagnostics"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEnabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testCrash", returnType: CAPPluginReturnPromise)
    ]

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["configured": NativeDiagnostics.dsn != nil, "enabled": NativeDiagnostics.enabled, "running": SentrySDK.isEnabled])
    }

    @objc func setEnabled(_ call: CAPPluginCall) {
        guard let on = call.getBool("enabled") else { return call.reject("enabled required") }
        // The SDK installs its handlers from the main thread; plugin calls arrive on a background queue.
        DispatchQueue.main.async {
            NativeDiagnostics.setEnabled(on)
            call.resolve(["running": SentrySDK.isEnabled])
        }
    }

    /// QA only: a real native crash, to check capture, upload on next launch and symbolication. Absent from Release builds.
    @objc func testCrash(_ call: CAPPluginCall) {
        #if DEBUG
        guard SentrySDK.isEnabled else { return call.reject("Native diagnostics are off") }
        call.resolve()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { SentrySDK.crash() }
        #else
        call.reject("Unavailable")
        #endif
    }
}
#endif
