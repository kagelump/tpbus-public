import Foundation

/// Use the same file from native diagnostics and the bridge. No Keychain item can survive reinstall.
enum InstallationIdentityStore {
    private static let lock = NSLock()

    static func load(rotate: Bool = false, appSupport: URL? = nil) throws -> String {
        lock.lock()
        defer { lock.unlock() }

        let manager = FileManager.default
        let base = try appSupport ?? manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = base.appendingPathComponent("InstallationIdentity", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try directory.setResourceValues(resources)
        let file = directory.appendingPathComponent("v1")
        if !rotate {
            do {
                let old = try String(decoding: Data(contentsOf: file), as: UTF8.self)
                if let uuid = UUID(uuidString: old), uuid.uuidString.lowercased() == old,
                   old.dropFirst(14).first == "4", "89ab".contains(old.dropFirst(19).first ?? " ") {
                    return old
                }
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
                // First launch: create the identity in the directory excluded from backup.
            }
        }
        let id = UUID().uuidString.lowercased()
        try Data(id.utf8).write(to: file, options: .atomic)
        return id
    }
}

#if canImport(Capacitor)
import Capacitor

@objc(InstallationIdentityPlugin)
final class InstallationIdentityPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "InstallationIdentityPlugin"
    let jsName = "InstallationIdentity"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "loadOrCreate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rotate", returnType: CAPPluginReturnPromise)
    ]

    @objc func loadOrCreate(_ call: CAPPluginCall) { resolve(call, rotate: false) }
    @objc func rotate(_ call: CAPPluginCall) {
        resolve(call, rotate: true)
        DispatchQueue.main.async { NativeDiagnostics.identityChanged() }
    }

    private func resolve(_ call: CAPPluginCall, rotate: Bool) {
        do { call.resolve(["id": try InstallationIdentityStore.load(rotate: rotate)]) }
        catch { call.reject("Installation identity unavailable") }
    }
}
#endif
