import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "Zoom header": the right-hand side of the zoom layer's one header row (the back button and title are the layer's own).
// It carries what the retired Duck subheader did, from the same sources, and decides nothing: `ZoomHeaderPlan` (SqueakMacCore)
// says what shows. Flow per control: a Stream chip opens the rail's Changes list narrowed to that Stream; the Git cluster
// commits, pushes, opens a pull request or merges; the shield lists what this chat may do without asking; the ⋯ menu holds
// Open in, sharing the chat with a shared Pond, Close and Delete Duck. Close folds the zoom back, then rests the Duck.

struct ZoomHeaderTrail: View {
    let room: PondRoomModel
    let session: HostSession
    let target: ZoomHeaderPlan.Target
    @Environment(PondsModel.self) private var pondsModel
    @Environment(AppModel.self) private var model
    @AppStorage(ContextMeter.key) private var contextMeterOn = true

    private var pondKey: String? { model.duckPondKey(session) }
    private var branch: String? { session.branch.flatMap { $0.isEmpty ? nil : $0 } }
    private var duckChrome: DuckHeaderChrome {
        let row = model.duckRow(session)
        return DuckHeaderChrome.of(branch: model.gitStatus(session)?.branch ?? row.branch, isMain: row.isMain, membership: model.focus.access)
    }

    /// The Streams this Duck is in, from the host's roster (join order).
    private var duckStreams: [RoomStream] {
        RoomRosterStore.shared.model(for: room.projectId).list.first { $0.id == session.duckId }?.streams ?? []
    }

    private var share: (pondId: String, hostId: String)? {
        guard let pondKey, let pond = pondsModel.pond(key: pondKey), let hostId = model.hostId(session) else { return nil }
        let detail = pondsModel.details[pond.id]
        let chrome = pondsModel.chrome(key: pondKey)
        let offered = ShareDuckRule.offered(
            sharedPond: !pond.local, canMessage: chrome.can.allows(.startDuck), hostId: hostId,
            sharedSessionIds: Set((detail?.threads ?? []).compactMap(\.sessionId)))
        return offered ? (pond.id, hostId) : nil
    }

    private var plan: ZoomHeaderPlan {
        ZoomHeaderPlan(
            .init(
                target: target, showsCode: model.focus.access.showsCode, streams: duckStreams, contextPercent: session.contextPercent,
                contextMeterOn: contextMeterOn, isSqueakChat: session.source == .squeak, ducksMode: model.ducksMode,
                showsCreatePR: duckChrome.showsCreatePR, hasBranch: branch != nil,
                hasFolder: session.cwd.map { FileManager.default.fileExists(atPath: $0) } ?? false, canShare: share != nil,
                offersOpenIn: OpenInItems.isOffered(session, model: model), hasDuckLife: model.hasDuckLife(session),
                isOpen: model.isOpen(session)))
    }

    var body: some View {
        let plan = plan
        HStack(spacing: Space.m) {
            if plan.chips.isEmpty { Spacer(minLength: Space.m) } else { StreamChipRow(chips: plan.chips).layoutPriority(-1) }
            // Reads the Duck's changes now and then so the rail's badge and review-all stay current; draws nothing.
            HeaderDiffstat(sessionKey: session.key.hostSessionId, activityStamp: model.activity.count).hidden().frame(width: 0)
            if let words = plan.meterText { contextMeter(words, level: plan.meterLevel) }
            if plan.showsGit { GitCluster(session: session, showsBranch: false, ghost: true) }
            ChatRulesButton(session: session, hidesWhenEmpty: true)
            moreMenu(plan.menu)
        }
    }

    private func contextMeter(_ words: String, level: ContextFormat.Level) -> some View {
        let tint: Color = switch level {
        case .danger: Theme.negative
        case .warning: Theme.warning
        case .normal: Theme.subtle
        }
        return Text(verbatim: words).font(Typo.meta).foregroundStyle(tint).lineLimit(1).fixedSize()
            .help("How much of this chat's context window is used")
            .accessibilityLabel(words)
    }

    private func moreMenu(_ items: [ZoomHeaderPlan.MenuItem]) -> some View {
        SqueakMenu {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in menuRow(item) }
        } label: {
            Lucide(.ellipsis, size: 15, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("More for this duck").help("Open in, share the chat, Close, Delete Duck")
    }

    @ViewBuilder private func menuRow(_ item: ZoomHeaderPlan.MenuItem) -> some View {
        switch item {
        case .divider: Divider()
        case .copyBranch(let enabled):
            Button("Copy branch name") {
                if let b = branch { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(b, forType: .string) }
            }.disabled(!enabled)
        case .revealFolder(let enabled):
            Button("Reveal folder in Finder") {
                if let p = session.cwd { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
            }.disabled(!enabled)
        case .shareDuck:
            if let share {
                // Flow: the person is in this Duck's chat and wants the flock to see it.
                SqueakMenu(ShareDuckWords.menu) {
                    Button(ShareDuckWords.withPond) { Task { await pondsModel.share(pond: share.pondId, sessionId: share.hostId) } }
                    Button(ShareDuckWords.privately) { Task { await pondsModel.share(pond: share.pondId, sessionId: share.hostId, isPrivate: true) } }
                }
            }
        case .openIn: OpenInItems(session: session)
        case .close:
            // The zoom folds back first (the chat it showed is the one being rested), then the Duck is set Closed.
            Button("Close") {
                for step in ZoomHeaderPlan.closeSteps {
                    switch step {
                    case .dismissZoom: room.dismissZoom(app: model)
                    case .setClosed: model.setOpen(session, open: false)
                    }
                }
            }
        case .bringBack: Button(RoomRoster.bringBackTitle) { model.setOpen(session, open: true) }
        case .deleteDuck: Button("Delete Duck\u{2026}", role: .destructive) { model.confirmDeleteDuck(session) }
        }
    }
}

private enum StreamChipWidths: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) { value.merge(nextValue()) { $1 } }
}

