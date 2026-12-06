import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "Zoom header": the ONE quiet trailing cluster of the zoom's header (the card header's avatar, title, status and collapse
// are `DuckChatHeader`'s). `ZoomHeaderPlan` (SqueakMacCore) says what shows and decides everything; this only draws it. Flow per
// control: the Git cluster commits, pushes, opens a pull request or merges; the shield lists what this chat may do without asking;
// the context meter shows only once it is a warning (before that it is a line in the menu); the ⋯ menu holds the Streams (each
// opens the rail's Changes narrowed to it), Model, Approvals, Copy branch, Reveal folder, sharing the chat with a shared Pond,
// Open in, Open as tab (when the caller offers it), Close and Delete Duck. Close dismisses the surface, then rests the Duck.

struct ZoomHeaderTrail: View {
    let projectId: String
    let session: HostSession
    let plan: ZoomHeaderPlan
    let onDismiss: () -> Void
    let onOpenAsTab: (() -> Void)?
    @Environment(PondsModel.self) private var pondsModel
    @Environment(AppModel.self) private var model

    private var pondKey: String? { model.duckPondKey(session) }
    private var branch: String? { session.branch.flatMap { $0.isEmpty ? nil : $0 } }

    private var share: (pondId: String, hostId: String)? {
        guard let pondKey, let pond = pondsModel.pond(key: pondKey), let hostId = model.hostId(session) else { return nil }
        let detail = pondsModel.details[pond.id]
        let chrome = pondsModel.chrome(key: pondKey)
        let offered = ShareDuckRule.offered(
            sharedPond: !pond.local, canMessage: chrome.can.allows(.startDuck), hostId: hostId,
            sharedSessionIds: Set((detail?.threads ?? []).compactMap(\.sessionId)))
        return offered ? (pond.id, hostId) : nil
    }

    var body: some View {
        HStack(spacing: Space.s) {
            // Reads the Duck's changes now and then so the rail's badge and review-all stay current; draws nothing.
            HeaderDiffstat(sessionKey: session.key.hostSessionId, activityStamp: model.activity.count).hidden().frame(width: 0)
            if plan.meterInline, let words = plan.meterText { contextMeter(words, level: plan.meterLevel) }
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
        .accessibilityLabel("More for this duck").help("Streams, model, approvals, Open in, Close, Delete Duck")
    }

    static func openChanges(_ chip: DuckStreamChip, model: AppModel) {
        if WorkPaneActions.showRail(.changes, model: model) {
            RailPopoverState.shared.showChanges(chip.workspaceId.map(RailChangeFilter.stream) ?? .pond)
        }
    }

    @ViewBuilder private func menuRow(_ item: ZoomHeaderPlan.MenuItem) -> some View {
        switch item {
        case .divider: Divider()
        case .context(let words): Text(verbatim: words)
        case .stream(let chip):
            Button(chip.isPond ? "Show changes" : "Show changes in \(chip.label)") { Self.openChanges(chip, model: model) }
        case .model: modelMenu
        case .approvals: approvalsMenu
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
        case .openAsTab: Button("Open as tab") { onOpenAsTab?() }
        case .close:
            // The surface folds away first (the chat it showed is the one being rested), then the Duck is set Closed.
            Button("Close") {
                for step in ZoomHeaderPlan.closeSteps {
                    switch step {
                    case .dismissZoom: onDismiss()
                    case .setClosed: model.setOpen(session, open: false)
                    }
                }
            }
        case .bringBack: Button(RoomRoster.bringBackTitle) { model.setOpen(session, open: true) }
        case .deleteDuck: Button("Delete Duck\u{2026}", role: .destructive) { model.confirmDeleteDuck(session) }
        }
    }

    // MARK: Model and approvals (moved out of the composer)

    /// The model and thinking level of a Squeak chat: the same choices the composer's picker had.
    @ViewBuilder private var modelMenu: some View {
        let info = model.chat(session.key)?.info
        let choices = model.chatModels.filter { $0.agent == session.agent }
        let current = ModelNames.match(info?.model, in: choices)
        if let info, !choices.isEmpty {
            SqueakMenu("Model") {
                Section("Model") {
                    ForEach(choices) { m in
                        Toggle(m.label, isOn: Binding(get: { m.id == current?.id }, set: { _ in
                            let level = info.effort.flatMap { m.levels.contains($0) ? $0 : nil } ?? m.defaultLevel
                            model.nativeSetModel(session, modelId: m.id, effort: level)
                        }))
                    }
                }
                if let current, !current.levels.isEmpty {
                    Section("Thinking") {
                        ForEach(current.levels, id: \.self) { level in
                            Toggle(DaemonChatModel.levelName(level), isOn: Binding(get: { level == info.effort }, set: { _ in
                                model.nativeSetModel(session, modelId: current.id, effort: level)
                            }))
                        }
                    }
                }
            }
        }
    }

    /// Ask, Accept edits, Plan, Skip approvals: the mode chip's menu, moved here. A quiet note in the composer shows only when skipped.
    @ViewBuilder private var approvalsMenu: some View {
        if let mode = ComposerMode.chip(source: session.source, mode: model.chat(session.key)?.mode) {
            SqueakMenu("Approvals") {
                ForEach(NativeModes.menu, id: \.self) { m in
                    Toggle(m.word, isOn: Binding(get: { m == mode }, set: { _ in model.nativeSetMode(session, m) }))
                }
                Divider()
                Text(NativeModes.skipWarning)
            }
        }
    }
}
