import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the Room zoom (DESIGN.md "Zoom (the card grown)"): the real `DuckChatCard` (header, the real transcript
/// `NativeTurnsContent` through `SessionDetail`, the real composer) over a dimmed Room column, drawn in an NSWindow that is never
/// ordered front and read back with `cacheDisplay`. Nothing appears on any screen; no daemon, host or file of the live machine
/// is touched (capture mode, the host port pointed at a closed one, a chat held with no follow behind it).
///
/// Skipped unless SQUEAK_ZOOM_SNAPSHOTS=1. PNGs go to SQUEAK_ZOOM_SHOTS_DIR (default: .context/stage/shots in the worktree).
@MainActor
final class ZoomSnapshotTests: XCTestCase {
    // MARK: Fixture

    private static let size = CGSize(width: 1440, height: 900)
    private static let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    private static func fixtureKey() -> SessionKey {
        SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + "bean-session")
    }

    private static let sibhi = TimelineAuthor(id: "u-sibhi", name: "Sibhi")

    private static func events(steering: Bool) -> [TimelineEvent] {
        var events: [TimelineEvent] = []
        var seq = 1
        func add(_ body: TimelineEvent.Body) {
            events.append(TimelineEvent(seq: seq, at: Date().addingTimeInterval(Double(seq - 12) * 8), body: body))
            seq += 1
        }
        func tool(_ id: String, _ name: String, _ label: String, _ status: TimelineStepStatus = .done) {
            add(.step(TimelineStepEvent(turnId: "t1", stepId: id, kind: .tool, label: label, detail: ["name": .string(name)], status: status)))
        }
        add(.turnStarted(
            turnId: "t1", promptMessageId: "native-1", clientNonce: nil, text: "Fix the footer cutoff in the report sheet", author: Self.sibhi,
            queuedId: nil, auto: false))
        add(.replyDone(
            turnId: "t1", messageId: "m1", blockKey: "b1",
            text: "Found it. The footer is pinned at a fixed 44pt and ignores the bottom safe area, so a second line of text is clipped. I will let it size to its content."))
        tool("e1", "Edit", "Edit ReportSheetFooter.swift")
        tool("e2", "Edit", "Edit ReportSheetView.swift")
        tool("b1", "Bash", "Run swift test --filter ReportSheetTests")
        tool("r1", "Read", "Read ReportSheetTests.swift")
        add(.replyDone(
            turnId: "t1", messageId: "m2", blockKey: "b2", text: "Those pass, but none of them wraps the footer to two lines. Checking that case is covered."))
        tool("b2", "Bash", "Run macos/scripts/test.sh", steering ? .running : .done)
        if steering {
            add(.step(TimelineStepEvent(
                turnId: "t1", stepId: "s1", kind: .steer, label: "also check the two-line footer case",
                detail: ["text": .string("also check the two-line footer case")], status: .done, author: Self.sibhi)))
        } else {
            add(.turnEnded(turnId: "t1", outcome: .done, error: nil, replyMessageId: "m2"))
        }
        return events
    }

    private static func details() -> [String: ToolDetail] {
        func line(_ k: InlineDiffLine.Kind, _ n: Int?, _ s: String) -> InlineDiffLine { InlineDiffLine(kind: k, number: n, text: s) }
        return [
            "e1": .diff(path: "ReportSheetFooter.swift", lines: [
                line(.context, 11, "    var body: some View {"),
                line(.removed, 12, "        HStack { actions }.frame(height: 44)"),
                line(.added, 12, "        HStack(alignment: .top) { actions }"),
                line(.added, 13, "            .frame(minHeight: 44)"),
                line(.added, 14, "            .padding(.bottom, insets.bottom)"),
            ]),
            "e2": .diff(path: "ReportSheetView.swift", lines: [
                line(.removed, 30, "        VStack { form; Spacer(); ReportSheetFooter() }"),
                line(.added, 30, "        form"),
                line(.added, 31, "            .safeAreaInset(edge: .bottom) { ReportSheetFooter() }"),
            ]),
            "b1": .output(command: "swift test --filter ReportSheetTests", tail: ["Executed 6 tests, with 0 failures", "6 passed, 0 failed"], succeeded: true),
        ]
    }

    private static func card(steering: Bool) -> WorkCard {
        WorkCard(
            id: "task-1", postId: "post-1", title: "Fix the footer cutoff in the report sheet",
            askedBy: WorkPerson(kind: .person, id: "u-sibhi", name: "Sibhi"),
            duck: WorkDuck(duckId: "duck-bean", name: "Bean", sessionId: "bean-session"), status: steering ? .working : .asking,
            stepCount: 8, currentStep: "Running macos/scripts/test.sh", startedAt: Int64((Date().timeIntervalSince1970 - 100) * 1000))
    }

    private static func question() -> NativeCard {
        let q = QuestionCardModel(
            question: "Should the footer also grow on iPad, or only on the 13-inch layout?",
            options: [.init(title: "Both layouts", recommended: true), .init(title: "13-inch only")])
        return NativeCard(
            id: "q1", kind: .question, approval: nil, plan: nil, question: q, questionModels: [q], questionTexts: [q.question], multiSelect: false)
    }

    /// The Room behind the dim: a few rows of a channel, so the dimmed column is recognisable.
    private struct RoomBackdrop: View {
        var body: some View {
            HStack(spacing: 0) {
                Rectangle().fill(Theme.bg).frame(width: 260).overlay(alignment: .trailing) { Rectangle().fill(Theme.line).frame(width: 1) }
                VStack(alignment: .leading, spacing: 0) {
                    RoomRow(first: true, avatar: { PersonAvatar(name: "Asha", size: CGFloat(RoomRowPlan.avatar)) }, at: 1_700_000_000_000, header: {
                        RoomNameLine(tag: nil, at: 1_700_000_000_000) { Text("Asha").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink) }
                    }, content: { RoomRowBody(text: "Morning. The report sheet cuts off its footer on my 13-inch screen. The Send button is half hidden.") })
                    RoomRow(first: true, avatar: { PersonAvatar(name: "Dev", size: CGFloat(RoomRowPlan.avatar)) }, at: 1_700_000_120_000, header: {
                        RoomNameLine(tag: nil, at: 1_700_000_120_000) { Text("Dev").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink) }
                    }, content: { RoomRowBody(text: "Same here. The Sparkle appcast for 0.2.55 is ready whenever you are.") })
                }
                .roomColumn(padded: true).padding(.top, 60)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
            .background(Theme.bg)
        }
    }

    /// The zoom layer's own structure (`RoomZoomLayer.body`): the dim, then the card in the Room's column, top 12 and bottom 14.
    private struct ZoomScene: View {
        let session: HostSession
        let card: WorkCard
        let presentation: ZoomPresentation
        var body: some View {
            ZStack {
                RoomBackdrop()
                if presentation == .zoomOverlay {
                    Theme.bg.opacity(0.78)
                    HStack(spacing: 0) {
                        Color.clear.frame(width: 260)
                        GeometryReader { geo in
                            DuckChatCard(
                                session: session, source: .card(card), projectId: "proj", presentation: .zoomOverlay, onCollapse: {}, onDismiss: {}
                            )
                            .frame(width: geo.size.width, height: geo.size.height)
                        }
                        .padding(.top, 12).padding(.bottom, 14)
                        .roomColumn(padded: true)
                    }
                }
            }
        }
    }

    // MARK: Rendering

    private func settle(_ host: NSView, passes: Int = 20) {
        for _ in 0..<passes {
            host.layoutSubtreeIfNeeded()
            CATransaction.flush()
            RunLoop.current.run(until: Date().addingTimeInterval(0.04))
        }
    }

    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_ZOOM_SHOTS_DIR"]
            ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/lilongwe/.context/stage/shots"
    }

    private func write(_ host: NSView, as name: String) throws {
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        rep.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: "\(outDir())/\(name).png"))
    }

    /// One chat held with no follow behind it: the timeline, its details and (for the question shot) the open request.
    private func hold(model: AppModel, session: HostSession, events: [TimelineEvent], card: NativeCard?) async -> ChatFollowers.Claim {
        let key = session.key
        let source = FixtureSyncSource(page: TimelinePage(events: events, lastSeq: events.last?.seq ?? 0, hasEarlier: false), details: Self.details())
        let sync = ChatSync(key: key, source: source)
        await sync.open()
        await sync.settled()
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:1")!, tokenProvider: { nil })
        let live = ChatLive(
            key: key, agent: "Claude", source: NativeChatLiveSource(adapter: NativeAdapter(host: host), host: host, session: session), sync: sync)
        let claim = model.native.followers.claimStatic(key, info: nil, card: card, make: { live })
        let run = claim.chat.bind(live)
        claim.chat.apply(.timeline(.event), of: live, run: run)
        live.close()
        model.native.timelineCache.remember(sync.timeline, for: key)
        model.showCachedTimeline(key)
        _ = model.native.warmGate.shouldWarm(key)
        return claim
    }

    private func render(name: String, steering: Bool, card nativeCard: NativeCard?, presentation: ZoomPresentation) async throws {
        setenv("SQUEAK_MAC_CAPTURE", "1", 1)
        setenv("SQUEAK_HOST_PORT", "1", 1)
        let model = AppModel()
        // The Pond's name comes from the directory (a demo directory: id = project id), as it does in the app.
        let project = try JSONDecoder().decode(NativeProject.self, from: Data(#"{"id":"proj","name":"heresay","rootPath":"/tmp/heresay","defaultBranch":"main"}"#.utf8))
        PondsModel.shared.useDemoDirectory([project])
        let status = ChatStatus(working: steering, busy: steering, needsYou: steering ? nil : .init(reason: .question), recent: true)
        let session = HostSession(
            key: Self.fixtureKey(), title: "Fix the footer cutoff in the report sheet", agent: "claude", state: steering ? .working : .blocked,
            lastActivityAt: Self.t0, replyTarget: Self.fixtureKey().hostSessionId, hostSessionId: Self.fixtureKey().hostSessionId, origin: .squeakManaged, chatStatus: status)
        model.rememberStarted(session)
        let claim = await hold(model: model, session: session, events: Self.events(steering: steering), card: nativeCard)
        defer { claim.release() }
        let work = Self.card(steering: steering)

        let root: AnyView
        switch presentation {
        case .zoomOverlay:
            root = AnyView(ZoomScene(session: session, card: work, presentation: presentation))
        default:
            root = AnyView(
                DuckChatCard(session: session, source: .card(work), projectId: "proj", presentation: presentation, onDismiss: {})
                    .padding(0).background(Theme.bg))
        }
        let view = root
            .environment(\.colorScheme, .dark)
            .environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared)
            .environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice)
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = NSRect(origin: .zero, size: Self.size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host   // never ordered front: nothing reaches a screen
        settle(host)
        try write(host, as: name)
        window.contentView = nil
    }

    func testZoomStills() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_ZOOM_SNAPSHOTS"] == "1", "set SQUEAK_ZOOM_SNAPSHOTS=1 to render the zoom stills")
        try await render(name: "zoom-1-working", steering: true, card: nil, presentation: .zoomOverlay)
        try await render(name: "zoom-2-question-z7", steering: false, card: Self.question(), presentation: .zoomOverlay)
        try await render(name: "zoom-3-fullheight", steering: true, card: nil, presentation: .fullHeight)
    }
}

private struct FixtureSyncSource: ChatSyncSource {
    let page: TimelinePage
    let details: [String: ToolDetail]
    func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage { page }
    func details(fromPromptSeq: Int) async -> [String: ToolDetail]? { details }
}
