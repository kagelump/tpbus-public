import Foundation

// Run with swiftc ios/App/App/RideResume.swift tests/native/RideResumeTests.swift -o /tmp/ride-resume-tests && /tmp/ride-resume-tests
@main
struct RideResumeTests {
    static func main() {
        let now = 1_800_000_000_000.0
        let later = now + 60 * 60_000
        func decide(submission: String? = "none", expires: Double = later, saved: Double?) -> RideResume {
            RideResume.decide(submission: submission, expiresAtMs: expires, savedAtMs: saved, now: now)
        }
        // A ride saved a moment ago, or within the window, comes back.
        precondition(decide(saved: now - 5_000) == .resume)
        precondition(decide(saved: now - RideResume.windowMs) == .resume)
        precondition(decide(submission: nil, saved: now - 60_000) == .resume)
        // Past the window, or with no trustworthy save time, it ends as interrupted.
        precondition(decide(saved: now - RideResume.windowMs - 1) == .interrupted)
        precondition(decide(saved: nil) == .interrupted) // a file from before resuming existed
        precondition(decide(saved: .nan) == .interrupted)
        precondition(decide(saved: now + RideResume.clockSlackMs + 1) == .interrupted)
        precondition(decide(saved: now + 30_000) == .resume)
        // Expiry and an alert in flight win over resuming.
        precondition(decide(expires: now, saved: now - 5_000) == .expired)
        precondition(decide(submission: "pending", expires: now - 1, saved: now - 5_000) == .submissionUnknown)
        precondition(decide(submission: "pending", saved: now - 5_000) == .submissionUnknown)
        print("RideResumeTests passed")
    }
}
