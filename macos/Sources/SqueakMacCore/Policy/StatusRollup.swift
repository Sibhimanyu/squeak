import Foundation

/// A pond's or stream's status at a glance: the same rollup the daemon decides (`activity` + counts in the phone view
/// and `/state.pondStatus`; needs you, then working, then error, else idle). On the Mac the threads' marks are local
/// and instant, so the app folds them with the identical precedence; the daemon's field is read when marks are absent
/// (another Mac's threads). Surfaces draw it and decide nothing more.
public struct StatusRollup: Equatable, Sendable {
    public var state: StreamGlyphState
    public var working: Int
    public var needsYou: Int

    public init(state: StreamGlyphState, working: Int = 0, needsYou: Int = 0) {
        self.state = state; self.working = working; self.needsYou = needsYou
    }

    /// A trivial count over the rows' `chatStatus` (the daemon's own `rollup` word is read where it sends one): the chats
    /// that need the person, the chats that work. Which word wins is the daemon's order (needs you, working, error), drawn
    /// here without a rule of its own: it only reads the counts.
    public static func counting(_ statuses: [ChatStatus?]) -> StatusRollup {
        let needs = statuses.compactMap { $0?.needsYou }
        let failed = needs.filter { $0.reason == .failed }.count
        let waiting = needs.count - failed
        let working = statuses.filter { $0?.needsYou == nil && $0?.working == true }.count
        let state: StreamGlyphState = waiting > 0 ? .waiting : (working > 0 ? .working : (failed > 0 ? .failed : .idle))
        return StatusRollup(state: state, working: working, needsYou: needs.count)
    }

    /// From the daemon's `activity` word (`working`, `needs_you`, `error`, `idle`); nil for a word this app does not know.
    public static func of(activity: String?, working: Int?, needsYou: Int?) -> StatusRollup? {
        let state: StreamGlyphState
        switch activity {
        case "working": state = .working
        case "needs_you": state = .waiting
        case "error": state = .failed
        case "idle": state = .idle
        default: return nil
        }
        return StatusRollup(state: state, working: working ?? 0, needsYou: needsYou ?? 0)
    }

    /// "greenroom, 1 working, 1 needs you" (VoiceOver and tooltip); just the name when nothing is going on.
    public func label(for name: String) -> String {
        var parts = [name]
        if working > 0 { parts.append("\(working) working") }
        if state == .failed, needsYou > 0 { parts.append("\(needsYou) failed") }
        else if needsYou > 0 { parts.append("\(needsYou) needs you") }
        if parts.count == 1, state == .failed { parts.append("failed") }
        return parts.joined(separator: ", ")
    }
}

/// What a pond row shows in its trailing slot (the count's place), so the row never changes size.
public enum PondRowMark: Equatable, Sendable {
    case count(Int)
    case working
    case needsYou(Int)
    case error

    /// Needs you (with its count) wins, then working, then error; idle shows the count as before.
    public static func of(_ rollup: StatusRollup, count: Int?) -> PondRowMark? {
        switch rollup.state {
        case .waiting: .needsYou(max(rollup.needsYou, 1))
        case .working: .working
        case .failed: .error
        case .idle, .unread: count.map(PondRowMark.count)
        }
    }
}

/// The daemon's `ChatRollup` on the wire (`{ activity, working, needsYou }`: a Duck's, a Pond's, a Stream's). Decoded
/// leniently by the caller (`lenient`): a word this app does not know, or a missing field, reads as no rollup (draws nothing).
extension StatusRollup: Decodable {
    private enum CodingKeys: String, CodingKey { case activity, working, needsYou }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let word = try c.decodeIfPresent(String.self, forKey: .activity)
        guard let rollup = Self.of(
            activity: word, working: try? c.decodeIfPresent(Int.self, forKey: .working), needsYou: try? c.decodeIfPresent(Int.self, forKey: .needsYou))
        else { throw DecodingError.dataCorruptedError(forKey: .activity, in: c, debugDescription: "unknown activity") }
        self = rollup
    }
}
