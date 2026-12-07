// Run with swiftc ios/App/App/InstallationIdentity.swift tests/native/installation-identity.swift -o test
import Foundation

@main
struct InstallationIdentityTest {
    static func main() throws {
        let manager = FileManager.default
        let sandbox = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? manager.removeItem(at: sandbox) }
        let first = try InstallationIdentityStore.load(appSupport: sandbox)
        precondition(UUID(uuidString: first) != nil)
        let second = try InstallationIdentityStore.load(appSupport: sandbox)
        precondition(first == second)
        let directory = sandbox.appendingPathComponent("InstallationIdentity", isDirectory: true)
        let state = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        precondition(state.isExcludedFromBackup == true)

        let reset = try InstallationIdentityStore.load(rotate: true, appSupport: sandbox)
        let persisted = try InstallationIdentityStore.load(appSupport: sandbox)
        precondition(reset != first && persisted == reset)
        try Data("corrupt".utf8).write(to: directory.appendingPathComponent("v1"))
        let recovered = try InstallationIdentityStore.load(appSupport: sandbox)
        precondition(UUID(uuidString: recovered) != nil && recovered != reset)
        try manager.removeItem(at: sandbox)
        let reinstalled = try InstallationIdentityStore.load(appSupport: sandbox)
        precondition(reinstalled != recovered)
    }
}
