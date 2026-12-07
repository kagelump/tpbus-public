#if canImport(FirebaseAppCheck)
import Capacitor
import Foundation
import FirebaseAppCheck
import FirebaseCore
import DeviceCheck

private final class SupportAppAttestFactory: NSObject, AppCheckProviderFactory {
    func createProvider(with app: FirebaseApp) -> (any AppCheckProvider)? {
        guard DCAppAttestService.shared.isSupported else { return nil }
        return AppAttestProvider(app: app)
    }
}

@objc(SupportIntegrityPlugin)
final class SupportIntegrityPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "SupportIntegrityPlugin"
    let jsName = "SupportIntegrity"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "limitedUseToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "releaseInfo", returnType: CAPPluginReturnPromise),
    ]

    @objc func limitedUseToken(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            #if DEBUG && TPBUS_APP_CHECK_QA_DEBUG
            // A debug secret from another Firebase project must never initialize this provider.
            func isQaApp(_ options: FirebaseOptions) -> Bool {
                options.projectID == "hinoka-tpbus-qa" &&
                    options.googleAppID == "1:275415653345:ios:d2bea5f2cedbae60d7d0a0"
            }
            if let current = FirebaseApp.app(), !isQaApp(current.options) {
                call.reject("App Check unavailable")
                return
            }
            #else
            guard DCAppAttestService.shared.isSupported else {
                call.reject("App Attest unavailable")
                return
            }
            #endif
            if FirebaseApp.app() == nil {
                guard let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
                      let options = FirebaseOptions(contentsOfFile: path) else {
                    call.reject("App Check unavailable")
                    return
                }
                #if DEBUG && TPBUS_APP_CHECK_QA_DEBUG
                guard isQaApp(options) else {
                    call.reject("App Check unavailable")
                    return
                }
                AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
                #else
                AppCheck.setAppCheckProviderFactory(SupportAppAttestFactory())
                #endif
                FirebaseApp.configure(options: options)
            }
            AppCheck.appCheck().limitedUseToken { token, _ in
                guard let token else { call.reject("App Check unavailable"); return }
                call.resolve(["token": token.token])
            }
        }
    }

    @objc func releaseInfo(_ call: CAPPluginCall) {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        #if DEBUG && TPBUS_APP_CHECK_QA_DEBUG
        let qaDebug = true
        #else
        let qaDebug = false
        #endif
        call.resolve(["app_version": version, "app_build": Int(build) ?? 0, "qa_debug": qaDebug])
    }
}
#endif
