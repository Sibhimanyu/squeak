import Foundation

/// The strip under the chat when a turn, or a Duckling it waits on, has made no progress for minutes (01.11): "No progress
/// for 3 min" with Stop and, on a Squeak chat, Keep waiting. The daemon decides the stall (`chatStatus.needsYou.reason ==
/// .stalled`, one clock for the Duck and its Ducklings, 01.10a); this only words it and says which buttons show. A
/// stalled chat also reads "Stopped responding" in Needs you (`WaitingKind.stalled`). The Duckling row's amber "last
/// update" (23.6) stays on the row; the strip is the one action.
public struct StallStrip: Equatable, Sendable {
    public enum Action: String, Equatable, Sendable, CaseIterable {
        case stop, keepWaiting

        public var title: String {
            switch self {
            case .stop: "Stop"
            case .keepWaiting: "Keep waiting"
            }
        }
    }

    public var text: String
    public var actions: [Action]

    /// "No progress for 3 min": whole minutes since `since`, never under the daemon's 3 min threshold, and 3 when the
    /// daemon named no start (a Duckling-only stall carries none on a native row).
    public static func text(since: Date?, now: Date = Date()) -> String {
        let minutes = since.map { max(3, Int(now.timeIntervalSince($0) / 60)) } ?? 3
        let age = minutes >= 60 ? "\(minutes / 60) h \(minutes % 60) min" : "\(minutes) min"
        return "No progress for \(age)"
    }

    /// The strip for a chat, or nil. A row with a `chatStatus` is judged by it alone (so a Duckling-only stall shows it);
    /// an older daemon's row falls back to its `stalled` field. Keep waiting only exists on Squeak's own host.
    public static func of(chatStatus: ChatStatus?, stall: DaemonStall?, canKeepWaiting: Bool, now: Date = Date()) -> StallStrip? {
        let stalled = chatStatus.map { $0.needsYou?.reason == .stalled } ?? (stall != nil)
        guard stalled else { return nil }
        return StallStrip(text: text(since: stall?.since, now: now), actions: canKeepWaiting ? [.stop, .keepWaiting] : [.stop])
    }
}