private struct StreamRowWidth: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The Duck's Stream chips on one row that never clips. Flow: the person reads which Streams the Duck is in now; when the width
/// cannot hold them all, the rest sit behind a "+N" chip whose menu opens the same Changes as a chip (DESIGN.md, Zoom header). The
/// fitting is `StreamChipFit` (SqueakMacCore); this view only measures the chips (hidden, offscreen of layout) and draws.
private struct StreamChipRow: View {
    let chips: [DuckStreamChip]
    @Environment(AppModel.self) private var model
    @State private var widths: [String: CGFloat] = [:]
    @State private var available: CGFloat = 0
    private static let plusId = "+"

    private var shown: Int {
        let measured = chips.map { Double(widths[$0.id] ?? 0) }
        return StreamChipFit.visibleCount(
            widths: measured, overflowWidth: Double(widths[Self.plusId] ?? 0), spacing: Double(Space.xs), available: Double(available))
    }

    var body: some View {
        let n = shown
        HStack(spacing: Space.xs) {
            ForEach(chips.prefix(n)) { chip in StreamChip(chip: chip) }
            if n < chips.count { overflow(Array(chips.dropFirst(n))) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GeometryReader { g in Color.clear.preference(key: StreamRowWidth.self, value: g.size.width) })
        .onPreferenceChange(StreamRowWidth.self) { available = $0 }
        .background(alignment: .leading) {
            // Every chip and the widest "+N" at their natural width, for measuring only.
            HStack(spacing: Space.xs) {
                ForEach(chips) { chip in
                    StreamChip(chip: chip).background(GeometryReader { g in Color.clear.preference(key: StreamChipWidths.self, value: [chip.id: g.size.width]) })
                }
                StreamPlusLabel(text: StreamChipFit.overflowLabel(hidden: chips.count))
                    .background(GeometryReader { g in Color.clear.preference(key: StreamChipWidths.self, value: [Self.plusId: g.size.width]) })
            }
            .fixedSize().hidden().allowsHitTesting(false).accessibilityHidden(true)
        }
        .onPreferenceChange(StreamChipWidths.self) { widths = $0 }
    }

    /// "+N": a menu of the Streams that did not fit. Picking one is the same as tapping its chip.
    private func overflow(_ rest: [DuckStreamChip]) -> some View {
        SqueakMenu {
            ForEach(rest) { chip in
                Button {
                    StreamChip.openChanges(chip, model: model)
                } label: {
                    HStack(spacing: 6) {
                        Lucide(.gitBranch, size: 11, color: Theme.muted)
                        Text(verbatim: chip.label).font(Typo.code)
                    }
                }
            }
        } label: {
            StreamPlusLabel(text: StreamChipFit.overflowLabel(hidden: rest.count))
        }
        .help("\(rest.count) more \(rest.count == 1 ? "Stream" : "Streams"): " + rest.map(\.label).joined(separator: ", "))
        .accessibilityLabel("\(rest.count) more \(rest.count == 1 ? "Stream" : "Streams")")
    }
}

/// The "+N" chip's face: the Stream chips' ghost shape (26pt capsule, `Typo.code`, `muted`), a light fill so it reads as a control.
private struct StreamPlusLabel: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(Typo.code).foregroundStyle(Theme.muted).fixedSize()
            .padding(.horizontal, 10).frame(height: 26)
            .background(Theme.selected.opacity(0.6), in: Capsule())
            .contentShape(Capsule())
    }
}

/// One Stream chip in the zoom header. Flow: the person sees which Stream the Duck works in and clicks the chip to read what
/// changed there: the rail's Changes list opens narrowed to that Stream ("Pond": the Pond's own folder). The label is never cut.
private struct StreamChip: View {
    let chip: DuckStreamChip
    @Environment(AppModel.self) private var model
    @State private var hovering = false

    static func openChanges(_ chip: DuckStreamChip, model: AppModel) {
        if WorkPaneActions.showRail(.changes, model: model) {
            RailPopoverState.shared.showChanges(chip.workspaceId.map(RailChangeFilter.stream) ?? .pond)
        }
    }

    var body: some View {
        Button {
            Self.openChanges(chip, model: model)
        } label: {
            HStack(spacing: 4) {
                if !chip.isPond { Lucide(.gitBranch, size: 11, color: Theme.muted) }
                Text(verbatim: chip.label).font(Typo.code).foregroundStyle(Theme.muted).fixedSize()
            }
            // A ghost button on the surface: no border, a soft fill only on hover.
            .padding(.horizontal, 10).frame(height: 26)
            .background(hovering ? Color.primary.opacity(0.09) : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.squeakPlain).onHover { hovering = $0 }
        .help(DuckStreams.chipHelp(chip))
        .accessibilityLabel(chip.isPond ? "Pond. Shows its changes" : "Stream \(chip.label). Shows its changes")
    }
}
