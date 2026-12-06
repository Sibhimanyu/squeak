import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the Stage (DESIGN.md "Stage"), compared by eye with `.context/stage/stills`: the real `StageView` (header, the
/// prompt bar / chat drawer card, the moment chips) in the real Pond centre next to the real right rail, drawn in an NSWindow that is
/// never ordered front and read back with `cacheDisplay`. Nothing appears on any screen; no daemon, host or file of the live machine is
/// touched (capture mode, the host port pointed at a closed one, a chat held with no follow behind it).
///
/// The WORK area is a stand-in for the viewers that need the daemon (a diff, a canvas, a document): fixture content built here, not the
/// real viewers. Everything around it is the app's own code.
///
/// Skipped unless SQUEAK_STAGE_SNAPSHOTS=1. PNGs go to SQUEAK_STAGE_SHOTS_DIR (default: .context/stage/shots in the lilongwe workspace).
@MainActor
final class StageSnapshotTests: XCTestCase {
    private static let size = CGSize(width: 1440, height: 900)
    private static var shot = 0
    private static let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_STAGE_SHOTS_DIR"]
            ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/lilongwe/.context/stage/shots"
    }

    // MARK: Fixtures

    private static func fixtureKey() -> SessionKey {
        SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + "bean-session")
    }

    private static let sibhi = TimelineAuthor(id: "u-sibhi", name: "Sibhi")

    private static func events(working: Bool) -> [TimelineEvent] {
        var events: [TimelineEvent] = []
        var seq = 1
        func add(_ body: TimelineEvent.Body) {
            events.append(TimelineEvent(seq: seq, at: Date().addingTimeInterval(Double(seq - 12) * 8), body: body))
            seq += 1
        }
        add(.turnStarted(
            turnId: "t1", promptMessageId: "native-1", clientNonce: nil, text: "Redesign the report sheet footer", author: Self.sibhi,
            queuedId: nil, auto: false))
        add(.replyDone(
            turnId: "t1", messageId: "m1", blockKey: "b1", text: "First pass is on the canvas: the old footer, and one that grows. Take a look."))
        add(.step(TimelineStepEvent(
            turnId: "t1", stepId: "s1", kind: .steer, label: "also let the footer wrap to two lines",
            detail: ["text": .string("also let the footer wrap to two lines")], status: .done, author: Self.sibhi)))
        add(.replyDone(
            turnId: "t1", messageId: "m2", blockKey: "b2",
            text: "On it. I will let the footer wrap to two lines and move the buttons under the caption."))
        add(.step(TimelineStepEvent(
            turnId: "t1", stepId: "e1", kind: .tool, label: "Figcraft move_frame(footer, y: -48)", detail: ["name": .string("Edit")], status: .done)))
        add(.replyDone(turnId: "t1", messageId: "m3", blockKey: "b3", text: "Two layouts work for the buttons. I put the choice on the bar."))
        if !working { add(.turnEnded(turnId: "t1", outcome: .done, error: nil, replyMessageId: "m3")) }
        return events
    }

    private enum Moment { case none, question, approval, result }

    private static func moment(_ kind: Moment) -> WorkMoment? {
        switch kind {
        case .none: nil
        case .question:
            .question(
                requestId: "r1", text: "Two lines of caption push the buttons around. Stack Send over Cancel, or keep them side by side?",
                options: ["Stack Send over Cancel", "Keep side by side"], freeText: true, answered: nil)
        case .approval: .approval(requestId: "r2", text: "Bean needs your OK to run a command", command: "swift test --filter ReportSheetTests", answered: nil)
        case .result:
            .result(
                pr: WorkMoment.PR(number: 214, url: "https://github.com/x/y/pull/214", state: .open), diffstat: .init(files: 2, added: 12, removed: 4),
                tests: .init(passed: 128, failed: 0, label: "128 passed"), release: nil, summary: "Report sheet: size the footer to its content", shipped: nil)
        }
    }

    private static func card(_ kind: Moment, working: Bool) -> WorkCard {
        let status: WorkCardStatus = working ? .working : (kind == .result ? .done : (kind == .none ? .waiting : .asking))
        return WorkCard(
            id: "task-1", postId: "post-1", title: "Redesign the report sheet footer",
            askedBy: WorkPerson(kind: .person, id: "u-sibhi", name: "Sibhi"),
            duck: WorkDuck(duckId: "duck-bean", name: "Bean", sessionId: "bean-session"), status: status, stepCount: 6,
            currentStep: working ? "Restacking Send over Cancel" : nil, startedAt: Int64((Date().timeIntervalSince1970 - 100) * 1000),
            moment: moment(kind), outcomeText: kind == .result ? "PR #214 is up: the footer grows with its content. 128 tests pass." : nil)
    }

    // MARK: Stand-in work

    private func phone(_ title: String, _ body: String, accent: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("9:41").font(.system(size: 9, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(verbatim: title).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(verbatim: body).font(.system(size: 9)).foregroundStyle(Theme.muted)
            Spacer()
            HStack(spacing: 6) {
                Text("Cancel").font(.system(size: 9)).padding(.horizontal, 8).padding(.vertical, 4)
                    .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Theme.lineStrong))
                Text("Send report").font(.system(size: 9, weight: .semibold)).foregroundStyle(.black)
                    .padding(.horizontal, 8).padding(.vertical, 4).background(Theme.duck, in: RoundedRectangle(cornerRadius: 4))
            }
        }
        .foregroundStyle(Theme.ink)
        .padding(14).frame(width: 218, height: 425, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(accent ? Color.blue.opacity(0.7) : Theme.line))
    }

    /// The Figcraft render stand-in: four phone frames drawn here, written to a temp PNG and shown by the real `StageFigcraftView`.
    private func figcraftRender() throws -> FigcraftState.Render {
        let strip = HStack(spacing: 30) {
            phone("Report a problem", "What happened?")
            phone("Report a problem", "What happened?", accent: true)
            phone("Report sent", "Thanks. We will reply in the app, usually within a day.")
            phone("You're offline", "Your report is saved. It will send when you are back online.")
        }
        .padding(30).background(Theme.bg)
        let renderer = ImageRenderer(content: strip.environment(\.colorScheme, .dark))
        renderer.scale = 2
        let image = try XCTUnwrap(renderer.nsImage)
        let tiff = try XCTUnwrap(image.tiffRepresentation)
        let png = try XCTUnwrap(NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]))
        let dir = NSTemporaryDirectory() + "squeak-stage-snap"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let path = dir + "/report-sheet.png"
        try png.write(to: URL(fileURLWithPath: path))
        return FigcraftState.Render(file: "/tmp/heresay/report-sheet.fig", renderPath: path, renderedAt: Self.t0)
    }

    private func diffLine(_ n: String, _ sign: String, _ text: String, _ tint: Color) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: n).frame(width: 40, alignment: .trailing).foregroundStyle(Theme.subtle)
            Text(verbatim: sign).frame(width: 24).foregroundStyle(sign == "+" ? Theme.success : (sign == "\u{2212}" ? Theme.negative : Theme.subtle))
            Text(verbatim: text).foregroundStyle(Theme.ink)
            Spacer()
        }
        .font(.system(size: 12, design: .monospaced)).frame(height: 22).background(tint)
    }

    private func diffFile(_ name: String, _ stat: String) -> some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "doc").font(.system(size: 11)).foregroundStyle(Theme.muted)
                Text(verbatim: name).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink)
                Spacer()
                Text(verbatim: stat).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.success)
            }
            .padding(.horizontal, 14).frame(height: 36).background(Theme.surfaceRaised)
            diffLine("18", " ", "    var body: some View {", .clear)
            diffLine("19", "\u{2212}", "        HStack { actions }.frame(height: 44)", Theme.negative.opacity(0.14))
            diffLine("20", "\u{2212}", "        .padding(.bottom, 8)", Theme.negative.opacity(0.14))
            diffLine("19", "+", "        ViewThatFits(in: .horizontal) {", Theme.success.opacity(0.14))
            diffLine("20", "+", "            HStack(alignment: .top) { caption; Spacer(); actions }", Theme.success.opacity(0.14))
            diffLine("21", "+", "            VStack(alignment: .trailing, spacing: 10) { caption; actions }", Theme.success.opacity(0.14))
            diffLine("22", "+", "        }", Theme.success.opacity(0.14))
            diffLine("23", "+", "        .frame(minHeight: 44)", Theme.success.opacity(0.14))
            diffLine("21", " ", "    }", .clear)
        }
        .background(Theme.bg).clipShape(RoundedRectangle(cornerRadius: 8)).overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.line))
    }

    private func diffWork() -> some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Changes").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink)
                    Spacer()
                    Text("+12").foregroundStyle(Theme.success); Text("\u{2212}4").foregroundStyle(Theme.negative)
                }
                .font(.system(size: 12, design: .monospaced))
                Text("ReportSheetFooter.swift").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink)
                    .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Theme.selected, in: RoundedRectangle(cornerRadius: 8))
                Text("ReportSheetView.swift").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.muted).padding(8)
                Spacer()
            }
            .padding(14).frame(width: 268).overlay(alignment: .trailing) { Rectangle().fill(Theme.line).frame(width: 1) }
            VStack(spacing: 18) {
                diffFile("ReportSheetFooter.swift", "+5 \u{2212}2")
                diffFile("ReportSheetView.swift", "+7 \u{2212}2")
                Spacer()
            }
            .padding(28)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg)
    }

    private func documentWork() -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Squeak 0.2.55").font(.system(size: 30, weight: .semibold)).foregroundStyle(Theme.ink)
            Text("Release notes \u{00B7} drafted by Pip").font(.system(size: 12)).foregroundStyle(Theme.muted)
            Text("What is new").font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.ink).padding(.top, 14)
            Text("\u{2022} The report sheet footer now grows with its content, so Send is never half hidden on a small screen.")
                .font(.system(size: 14)).foregroundStyle(Theme.ink)
            Text("\u{2022} Dashboard Ducks list shows working Ducks first.").font(.system(size: 14)).foregroundStyle(Theme.ink)
            Text("Fixed").font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.ink).padding(.top, 14)
            Text("The Send button no longer clips when the caption wraps to two lines.").font(.system(size: 14)).foregroundStyle(Theme.ink)
            Text("Upgrading").font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.ink).padding(.top, 14)
            Text("Sparkle will offer the update within the hour. No settings are changed.").font(.system(size: 14)).foregroundStyle(Theme.ink)
        }
        .padding(56).frame(width: 680, alignment: .leading).frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 12)).padding(.top, 36)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg)
    }

    // MARK: Scene

    private func settle(_ host: NSView, passes: Int = 16) async {
        for _ in 0..<passes {
            host.layoutSubtreeIfNeeded()
            CATransaction.flush()
            try? await Task.sleep(for: .milliseconds(60))
        }
    }

    private func write(_ host: NSView, as name: String) throws {
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        rep.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: "\(outDir())/\(name).png"))
    }

    private struct Scene: View {
        let stage: StageModel
        let workspace: PondWorkspace
        let scope: WorkPaneScope
        let standIn: (StageWork) -> AnyView?
        var body: some View {
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Pond").font(.system(size: 11)).foregroundStyle(Theme.subtle)
                    Text("heresay").font(.system(size: 14)).foregroundStyle(Theme.ink)
                    Text("Ducks").font(.system(size: 11)).foregroundStyle(Theme.subtle).padding(.top, 10)
                    Text("Bean").font(.system(size: 14)).foregroundStyle(Theme.ink)
                    Text("Pip").font(.system(size: 14)).foregroundStyle(Theme.ink)
                    Spacer()
                }
                .padding(20).frame(width: 260, alignment: .topLeading).background(Theme.sidebar)
                .overlay(alignment: .trailing) { Rectangle().fill(Theme.line).frame(width: 1) }
                StageHost(workspace: workspace)
                WorkPaneRail(scope: scope)
            }
            .environment(\.stageWorkStandIn, standIn)
        }
    }

    private func render(
        name: String, work: StageWork, moment: Moment, working: Bool, drawerOpen: Bool, standIn: @escaping (StageWork) -> AnyView?
    ) async throws {
        setenv("SQUEAK_MAC_CAPTURE", "1", 1)
        setenv("SQUEAK_HOST_PORT", "1", 1)
        let model = AppModel()
        let project = try JSONDecoder().decode(
            NativeProject.self, from: Data(#"{"id":"proj","name":"heresay","rootPath":"/tmp/heresay","defaultBranch":"main"}"#.utf8))
        PondsModel.shared.useDemoDirectory([project])
        PondsModel.shared.projects = [project]
        let pond = PondsModel.shared.key(forProject: "proj")
        let workspace = try XCTUnwrap(PondWorkspace(pond: pond))
        let status = ChatStatus(working: working, busy: working, needsYou: moment == .question || moment == .approval ? .init(reason: .question) : nil, recent: true)
        let session = HostSession(
            key: Self.fixtureKey(), title: "Bean", agent: "claude", state: working ? .working : .idle,
            lastActivityAt: Self.t0, replyTarget: Self.fixtureKey().hostSessionId, hostSessionId: Self.fixtureKey().hostSessionId,
            origin: .squeakManaged, chatStatus: status)
        model.rememberStarted(session)
        let claim = await hold(model: model, session: session, events: Self.events(working: working))
        defer { claim.release() }

        // The Duck's card, as the Room feed holds it.
        let room = PondRoomStore.shared.model(for: "proj")
        Self.shot += 1
        var card = Self.card(moment, working: working)
        card.version = Self.shot
        room.feed.upsert(job: RoomTask(id: card.id, messageId: "post-1", title: card.title, state: working ? .working : .waiting, updatedAt: Int64(Self.shot), card: card))

        model.openPondHome(pond)
        let stage = model.stages.model(for: pond)
        stage.open(StageEntry(work, origin: .room), duck: session.key, app: model)
        // The opening turn passes (the work loads and the Stage claims the Duck's chat).
        try? await Task.sleep(for: .milliseconds(200))
        model.showCachedTimeline(session.key)
        if drawerOpen { stage.openDrawer() }

        let scope = WorkPaneScope.pond(PondWorkScope(key: pond, projectId: "proj", name: "heresay", root: "/tmp/heresay"))
        let view = Scene(stage: stage, workspace: workspace, scope: scope, standIn: standIn)
            .frame(width: Self.size.width, height: Self.size.height)
            .environment(\.colorScheme, .dark)
            .environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared)
            .environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice)
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = NSRect(origin: .zero, size: Self.size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host   // never ordered front: nothing reaches a screen
        await settle(host)
        try write(host, as: name)
        window.contentView = nil
        stage.dismiss(app: model)
    }

    private func hold(model: AppModel, session: HostSession, events: [TimelineEvent]) async -> ChatFollowers.Claim {
        let key = session.key
        let source = FixtureSource(page: TimelinePage(events: events, lastSeq: events.last?.seq ?? 0, hasEarlier: false))
        let sync = ChatSync(key: key, source: source)
        await sync.open()
        await sync.settled()
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:1")!, tokenProvider: { nil })
        let live = ChatLive(
            key: key, agent: "Claude", source: NativeChatLiveSource(adapter: NativeAdapter(host: host), host: host, session: session), sync: sync)
        let claim = model.native.followers.claimStatic(key, info: nil, card: nil, make: { live })
        let run = claim.chat.bind(live)
        claim.chat.apply(.timeline(.event), of: live, run: run)
        live.close()
        model.native.timelineCache.remember(sync.timeline, for: key)
        model.showCachedTimeline(key)
        _ = model.native.warmGate.shouldWarm(key)
        return claim
    }

    // MARK: Tests

    func testStageStills() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_STAGE_SNAPSHOTS"] == "1", "set SQUEAK_STAGE_SNAPSHOTS=1 to render the Stage stills")
        let canvasPath = "/tmp/heresay/report-sheet.fig"
        let canvas = StageWork.artifact(pond: PondsModel.shared.key(forProject: "proj"), path: canvasPath)
        let figRender = try figcraftRender()
        func figcraft(editing: Bool) -> (StageWork) -> AnyView? {
            { work in
                guard case .artifact = work else { return nil }
                return AnyView(
                    StageFigcraftView(
                        render: figRender, openApp: "Figcraft", title: "report-sheet.fig", duckName: "Bean", duckSeed: "bean-session",
                        editing: editing ? StageFigcraftPlan.editingText(duckName: "Bean") : nil
                    ) {})
            }
        }
        let changes = StageWork.changes(session: Self.fixtureKey().stringValue, path: nil, stream: nil)
        let diff: (StageWork) -> AnyView? = { _ in AnyView(self.diffWork()) }
        let doc: (StageWork) -> AnyView? = { _ in AnyView(self.documentWork()) }

        try await render(name: "stage-2-fid", work: canvas, moment: .none, working: false, drawerOpen: false, standIn: figcraft(editing: false))
        try await render(name: "stage-3-fid", work: canvas, moment: .none, working: true, drawerOpen: false, standIn: figcraft(editing: true))
        try await render(name: "stage-4-fid", work: canvas, moment: .question, working: false, drawerOpen: false, standIn: figcraft(editing: false))
        try await render(name: "stage-5-fid", work: canvas, moment: .none, working: true, drawerOpen: true, standIn: figcraft(editing: true))
        try await render(name: "stage-6-fid", work: changes, moment: .none, working: true, drawerOpen: false, standIn: diff)
        try await render(name: "stage-7-fid", work: changes, moment: .result, working: false, drawerOpen: false, standIn: diff)
        try await render(
            name: "stage-9-fid", work: .artifact(pond: PondsModel.shared.key(forProject: "proj"), path: "/tmp/heresay/Release notes 0.2.55.md"),
            moment: .none, working: true, drawerOpen: false, standIn: doc)
        try await render(name: "stage-10-fid", work: changes, moment: .approval, working: false, drawerOpen: false, standIn: diff)
    }
}

private struct FixtureSource: ChatSyncSource {
    let page: TimelinePage
    func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage { page }
    func details(fromPromptSeq: Int) async -> [String: ToolDetail]? { [:] }
}
