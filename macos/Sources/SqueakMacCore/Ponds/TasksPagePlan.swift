import Foundation

// The Tasks tool's page and popout as rows (DESIGN.md 8.12). The daemon decided the lanes, their order and every sentence
// (`HostTasksView`); this only maps them to what the views draw: it never sorts, filters or words. The two things it does
// own are drawing choices: how many Done cards show before "N more · Show", and short ages ("4m", "2h") from a date.

public struct TasksPagePlan: Equatable, Sendable {
    public enum Lane: String, CaseIterable, Sendable { case needsYou, working, done }

    /// One Duck in the strip.
    public struct DuckRow: Equatable, Identifiable, Sendable {
        public var sessionId: String
        public var name: String
        public var state: HostTasksState
        /// "Fix relay 429 retries"; nil with no Task (idle, or a chat working outside any Task).
        public var title: String?
        public var nowLine: String?
        /// "3 of 5" and its fraction, when the daemon counted steps.
        public var progress: Progress?
        public var since: Date
        public var id: String { sessionId }
    }

    public struct Progress: Equatable, Sendable {
        public var fraction: Double
        public var label: String
    }

    /// One card (the page) or row (the popout).
    public struct Card: Equatable, Identifiable, Sendable {
        public var taskId: String
        public var title: String
        /// The Duck whose thread a click opens; nil for a Task no Duck holds yet.
        public var duckSessionId: String?
        public var duckName: String?
        public var state: HostTasksItem.State
        public var line: String
        public var at: Date
        public var ask: HostTasksAsk?
        public var id: String { taskId }
    }

    public struct Group: Equatable, Identifiable, Sendable {
        public var lane: Lane
        public var title: String
        public var count: Int
        /// The cards shown; the rest are `hidden` behind "N more · Show".
        public var cards: [Card]
        public var hidden: Int
        public var id: Lane { lane }
    }

    public static let doneShownCollapsed = 2

    public var strip: [DuckRow]
    public var groups: [Group]
    public var summary: String
    public var headline: String?

    /// Every lane empty and no Duck: the page says nothing is going on.
    public var isEmpty: Bool { strip.isEmpty && groups.allSatisfy { $0.count == 0 } }

    public static let emptyLine = "Nothing is waiting, working or done yet today."

    /// `showAllDone`: the page's "Show" pressed, or the popout (which lists what it has). Collapsed, Done shows its first few.
    public init(_ view: HostTasksView, showAllDone: Bool = false, doneShown: Int = TasksPagePlan.doneShownCollapsed) {
        strip = view.ducks.map { d in
            DuckRow(sessionId: d.sessionId, name: d.name, state: d.state, title: d.taskTitle, nowLine: d.nowLine,
                    progress: d.steps.flatMap(Self.progress), since: d.since)
        }
        func card(_ i: HostTasksItem) -> Card {
            Card(taskId: i.taskId, title: i.title, duckSessionId: i.duck?.sessionId, duckName: i.duck?.name, state: i.state, line: i.line,
                 at: i.at, ask: i.ask)
        }
        let done = view.lanes.done.map(card)
        let shown = showAllDone ? done : Array(done.prefix(doneShown))
        groups = [
            Group(lane: .needsYou, title: "Needs you", count: view.lanes.needsYou.count, cards: view.lanes.needsYou.map(card), hidden: 0),
            Group(lane: .working, title: "Working", count: view.lanes.working.count, cards: view.lanes.working.map(card), hidden: 0),
            Group(lane: .done, title: "Done today", count: done.count, cards: shown, hidden: done.count - shown.count),
        ]
        summary = view.summary
        headline = view.headline
    }

    private static func progress(_ s: HostTasksSteps) -> Progress? {
        guard s.total > 0 else { return nil }
        return Progress(fraction: min(1, max(0, Double(s.done) / Double(s.total))), label: "\(s.done) of \(s.total)")
    }

    /// "now" under a minute, then "4m", "2h", "3d".
    public static func age(_ date: Date, now: Date) -> String {
        let s = max(0, now.timeIntervalSince(date))
        if s < 60 { return "now" }
        if s < 3600 { return "\(Int(s / 60))m" }
        if s < 86_400 { return "\(Int(s / 3600))h" }
        return "\(Int(s / 86_400))d"
    }
}
