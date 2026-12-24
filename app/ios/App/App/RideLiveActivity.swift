import ActivityKit
import Foundation
import UIKit

/// Main-queue presentation of the current reminder. The native reminder owns tracking and alerts.
final class RideLiveActivity {
    private typealias ReminderActivity = Activity<RideLiveActivityAttributes>

    private struct Presentation {
        let attributes: RideLiveActivityAttributes
        let content: ActivityContent<RideLiveActivityContent>
    }

    private var latest: Presentation?
    private var startRequestedFor: UUID?
    private var work: Task<Void, Never>?
    private var refresh: Task<Void, Never>?
    private var needsReconcile = false
    private var activity: ReminderActivity?
    private var lastSent: ActivityContent<RideLiveActivityContent>?
    /// The final card of a session that just alerted, applied once when its activity ends.
    private var ending: (session: UUID, content: ActivityContent<RideLiveActivityContent>, dismissal: Date)?
    /// The get-off alert waiting to go out through the activity, and who to tell whether it could.
    private var alerting: (session: UUID, content: ActivityContent<RideLiveActivityContent>, config: AlertConfiguration, done: (Bool) -> Void)?

    func start(attributes: RideLiveActivityAttributes, state: RideLiveActivityContent, staleDate: Date) {
        latest = Presentation(attributes: attributes, content: ActivityContent(state: state, staleDate: staleDate))
        startRequestedFor = attributes.session
        reconcile()
    }

    func update(attributes: RideLiveActivityAttributes, state: RideLiveActivityContent, staleDate: Date) {
        guard latest?.attributes.session == attributes.session,
              activity != nil || startRequestedFor == attributes.session else { return }
        let content = ActivityContent(state: state, staleDate: staleDate)
        latest = Presentation(attributes: attributes, content: content)
        reconcile()
    }

    /// The get-off alert through the activity itself: the system shows the expanded Dynamic Island (or the Lock Screen view as a
    /// banner) with the alert sound, and Apple Watch shows `title` and `body`. `done` gets false when the session has no activity that can
    /// alert (the rider removed it, or Live Activities are off), so the caller notifies instead.
    func alert(session: UUID, state: RideLiveActivityContent, title: String, body: String, done: @escaping (Bool) -> Void) {
        alerting?.done(false)
        let content = ActivityContent(state: state, staleDate: nil, relevanceScore: 100)
        alerting = (session, content, AlertConfiguration(title: "\(title)", body: "\(body)",
                                                             sound: .named(RideReminderPolicy.alertSound)), done)
        if let latest, latest.attributes.session == session { self.latest = Presentation(attributes: latest.attributes, content: content) }
        reconcile()
    }

    /// Ends the current activity. With `final`, the card stays on the Lock Screen until `dismissal` instead of going at once.
    func end(final: (session: UUID, state: RideLiveActivityContent, dismissal: Date)? = nil) {
        ending = final.map { ($0.session, ActivityContent(state: $0.state, staleDate: nil), $0.dismissal) }
        latest = nil
        startRequestedFor = nil
        reconcile()
    }

    /// Takes the final card of an ended session away before its dismissal time.
    func clear(session: UUID) {
        guard latest?.attributes.session != session else { return }
        Task { @MainActor in
            for item in ReminderActivity.activities where item.attributes.session == session {
                await item.end(nil, dismissalPolicy: .immediate)
            }
        }
    }

    func reconcile() {
        needsReconcile = true
        guard work == nil else { return }
        work = Task { @MainActor in
            while self.needsReconcile {
                self.needsReconcile = false
                await self.applyLatest()
            }
            self.work = nil
        }
    }

    @MainActor
    private func applyLatest() async {
        refresh?.cancel()
        refresh = nil
        if let pending = alerting {
            alerting = nil
            let item = ReminderActivity.activities.first { $0.attributes.session == pending.session }
            if let item, [.active, .stale].contains(item.activityState), ActivityAuthorizationInfo().areActivitiesEnabled {
                await item.update(pending.content, alertConfiguration: pending.config)
                if activity?.id == item.id { lastSent = pending.content }
                pending.done(true)
            } else {
                pending.done(false)
            }
        }
        let session = latest?.attributes.session
        // ActivityKit can retain an activity across process termination. A ride that resumes after it claims its own activity by session
        // (below) before this runs; any other retained activity is left over and ends here.
        for item in ReminderActivity.activities where item.attributes.session != session {
            // A final card stays until its dismissal time, unless a new reminder replaces it.
            if item.activityState == .ended && session == nil { continue }
            if activity?.id == item.id {
                activity = nil
                lastSent = nil
            }
            if let final = ending, final.session == item.attributes.session, [.active, .stale].contains(item.activityState) {
                ending = nil
                await item.end(final.content, dismissalPolicy: .after(final.dismissal))
            } else {
                await item.end(nil, dismissalPolicy: .immediate)
            }
            if latest?.attributes.session != session { return }
        }
        guard let presentation = latest, presentation.attributes.session == session else { return }
        let now = Date()
        let state = presentation.content.state.withoutExpiredProgress(at: now)
        let next = state.phase == .waiting ? ActivityContent(state: state, staleDate: nil) : presentation.content

        if activity?.attributes.session != session {
            activity = ReminderActivity.activities.first { $0.attributes.session == session }
            lastSent = activity?.content
        }
        if let activity, activity.activityState == .dismissed || activity.activityState == .ended {
            self.activity = nil
            lastSent = nil
        }
        if startRequestedFor == session, UIApplication.shared.applicationState == .active {
            startRequestedFor = nil
            if activity == nil, ActivityAuthorizationInfo().areActivitiesEnabled {
                activity = try? ReminderActivity.request(attributes: presentation.attributes, content: next, pushType: nil)
                lastSent = activity?.content
            }
        }
        guard let activity else { return }
        if let expires = state.validUntil { reconcile(at: expires) }
        if lastSent?.state == next.state && lastSent?.staleDate == next.staleDate { return }
        if let previous = lastSent, previous.state.sameDisplay(as: next.state), let oldDate = previous.staleDate, let newDate = next.staleDate {
            switch RideLiveActivityFreshness.refresh(previous: oldDate, next: newDate, now: now) {
            case .skip: return
            case .at(let deadline) where UIApplication.shared.applicationState == .active:
                reconcile(at: deadline)
                return
            case .at, .now: break
            }
        }
        await activity.update(next)
        if latest?.attributes.session == session, self.activity?.id == activity.id { lastSent = next }
    }

    @MainActor
    private func reconcile(at deadline: Date) {
        refresh?.cancel()
        refresh = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self?.reconcile()
        }
    }
}
