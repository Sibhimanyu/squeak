import Foundation
import Observation

/// What the Mac knows of work: one `TaskView` per Task and one `DuckView` per Duck, exactly as the daemon's WorkState reads them.
/// Filled from a Room page's tasks (`RoomTask.work`) and replaced by `work` frames. Surfaces read ONLY this: the card, the thread,
/// the sidebar and the Dashboard draw a view and decide nothing.
///
/// Order is the daemon's `version`: a view that is not newer than the one held is dropped, so a frame that arrives late, or a page
/// read that began before the frame, never takes a newer state back. Replacing is whole (a view is a snapshot, not a patch).
@MainActor @Observable
public final class WorkStore {
    /// The app's one store (a Room, the sidebar and the thread read the same views).
    public static let shared = WorkStore()

    public private(set) var tasks: [String: Work.TaskView] = [:]
    public private(set) var ducks: [String: Work.DuckView] = [:]

    public init() {}

    public func task(_ id: String) -> Work.TaskView? { tasks[id] }
    public func duck(_ id: String) -> Work.DuckView? { ducks[id] }

    /// The Duck whose chat this is.
    public func duck(sessionId: String) -> Work.DuckView? { ducks.values.first { $0.sessionId == sessionId } }

    /// A Pond's Tasks, most recently changed first.
    public func tasks(inPond pond: String) -> [Work.TaskView] {
        tasks.values.filter { $0.pond == pond }.sorted { $0.changedAt != $1.changedAt ? $0.changedAt > $1.changedAt : $0.id < $1.id }
    }

    /// A Pond's Ducks, most recently changed first.
    public func ducks(inPond pond: String) -> [Work.DuckView] {
        ducks.values.filter { $0.pond == pond }.sorted { $0.changedAt != $1.changedAt ? $0.changedAt > $1.changedAt : $0.id < $1.id }
    }

    /// Takes a frame; true when it changed what the store holds.
    @discardableResult
    public func apply(_ frame: Work.Frame) -> Bool {
        switch frame {
        case .task(let v): apply(task: v)
        case .duck(let v): apply(duck: v)
        }
    }

    @discardableResult
    public func apply(task view: Work.TaskView) -> Bool {
        if let held = tasks[view.id], held.version >= view.version { return false }
        tasks[view.id] = view
        return true
    }

    @discardableResult
    public func apply(duck view: Work.DuckView) -> Bool {
        if let held = ducks[view.id], held.version >= view.version { return false }
        ducks[view.id] = view
        return true
    }

    /// The Tasks of a Room page (each one's `work`, when the daemon sent it); the newer version wins for each.
    public func load(tasks items: [RoomTask]) {
        for item in items { if let v = item.work { apply(task: v) } }
    }

    /// Drops a Task or Duck the daemon no longer lists.
    public func forget(task id: String) { tasks[id] = nil }
    public func forget(duck id: String) { ducks[id] = nil }

    /// Everything a Pond held: used when that Pond goes away.
    public func forget(pond: String) {
        tasks = tasks.filter { $0.value.pond != pond }
        ducks = ducks.filter { $0.value.pond != pond }
    }

    // MARK: Reads the surfaces draw (no rule of their own: each is one field of one view)

    /// A Duck is working by the one rule (open turn or a running Duckling), whatever started it.
    public func isWorking(duck id: String) -> Bool { ducks[id]?.working ?? false }

    /// What a Duck waits on a person for, if anything.
    public func need(ofDuck id: String) -> Work.Need? { ducks[id]?.need }
}
