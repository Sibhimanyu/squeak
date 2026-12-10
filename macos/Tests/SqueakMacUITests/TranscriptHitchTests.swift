import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Scroll-hitch harness for the real transcript. A 2,000-event Duck chat (about 100 turns of prompt, tool steps, a thought,
/// a reply and an end) is laid out by `NativeTurnsContent`, the view the app draws a native chat with, inside the same
/// ScrollView + follow driver + measured viewport the chat page uses, in an NSWindow that is never ordered front (nothing
/// appears on any screen). The scroll view is then moved programmatically, one 120 Hz frame's worth at a time, and every
/// frame's main-thread cost (clip scroll, SwiftUI graph update and layout, Core Animation flush, display) is recorded.
///
/// Headless limits: a window that is not on screen has no display link and no render server, so the GPU/compositor share of
/// a frame is not measured; what is measured is the main-thread work that, on screen, decides whether a frame is missed
/// (the profile in `perf/scroll-time-profile.txt` is 98% main thread). Numbers depend on machine load; a run under
/// `taskpolicy -b` is slower than a foreground one, so compare before and after on the same footing. The result is written to
/// /tmp/squeak-hitch-<label>.txt (label: env SQUEAK_HITCH_LABEL, default "run").
///
/// On demand only: skipped unless SQUEAK_BENCH=1, e.g. `SQUEAK_BENCH=1 macos/scripts/test.sh --filter TranscriptHitchTests`.
@MainActor
final class TranscriptHitchTests: XCTestCase {
    // MARK: Fixture

    static let replies: [String] = [
        "Done. The change is in place and the checks pass.",
        "I read the file and the problem is the cache key: it hashes the path but not the width, so a resize reuses a stale height.\n\nThe fix keys it by both. I added a test beside it.",
        "Here is what changed:\n\n- `Cache.swift` now keys by id, content and width\n- the old `heights` dictionary is gone\n- one regression test\n\nNothing else moved.",
        "## Result\n\nThe loop was in the measurement.\n\n```swift\nfunc height(for key: Key) -> CGFloat? {\n    lock.lock(); defer { lock.unlock() }\n    return heights[key]\n}\n```\n\nThat read is now cheap.",
        "| file | change |\n| --- | --- |\n| A.swift | keyed by width |\n| B.swift | removed |\n\n> Note: the table is generated.\n\n1. build\n2. test\n3. ship",
    ]

    static func timeline(events target: Int) -> TurnTimeline {
        var events: [TimelineEvent] = []
        var seq = 1
        func add(_ body: TimelineEvent.Body) {
            events.append(TimelineEvent(seq: seq, at: Date(timeIntervalSince1970: 1_700_000_000 + Double(seq)), body: body))
            seq += 1
        }
        var turn = 0
        while events.count < target {
            let tid = "t\(seq)"
            add(.turnStarted(turnId: tid, promptMessageId: "p\(turn)", clientNonce: nil, text: "Please look at item \(turn) and fix whatever is wrong with the layout there.", author: nil, queuedId: nil, auto: false))
            add(.step(TimelineStepEvent(turnId: tid, stepId: "\(tid)-think", kind: .thinking, label: "Thinking", status: .done)))
            for i in 0..<14 {
                add(.step(TimelineStepEvent(
                    turnId: tid, stepId: "\(tid)-tool\(i)", kind: .tool, label: i % 3 == 0 ? "Read Sources/File\(i).swift" : "Ran swift build --jobs 4",
                    detail: ["name": .string(i % 3 == 0 ? "Read" : "Bash")], status: .done)))
            }
            add(.replyDone(turnId: tid, messageId: "m\(turn)", blockKey: nil, text: Self.replies[turn % Self.replies.count]))
            add(.turnEnded(turnId: tid, outcome: .done, error: nil, replyMessageId: "m\(turn)"))
            turn += 1
        }
        var t = TurnTimeline()
        t.load(events, hasEarlier: false)
        return t
    }

    struct Harness: View {
        let feed: ChatFeed
        @State private var viewportHeight: CGFloat = 0
        @State private var viewportWidth: CGFloat = 900
        /// the page lays a timeline chat out in a LazyVStack; SQUEAK_HITCH_LAZY=0 measures a plain VStack instead.
        @ViewBuilder private func stack<C: View>(@ViewBuilder _ content: () -> C) -> some View {
            if ProcessInfo.processInfo.environment["SQUEAK_HITCH_LAZY"] != "0" {
                LazyVStack(alignment: .leading, spacing: 0, content: content)
            } else {
                VStack(alignment: .leading, spacing: 0, content: content)
            }
        }
        var body: some View {
            ScrollView {
                stack {
                    NativeTurnsContent(
                        feed: feed, details: [:], me: nil, fadeFrom: nil, followsEnd: false,
                        duck: DuckIdentity(name: "Mallard", colourSeed: "duck-1", agent: "claude"),
                        filesLine: { _ in nil }, stream: nil,
                        message: { m in
                            MessageView(message: m, agentName: "Mallard", canOpenHost: false, agentWorking: false, layout: nil, canAnswer: false, muted: false)
                        },
                        queuedActions: { _ in EmptyView() })
                }
                .padding(.horizontal, 36)
                .frame(maxWidth: 800)
                .frame(maxWidth: .infinity, minHeight: max(0, viewportHeight).rounded(), alignment: .bottom)
                .background(TranscriptFollowDriver(jumpToken: 0, holdPlace: false, memoryKey: "hitch-harness", firstRow: nil, lastRow: nil, onFollowChange: { _ in }))
            }
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
                if HeightGuard.shouldWrite(old: viewportHeight, new: size.height) { viewportHeight = size.height }
                if abs(size.width - viewportWidth) > 0.5 { viewportWidth = size.width }
            }
        }
    }

    // MARK: Measure

    private func scrollView(in root: NSView) -> NSScrollView? {
        if let s = root as? NSScrollView { return s }
        for v in root.subviews { if let s = scrollView(in: v) { return s } }
        return nil
    }

    private func settle(_ host: NSView, passes: Int = 12) {
        for _ in 0..<passes {
            host.layoutSubtreeIfNeeded()
            CATransaction.flush()
            RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        }
    }

    func testScrollingA2000EventDuckChatHasNoHitches() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_BENCH"] == "1", "perf probe: set SQUEAK_BENCH=1")
        let timeline = Self.timeline(events: 2000)
        XCTAssertGreaterThanOrEqual(timeline.turns.count, 100)
        let feed = ChatFeed(timeline)
        // Capture mode is the app's own offline mode: no daemon, no cache file, no hotkeys, nothing of the live machine.
        setenv("SQUEAK_MAC_CAPTURE", "1", 1)
        let model = AppModel()
        let host = NSHostingView(rootView: Harness(feed: feed).environment(model).environment(HistoryModel.shared))
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 700)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.contentView = host   // never ordered front
        let loadStart = CACurrentMediaTime()
        settle(host, passes: 20)
        let loadMs = (CACurrentMediaTime() - loadStart) * 1000
        let sv = try XCTUnwrap(scrollView(in: host), "the transcript's NSScrollView")
        let clip = sv.contentView
        let docH = try XCTUnwrap(sv.documentView).frame.height
        let viewH = clip.bounds.height
        XCTAssertGreaterThan(docH, viewH * 20, "a 2,000-event chat is many screens tall (doc \(docH), view \(viewH))")

        // From the newest end up to the top, 20 pt a frame (a brisk 2,400 pt/s flick at 120 Hz), then back down.
        let step: CGFloat = 20
        var y = max(0, docH - viewH)
        var frames: [Double] = []
        var dir: CGFloat = -1
        let maxFrames = 1200
        while frames.count < maxFrames {
            y += dir * step
            if y <= 0 { y = 0; dir = 1 }
            if y >= docH - viewH { y = docH - viewH; if dir == 1 { break } }
            let t0 = CACurrentMediaTime()
            clip.scroll(to: NSPoint(x: 0, y: y))
            sv.reflectScrolledClipView(clip)
            host.layoutSubtreeIfNeeded()
            CATransaction.flush()
            host.displayIfNeeded()
            // The pointer rests on the transcript while it scrolls: SwiftUI re-hit-tests the rows under it every frame.
            _ = host.hitTest(NSPoint(x: 450, y: 350))
            RunLoop.current.run(mode: .default, before: Date())   // posted notifications and queued graph updates, zero wait
            host.layoutSubtreeIfNeeded()
            CATransaction.flush()
            frames.append((CACurrentMediaTime() - t0) * 1000)
        }
        XCTAssertGreaterThan(frames.count, 200)
        let sorted = frames.sorted()
        func pct(_ p: Double) -> Double { sorted[min(sorted.count - 1, Int(Double(sorted.count) * p))] }
        let over83 = frames.filter { $0 > 8.3 }.count
        let over16 = frames.filter { $0 > 16.0 }.count
        let label = ProcessInfo.processInfo.environment["SQUEAK_HITCH_LABEL"] ?? "run"
        let report = String(
            format: "label=%@ turns=%d events=2000 doc=%.0fpt load=%.0fms frames=%d >8.3ms=%d >16ms=%d p50=%.2f p95=%.2f p99=%.2f max=%.2f (ms)\n",
            label, timeline.turns.count, docH, loadMs, frames.count, over83, over16, pct(0.5), pct(0.95), pct(0.99), sorted.last ?? 0)
        print(report)
        try? report.write(toFile: "/tmp/squeak-hitch-\(label).txt", atomically: true, encoding: .utf8)
        window.contentView = nil
    }
}
