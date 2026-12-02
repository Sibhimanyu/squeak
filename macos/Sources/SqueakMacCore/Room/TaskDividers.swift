import Foundation

// Slice 21.4: a Duck's chat shows where a Task began and ended ("Task: Fix timer drift" ... "done"), each linking to the Task's
// thread. The chat's turns carry the thread id of the Task they belong to (`fromRoom.threadId`); a divider is the change of
// that id between neighbouring turns. Pure: the chat view draws what this says.

public struct TaskDivider: Sendable, Equatable {
    public enum Edge: Sendable, Equatable { case start, end }
    public var edge: Edge
    /// The Task card's post id: the thread to open ("View in Room").
    public var threadId: String
    public var title: String
}

public enum TaskDividers {
    /// The dividers that go before the turn at each index of `threadIds` (nil = a turn outside any Task), then one for the end
    /// of a Task still open when the turns run out is not drawn (it is still running). `title` names a thread.
    public static func plan(threadIds: [String?], title: (String) -> String?) -> [[TaskDivider]] {
        var out: [[TaskDivider]] = []
        var current: String?
        for id in threadIds {
            var here: [TaskDivider] = []
            if id != current {
                if let old = current { here.append(TaskDivider(edge: .end, threadId: old, title: title(old) ?? "Task")) }
                if let id { here.append(TaskDivider(edge: .start, threadId: id, title: title(id) ?? "Task")) }
            }
            current = id
            out.append(here)
        }
        return out
    }

    /// "Task: Fix timer drift" at the start, "Fix timer drift: done" at the end.
    public static func words(_ d: TaskDivider) -> String { d.edge == .start ? "Task: \(d.title)" : "\(d.title): done" }

    /// The two zoom links between a thread and the Duck's chat (spec 21).
    public static func openChatWords(duck: String) -> String { "Open \(duck)\u{2019}s chat" }
    public static let viewInRoom = "View in Room"
}
