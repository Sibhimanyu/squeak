import Foundation

/// The strip under the chat when a turn, or a Duckling it waits on, has made no progress for minutes (01.11): "No progress
/// for 3 min" with Stop and, on a Squeak chat, Keep waiting. The daemon decides the stall and who owns it (`chatStatus`:
/// the Duck's own, or a silent Duckling's, 01.10a); this only words it and says which buttons show. A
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

    /// What Stop acts on: the Duck's own turn, or the one silent Duckling (its task id).
    public enum Target: Equatable, Sendable {
        case duck
        case duckling(taskId: String)
    }

    public var text: String
    public var actions: [Action]
    public var target: Target = .duck

    /// "No progress for 3 min": whole minutes since `since`, never under the daemon's 3 min threshold, and 3 when the
    /// daemon named no start.
    public static func text(since: Date?, now: Date = Date()) -> String {
        "No progress for \(age(since: since, now: now))"
    }

    /// "Editor page: no progress for 3 min": the stall of one Duckling, said by its title.
    public static func ducklingText(title: String, since: Date?, now: Date = Date()) -> String {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(name.isEmpty ? "Duckling" : name): no progress for \(age(since: since, now: now))"
    }

    private static func age(since: Date?, now: Date) -> String {
        let minutes = since.map { max(3, Int(now.timeIntervalSince($0) / 60)) } ?? 3
        return minutes >= 60 ? "\(minutes / 60) h \(minutes % 60) min" : "\(minutes) min"
    }

    /// The strip for a chat, or nil, judged by the daemon's `chatStatus` alone. A stall belongs to what is silent: the
    /// Duck's own stall (`needsYou.reason == .stalled`, only while its turn is open) stops the Duck; a silent Duckling
    /// (`stalledDuckling`) stops that Duckling. `stall` only words how long the Duck was silent. Keep waiting only exists
    /// on Squeak's own host.
    public static func of(chatStatus: ChatStatus, stall: DaemonStall?, canKeepWaiting: Bool, now: Date = Date()) -> StallStrip? {
        let actions: [Action] = canKeepWaiting ? [.stop, .keepWaiting] : [.stop]
        if chatStatus.needsYou?.reason == .stalled {
            return StallStrip(text: text(since: stall?.since, now: now), actions: actions)
        }
        if let d = chatStatus.stalledDuckling {
            let since = d.since.flatMap(DaemonDate.parse)
            return StallStrip(text: ducklingText(title: d.title, since: since, now: now), actions: actions, target: .duckling(taskId: d.taskId))
        }
        return nil
    }
}
