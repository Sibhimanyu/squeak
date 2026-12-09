import Foundation

// The Task's buttons are the daemon's (`src/native/task-actions.ts`, ADR 0016): the Mac draws the `actions` list a Task item and its
// work card carry, in its order and with its words, and a tap sends the request for that action's id. Only a daemon too old to send
// the list falls back to `LegacyTaskActions`.

/// One button of the daemon's list: `{id, label, order, who}`. Decoded as the daemon sent it; an id this Mac does not know is kept
/// (and drawn by nobody) so a newer daemon's extra actions never break the card.
public struct TaskActionItem: Sendable, Equatable, Hashable, Decodable {
    /// Who may press it. A word this Mac does not know is `other`: offered to nobody.
    public enum Who: String, Sendable, Equatable, Hashable { case owner, member, anyone, other }

    public static let go = "go", newDuck = "new-duck", approvePlan = "approve-plan", `continue` = "continue", resume = "resume"
    public static let pause = "pause", ship = "ship", changes = "changes", retry = "retry", drop = "drop"
    public static let approve = "approve", reroute = "reroute"

    /// The daemon's item with this id that this person may press, or nil (not offered, or not theirs).
    public static func offered(_ id: String, in list: [TaskActionItem], memberView: Bool) -> TaskActionItem? {
        list.first { $0.id == id && $0.offered(memberView: memberView) }
    }

    public var id: String
    public var label: String
    public var order: Int
    public var who: Who

    public init(id: String, label: String, order: Int, who: Who) {
        self.id = id; self.label = label; self.order = order; self.who = who
    }

    private enum CodingKeys: String, CodingKey { case id, label, order, who }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decode(String.self, forKey: .label)
        order = try c.decode(Int.self, forKey: .order)
        who = ((try? c.decode(String.self, forKey: .who)).flatMap(Who.init(rawValue:))) ?? .other
    }

    /// Is this button this person's to press? An Owner's Mac never offers a Member-only one, and a Member never an Owner-only one.
    public func offered(memberView: Bool) -> Bool {
        switch who {
        case .anyone: true
        case .owner: !memberView
        case .member: memberView
        case .other: false
        }
    }

    /// A list as the Mac draws it: the ones this person may press, in the daemon's order.
    public static func drawn(_ list: [TaskActionItem], memberView: Bool) -> [TaskActionItem] {
        list.filter { $0.offered(memberView: memberView) }.sorted { $0.order < $1.order }
    }

    /// The decoded list of a Task item or card; nil when the daemon sent none (a daemon without it), `[]` when it sent an empty one.
    static func decodeList<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> [TaskActionItem]? {
        guard let list = try? c.decode([Failable<TaskActionItem>].self, forKey: key) else { return nil }
        return list.compactMap(\.value)
    }
}

/// THE FALLBACK for a daemon that sends no `actions`: the rules the Mac used to apply itself, ported to the daemon in
/// `src/native/task-actions.ts`. They produce the same list. Delete this enum, and the two `?? LegacyTaskActions` calls, once old
/// daemons are gone.
public enum LegacyTaskActions {
    private static let words: [String: (label: String, order: Int, who: TaskActionItem.Who)] = [
        TaskActionItem.go: ("Go", 10, .owner), TaskActionItem.newDuck: ("New Duck", 20, .owner),
        TaskActionItem.approvePlan: ("Approve plan", 30, .owner), TaskActionItem.continue: ("Continue", 40, .anyone),
        TaskActionItem.resume: ("Resume", 50, .anyone), TaskActionItem.pause: ("Pause", 60, .anyone),
        TaskActionItem.ship: ("Ship it", 70, .owner), TaskActionItem.changes: ("Ask for changes", 80, .anyone),
        TaskActionItem.retry: ("Retry", 90, .anyone), TaskActionItem.drop: ("Drop", 100, .anyone),
    ]
    private static func item(_ id: String) -> TaskActionItem {
        let w = words[id]!
        return TaskActionItem(id: id, label: w.label, order: w.order, who: w.who)
    }

    /// The Task card's buttons (and the work card's, for a Task that is over), from the raw Task.
    public static func of(task: RoomTask) -> [TaskActionItem] {
        if task.state == .dropped { return [] }
        var ids: [String] = []
        let suggested = task.proposed && task.state == .waiting
        let approval = task.state == .waiting && !task.proposed ? task.approvalName : nil
        // Only a working Task is held by a stop (the daemon clears it when the Task ends).
        let stopper = task.state == .working ? task.stoppedBy : nil
        let planReady = task.state == .working && task.planState == "proposed"
        let held = task.paused && (task.state == .waiting || task.state == .working)
        // A three-failure stop is resumed from the card; so is a pause.
        let stuck = task.state == .blocked && task.handedTo != nil && task.needsYouReason != nil
        if suggested {
            // One Suggested card holds the buttons the daemon lists: Go, New Duck only when Go names a Duck. No projection offers Go alone.
            let offered = task.suggestionCard?.buttons ?? [.go]
            if offered.contains(.go) { ids.append(TaskActionItem.go) }
            if offered.contains(.newDuck) { ids.append(TaskActionItem.newDuck) }
        }
        if planReady { ids.append(TaskActionItem.approvePlan) }
        if stopper != nil { ids.append(TaskActionItem.continue) }
        if held || stuck { ids.append(TaskActionItem.resume) }
        else if (task.state == .waiting || task.state == .working) && !task.proposed && approval == nil && stopper == nil { ids.append(TaskActionItem.pause) }
        if let moment = task.card?.moment { ids += of(moment: moment) }
        if task.state != .done { ids.append(TaskActionItem.drop) }
        return ids.map(item).sorted { $0.order < $1.order }
    }

    /// The work card's buttons, from its moment: a result whose pull request is still open offers Ship it (when there is one) and
    /// Ask for changes; a failure offers Retry.
    public static func of(card: WorkCard) -> [TaskActionItem] {
        (card.moment.map(of(moment:)) ?? []).map(item).sorted { $0.order < $1.order }
    }

    private static func of(moment: WorkMoment) -> [String] {
        switch moment {
        case .result(let pr, _, _, _, _, let shipped):
            let settled = shipped != nil || pr?.state == .merged || pr?.state == .closed
            if settled { return [] }
            return pr != nil ? [TaskActionItem.ship, TaskActionItem.changes] : [TaskActionItem.changes]
        case .failure: return [TaskActionItem.retry]
        default: return []
        }
    }
}
