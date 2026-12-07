import Foundation

/// What a launch does with a ride that a process which has since ended left running (#343). Tracking stopped with that process. A ride the
/// rider can still be on comes back and finds the rider again from "Finding your position"; one that is too old, has expired, or had an
/// alert on its way to the system ends as it did before resuming existed. Pure, so the decision has its own tests.
enum RideResume: Equatable {
    /// Rebuild the matcher and track again.
    case resume
    /// The ride ran past its time limit.
    case expired
    /// An alert was being handed to the system when the process ended: whether it went out is unknown, and it is never sent twice.
    case submissionUnknown
    /// The ride went untracked too long for the rider to still be on it, or its last save time can't be trusted.
    case interrupted

    /// How long a ride may go untracked and still come back. Past this the rider has most likely left the bus, and a ride that resumed
    /// would sit at "Finding your position" until it expired, which ends with no card.
    static let windowMs: Double = 30 * 60_000
    /// A save stamped this far ahead of the clock means the clock moved; the gap is unknown.
    static let clockSlackMs: Double = 60_000

    /// `savedAtMs`: when the ride was last saved while tracking (absent from files written before resuming existed).
    static func decide(submission: String?, expiresAtMs: Double, savedAtMs: Double?, now: Double) -> RideResume {
        if submission == "pending" { return .submissionUnknown }
        if expiresAtMs <= now { return .expired }
        guard let saved = savedAtMs, saved.isFinite, saved <= now + clockSlackMs, now - saved <= windowMs else { return .interrupted }
        return .resume
    }
}
