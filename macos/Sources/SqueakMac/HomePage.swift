import SqueakIcons
import SqueakMacCore
import Heresay
import SwiftUI

/// The desktop landing page. Workspace state drives the board; opening a card resumes its relevant chat.
struct DashboardPage: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    /// The text the board filters by: `query` after a short pause, so typing does not re-run the filter per keystroke.
    @State private var appliedQuery = ""
    /// The board built from the tree, kept until the tree, the pins, the filter or the 30 s clock step changes (a keystroke
    /// or a redraw reads it, never rebuilds it).
    @State private var boardMemo = StampMemo<BoardStamp, [DashboardColumn]>()
    private let pins = WorkbenchPrefs.shared

    private struct BoardStamp: Equatable { var tree: Int; var pins: Set<String>; var filter: DashboardFilter?; var bucket: Int }

    private var columns: [DashboardColumn] {
        let query = appliedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let tree = model.sidebarTree
        let stamp = BoardStamp(tree: model.derived.tree.recomputes, pins: pins.pins.ids, filter: model.dashboardFilter, bucket: TimeBucket.of(Date()))
        let filtered = boardMemo.value(stamp) {
            let board = DashboardBoard.build(tree, pins: stamp.pins)
            return stamp.filter?.apply(to: board) ?? board
        }
        return filtered.map { column in
            DashboardColumn(lane: column.lane, workspaces: column.workspaces.filter { item in
                query.isEmpty
                    || [item.project, item.workspace.name, item.workspace.displayTitle, item.workspace.branch ?? ""]
                        .contains { $0.localizedCaseInsensitiveContains(query) }
                    || item.workspace.chats.contains { model.workbenchTitle($0).localizedCaseInsensitiveContains(query) }
            })
        }
    }

    var body: some View {
        Group {
            if !model.hasPonds && !model.pondsLoading {
                firstPond
            } else {
                board
            }
        }
        .onAppear { PerfSignpost.end(.dashboardOpen) }
        // The cards' reply previews: read while the Dashboard is on screen (the menu-bar panel used to read them).
        .task {
            while !Task.isCancelled {
                await model.refreshMenuPreviews()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// A newcomer's first screen: no pond yet, so say what a pond is and offer the one next step.
    private var firstPond: some View {
        VStack(spacing: Space.m) {
            DuckMark(width: 56)
            Text(FirstPondJourney.noPondsTitle).font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
            Text(FirstPondJourney.noPondsDetail).font(Typo.body).foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 420)
            Button(PondWords.newPond) { model.openNewPond() }.buttonStyle(PrimaryButtonStyle()).padding(.top, Space.xs)
            InvitationsBlock(needsYou: true).frame(maxWidth: 420).padding(.top, Space.m)
        }
        .padding(Space.xl).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var board: some View {
        let columns = self.columns
        let ducklingTotals = DashboardBoard.ducklingTotals(columns)
        return VStack(alignment: .leading, spacing: 0) {
            header
            InvitationsBlock(needsYou: true).padding(.horizontal, Space.xl).padding(.bottom, Space.m)
            HStack(spacing: 12) {
                SearchField(text: $query, placeholder: model.ducksMode ? "Filter ducks and branches…" : "Filter streams…")
                    .frame(maxWidth: 320)
                    .task(id: query) {
                        try? await Task.sleep(for: FilterDebounce.delay(for: query))
                        if !Task.isCancelled { appliedQuery = query }
                    }
                Spacer(minLength: 0)
                let total = columns.reduce(0) { $0 + $1.workspaces.count }
                if let figure = DucklingWords.dashboardFigure(running: ducklingTotals.running, threads: ducklingTotals.threads) {
                    HStack(spacing: 6) {
                        DucklingView(parentId: "dashboard", parentSize: ThreadDuck.Size.sidebarRow).accessibilityHidden(true)
                        Text(verbatim: figure).font(Typo.label).foregroundStyle(Theme.ink).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                }
                Text(model.ducksMode ? "\(total) \(total == 1 ? "branch" : "branches")" : "\(total) \(total == 1 ? "workspace" : "workspaces")")
                    .font(Typo.meta).foregroundStyle(Theme.muted).monospacedDigit()
            }
            .padding(.horizontal, Space.xl).padding(.bottom, Space.l)
            GeometryReader { geometry in
                let width = max(170, (geometry.size.width - 36) / 4)  // four lanes fit beside the right zone; narrower still scrolls
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(columns) { column in
                            DashboardLaneView(column: column, pinned: pins.pins.ids).heresayPrivate()
                                .frame(width: width, height: geometry.size.height)
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
            }
            .padding(.horizontal, Space.xl).padding(.bottom, Space.xl)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var header: some View {
        HStack(alignment: .center, spacing: Space.l) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Dashboard").font(.system(size: 26, weight: .semibold)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                if let filter = model.dashboardFilter {
                    Button { model.dashboardFilter = nil } label: {
                        HStack(spacing: 6) {
                            Text(filter.chipText)
                            Lucide(.x, size: 12, color: Theme.muted)
                        }
                    }
                    .buttonStyle(.squeakPlain).font(Typo.body).foregroundStyle(Theme.muted)
                    .accessibilityLabel(model.ducksMode ? "Show all work" : "Show all streams")
                } else {
                    Text(model.ducksMode ? "Your ducks' work, at a glance." : "Your streams, at a glance.").font(Typo.body).foregroundStyle(Theme.muted)
                }
            }
            Spacer(minLength: 12)
            if let resume = model.dashboardResumeSession {
                Button { model.openDuck(resume.key, from: "homeContinue") } label: {
                    HStack(spacing: 7) {
                        Text(model.ducksMode ? "Continue last duck" : "Continue last stream")
                        Lucide(.arrowRight, size: 14, color: Theme.ink)
                    }
                }
                .buttonStyle(SecondaryButtonStyle())
                .help("Continue \(model.workbenchTitle(resume))")
            }
        }
        .padding(.horizontal, Space.xl).padding(.top, Space.l).padding(.bottom, Space.xl)
    }
}

private struct DashboardLaneView: View {
    let column: DashboardColumn
    let pinned: Set<String>

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text(column.lane.title).font(Typo.label).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("\(column.workspaces.count)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 2).frame(height: 24)
            ScrollView(.vertical) {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if column.workspaces.isEmpty {
                        Text(column.lane.emptyMessage).font(Typo.body).foregroundStyle(Theme.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 4).padding(.vertical, 20)
                    }
                    ForEach(column.workspaces) { item in
                        DashboardWorkspaceCard(item: item, lane: column.lane, pinned: pinned.contains(item.id))
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .padding(12)
        .background(Theme.sidebar.opacity(0.7), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(column.lane.title)
    }
}

private struct DashboardWorkspaceCard: View {
    @Environment(AppModel.self) private var model
    let item: RecentWorkspace
    let lane: DashboardLane
    let pinned: Bool
    @State private var hovered = false

    var body: some View {
        let workspace = item.workspace
        let chat = DashboardBoard.destination(in: workspace)
        VStack(alignment: .leading, spacing: 8) {
        Button { if let chat { model.openDuck(chat.key, from: "homeCard") } } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Text(verbatim: item.project).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
                    Spacer(minLength: 4)
                    if pinned { Lucide(.pin, size: 11, color: Theme.subtle) }
                    MarkSlot(mark: chat.flatMap { model.mark(for: $0) }, age: workspace.lastActivityAt)
                }
                Text(verbatim: chat.map { model.workbenchTitle($0) } ?? workspace.displayTitle)
                    .font(Typo.label).foregroundStyle(Theme.ink).lineLimit(3)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if let preview = preview(chat), !preview.isEmpty {
                    Text(verbatim: preview).font(Typo.body).foregroundStyle(Theme.muted).lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                // The stream line is text only: the card is about its destination chat, whose own mark sits top right. A rollup
                // glyph here animated on a Needs-you card because a sibling Duck worked, and its slot bled past the padding.
                Text(verbatim: DashboardBoard.streamLine(in: workspace)).font(Typo.meta).foregroundStyle(Theme.muted)
                    .lineLimit(1).truncationMode(.middle)
                HStack(spacing: 6) {
                    // A Duck's own card counts its chats; a lone chat needs no count.
                    if !(workspace.isDucks && workspace.chats.count == 1) {
                        Text("\(workspace.chats.count) \(workspace.isDucks || !model.ducksMode ? (workspace.chats.count == 1 ? "chat" : "chats") : (workspace.chats.count == 1 ? "duck" : "ducks"))")
                            .font(Typo.meta).foregroundStyle(Theme.subtle)
                    }
                    Spacer(minLength: 0)
                    if let chat { AgentAvatar(session: chat, size: 14) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(chat == nil)
        if let chat, let set = chat.ducklings, !set.items.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(set.items.prefix(4)) { d in
                    Button { model.openDuck(chat.key, from: "homeDuckling"); model.openDucklingAnywhere(DucklingRef(session: chat.key, taskId: d.id)) } label: {
                        HStack(spacing: 6) {
                            DucklingStatusMark(duckling: d).frame(width: 14)
                            Text(verbatim: d.chipText()).font(Typo.meta).foregroundStyle(d.status == .failed ? Theme.negative : Theme.muted).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .frame(height: 22).contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                    .accessibilityLabel("\(d.title), \(d.statusWord)")
                    .help("Open this duck and watch the duckling")
                }
            }
        }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(hovered ? Theme.selected : Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(hovered ? Theme.lineStrong : Theme.line))
        .contentShape(RoundedRectangle(cornerRadius: 8))
        .onHover { hovered = $0 }
        .accessibilityLabel("\(chat.map { model.workbenchTitle($0) } ?? workspace.displayTitle), \(item.project), \(lane.title)")
        .help("Open \(workspace.displayTitle) in \(item.project)")
        .squeakContextMenu {
            Button(pinned ? "Unpin" : "Pin to top") { WorkbenchPrefs.shared.togglePin(workspace.id) }
        }
    }

    private func preview(_ chat: HostSession?) -> String? {
        guard let chat else { return nil }
        if let line = chat.loopingSentence { return line }
        if chat.isBlockedOnAsk { return model.question(for: chat.key) }
        if chat.isWorkingNow { return model.liveStep(chat.key) }
        return model.menuReplyPreviews[chat.key]
    }
}
