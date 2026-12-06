import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the Tasks tool (lane T): the expanded page and the popout, drawn from demo data like the approved mock
/// (.context/mocks/tasks.png, taskspop.png). The real `TasksPageView`, `TasksPopoutList`, `PopoverChrome` and `PopoutHeaderRow` are
/// drawn in an NSWindow that is never ordered front and read back with `cacheDisplay`. Nothing reaches a screen and no daemon is read.
///
/// Skipped unless SQUEAK_POPOUT_SNAPSHOTS=1. PNGs go to SQUEAK_TASKS_SHOTS_DIR (default: .context/built in the auckland workspace).
@MainActor
final class TasksSnapshotTests: XCTestCase {
    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_TASKS_SHOTS_DIR"]
            ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/auckland/.context/built"
    }

    private func write<V: View>(_ view: V, size: CGSize, as name: String) throws {
        let ground = ZStack { Theme.bg; view }.frame(width: size.width, height: size.height)
            .environment(\.colorScheme, .dark)
        let host = NSHostingView(rootView: ground)
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        rep.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: "\(outDir())/\(name).png"))
        window.contentView = nil
    }

    private static let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func ago(_ minutes: Double) -> Date { Self.now.addingTimeInterval(-minutes * 60) }

    /// The daemon's answer for the mock's Pond.
    private func demo() -> HostTasksView {
        func duck(_ id: String, _ name: String) -> HostTasksItem.DuckRef { .init(sessionId: id, name: name) }
        let needs = [
            HostTasksItem(taskId: "t1", title: "Publish the 2.49.1 Pages", duck: duck("s-roti", "Roti"), state: .needsYou,
                          line: "Roti wants to push to gh\u{2013}pages.", at: ago(4),
                          ask: HostTasksAsk(taskId: "t1", requestId: "r1", kind: .approval)),
            HostTasksItem(taskId: "t2", title: "Which retry budget?", duck: duck("s-kiwi", "Kiwi"), state: .needsYou,
                          line: "A \u{00B7} 3 tries   B \u{00B7} 5 tries (recommended)", at: ago(9),
                          ask: HostTasksAsk(taskId: "t2", requestId: "q1", kind: .question,
                                            options: [.init(key: "A", label: "3 tries"), .init(key: "B", label: "5 tries", recommended: true)])),
        ]
        let working = [
            HostTasksItem(taskId: "t3", title: "Fix relay 429 retries", duck: duck("s-kiwi", "Kiwi"), state: .working,
                          line: "3 of 5 steps \u{00B7} editing relay/retry.ts", at: ago(12), steps: .init(done: 3, total: 5)),
            HostTasksItem(taskId: "t4", title: "Memory topics in the daemon", duck: duck("s-bean", "Bean"), state: .working,
                          line: "4 of 5 steps \u{00B7} running tests", at: ago(31), steps: .init(done: 4, total: 5)),
            HostTasksItem(taskId: "t5", title: "Tidy the Room hover", state: .waiting, line: "The router will give it to a free Duck.", at: ago(2)),
        ]
        let done = [
            HostTasksItem(taskId: "t6", title: "Stage fidelity pass", duck: duck("s-bean", "Bean"), state: .done, line: "Done \u{00B7} PR #898 \u{00B7} 41 steps", at: ago(60),
                          pr: .init(number: 898)),
            HostTasksItem(taskId: "t7", title: "Mac 2.49.1 changelog", duck: duck("s-pip", "Pip"), state: .done, line: "Done \u{00B7} PR #899", at: ago(120),
                          pr: .init(number: 899)),
        ] + (8...11).map { HostTasksItem(taskId: "d\($0)", title: "Earlier task \($0)", state: .done, line: "Done", at: ago(Double($0) * 30)) }
        return HostTasksView(
            ducks: [
                HostTasksDuck(sessionId: "s-kiwi", name: "Kiwi", state: .working, taskTitle: "Fix relay 429 retries", nowLine: "now: editing relay/retry.ts",
                              steps: .init(done: 3, total: 5), since: ago(12)),
                HostTasksDuck(sessionId: "s-roti", name: "Roti", state: .needsYou, taskTitle: "Pages publish", nowLine: "waiting for your OK to push", since: ago(4)),
                HostTasksDuck(sessionId: "s-bean", name: "Bean", state: .working, taskTitle: "Memory topics in the daemon", nowLine: "now: running tests",
                              steps: .init(done: 4, total: 5), since: ago(31)),
                HostTasksDuck(sessionId: "s-pip", name: "Pip", state: .idle, since: ago(120)),
            ],
            lanes: .init(needsYou: needs, working: working, done: done),
            summary: "2 need you \u{00B7} 3 working \u{00B7} 6 done today", headline: "2 need you")
    }

    private func enabled() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_POPOUT_SNAPSHOTS"] == "1", "set SQUEAK_POPOUT_SNAPSHOTS=1")
    }

    private struct PageHolder: View {
        let plan: TasksPagePlan
        let now: Date
        @State private var all = false
        var body: some View { TasksPageView(plan: plan, now: now, showAllDone: $all) }
    }

    func testTasksPage() throws {
        try enabled()
        try write(PageHolder(plan: TasksPagePlan(demo()), now: Self.now), size: CGSize(width: 1146, height: 700), as: "tasks")
    }

    func testTasksPopout() throws {
        try enabled()
        let view = demo()
        let size = PopoutSize.desired(.tasks)
        let popout = PopoverChrome(header: {
            PopoutHeaderRow(symbol: RailTool.tasks.symbol, title: RailTool.tasks.title, status: view.headline, canExpand: true, expand: {}, openAsTab: {})
        }, content: { TasksPopoutList(plan: TasksPagePlan(view, showAllDone: true), now: Self.now) })
            .frame(width: size.width, height: size.height)
        try write(popout.padding(16), size: CGSize(width: size.width + 32, height: size.height + 32), as: "taskspop")
    }
}
