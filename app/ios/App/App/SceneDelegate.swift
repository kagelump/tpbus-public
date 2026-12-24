import UIKit
import Capacitor

/// Tells the get-off reminder of any touch: the rider is awake, so its alert need not come again.
private final class TouchWindow: UIWindow {
    override func sendEvent(_ event: UIEvent) {
        if event.type == .touches { RideReminderRuntime.shared.noteTouch() }
        super.sendEvent(event)
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = TouchWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController() // Capacitor's bridge, with the get-off reminder and the native map (NativeMap/)
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        for context in connectionOptions.urlContexts {
            _ = RideReminderRuntime.shared.openLiveActivityURL(context.url)
        }
        if let response = connectionOptions.notificationResponse {
            RideReminderRuntime.shared.didReceive(response: response)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        RideReminderRuntime.shared.didBecomeActive()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        RideReminderRuntime.shared.didEnterBackground()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        let otherContexts = URLContexts.filter { !RideReminderRuntime.shared.openLiveActivityURL($0.url) }
        if !otherContexts.isEmpty { SceneDelegateProxy.shared.scene(scene, openURLContexts: otherContexts) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
