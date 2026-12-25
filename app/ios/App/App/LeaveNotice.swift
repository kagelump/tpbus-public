import Capacitor
import UserNotifications

/**
 "Leave now for the 02:51 1819": a started trip's notice, while the app is off the screen, that it is time to walk to the stop. The page works
 out the time and the words, and sets it again whenever they change; nothing follows the rider's position meanwhile. The system gives it on
 time, also with the app suspended or ended. With the app on screen it is not shown (`RideReminderRuntime.willPresent`).
 */
enum LeaveNotice {
    private static let id = "org.hinoka.tpbus.leave"
    /// Counts up at each change (on the main queue), so that one still being set gives way to a later one.
    private static var turn = 0

    static func set(_ call: CAPPluginCall) {
        guard let at = call.getDouble("at"), let title = call.getString("title"), !title.isEmpty,
              let body = call.getString("body"), !body.isEmpty else { call.reject("invalid-notice"); return }
        clear()
        let mine = turn
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in DispatchQueue.main.async {
            guard mine == turn, settings.authorizationStatus == .authorized, settings.alertSetting == .enabled else {
                call.resolve(["set": false]); return
            }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            if settings.timeSensitiveSetting == .enabled { content.interruptionLevel = .timeSensitive }
            let wait = max(1, at / 1000 - Date().timeIntervalSince1970)
            let request = UNNotificationRequest(identifier: id, content: content,
                                                trigger: UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false))
            center.add(request) { error in call.resolve(["set": error == nil]) }
        } }
    }

    /// The app is on screen again, or the trip is past its walk: neither the notice to come nor one that is shown.
    static func clear() {
        turn += 1
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        center.removeDeliveredNotifications(withIdentifiers: [id])
    }
}
