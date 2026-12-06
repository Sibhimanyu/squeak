import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12 / spec 09: the rail tools' list content. These views draw lists only; `ToolHost` puts them in a container
// (the popout or an expanded tab) and previews the picked item beside them. Picking a row reports the item through `pick`
// (the host decides what that means); a Task previews too (`RailTaskPreview`). Labels are never cut: a long name widens
// the row and the list scrolls sideways, like the strip's "all tabs" list.

extension EnvironmentValues {
    /// True when the list is alone in a popout: it takes the popout's width instead of its fixed list width.
    @Entry var railListFillsWidth = false
}

private enum RailPopoverMetrics {
    static let width = CGFloat(ToolPopoutMetrics.listWidth)
}

/// The list's body: fills the room its host gives it (the popout's fixed height, or the whole tab).
private struct RailListFrame<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.railListFillsWidth) private var fills

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(minWidth: RailPopoverMetrics.width, maxWidth: fills ? .infinity : RailPopoverMetrics.width)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.bg)
    }
}

private struct RailListScroll<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            // Lazy: a Pond with many Ducks lists thousands of rows, and only the ones in view are built.
            LazyVStack(alignment: .leading, spacing: 2) { content }
                .padding(Space.s)
                .frame(minWidth: RailPopoverMetrics.width, alignment: .leading)
        }
    }
}

private struct RailPickRow<Leading: View, Trailing: View>: View {
    let title: String
    var detail: String?
    let action: () -> Void
    @ViewBuilder let leading: Leading
    @ViewBuilder let trailing: Trailing
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: Space.s) {
                leading.frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title).font(Typo.body).foregroundStyle(Theme.ink).fixedSize()
                    if let detail { Text(verbatim: detail).font(Typo.meta).foregroundStyle(Theme.subtle).fixedSize() }
                }
                Spacer(minLength: Space.m)
                trailing
            }
            .padding(.horizontal, Space.s).padding(.vertical, 5)
            .frame(minHeight: 30)
            .frame(minWidth: RailPopoverMetrics.width - 2 * Space.s, alignment: .leading)
            .background(hovering ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .accessibilityLabel(detail.map { "\(title), \($0)" } ?? title)
    }
}

private struct RailEmptyLine: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: Changes

/// Flow: the person opens Changes to see what Ducks changed and picks a file to read its diff beside the list, or picks
/// "Review all from <Duck>" to read every change of that Duck there. On the Dashboard and in the Room the list is
/// the whole Pond's, by Duck; in a Duck it is that Duck's only.
struct RailChangesPopover: View {
    let scope: WorkPaneScope
    let pick: (TabItem) -> Void
    @Environment(AppModel.self) private var model

    var body: some View {
        RailListFrame {
            let sections = RailChangesSource.sections(scope: scope, model: model)
            let filter = RailPopoverState.shared.changesFilter
            if let filter { filterBar(filter) }
            if sections.isEmpty {
                RailEmptyLine(text: RailChangesSource.isLoaded(scope: scope, model: model)
                    ? RailChanges.emptyLine(isPond: scope.isPond, filter: filter) : "Reading the changes…")
                Spacer(minLength: 0)
            } else {
                RailListScroll {
                    ForEach(sections) { section in
                        sectionHeader(section)
                        if let label = section.reviewAllLabel {
                            RailPickRow(title: label, action: { reviewAll(section) }, leading: {
                                Image(systemName: "square.stack").font(.system(size: 12)).foregroundStyle(Theme.muted)
                            }, trailing: { EmptyView() })
                        }
                        ForEach(section.rows) { row in
                            RailPickRow(title: ChangesPresentation.fileName(row.path), detail: ChangeListing.split(row.path).folder.nilIfEmpty,
                                        action: { open(row, in: section) }, leading: { StatusSquare(status: row.status) }, trailing: {
                                HStack(spacing: 5) {
                                    if row.added > 0 { Text("+\(row.added)").foregroundStyle(Theme.success) }
                                    if row.removed > 0 { Text("−\(row.removed)").foregroundStyle(Theme.negative) }
                                }
                                .font(.system(size: 12, design: .monospaced)).monospacedDigit().fixedSize()
                            })
                            .disabled(section.sessionKey == nil)
                        }
                        if section.hidden > 0 {
                            Text("and \(section.hidden) more").font(Typo.meta).foregroundStyle(Theme.subtle)
                                .padding(.horizontal, Space.s).padding(.vertical, 4)
                        }
                    }
                }
            }
        }
        .task { await RailChangesSource.refresh(scope: scope, model: model, force: true) }
    }

    /// Flow: a Stream chip opened this list narrowed to one Stream; "Show all" widens it to everything the Duck changed.
    private func filterBar(_ filter: RailChangeFilter) -> some View {
        let streams: [RoomStream]
        if case .duck(let s) = scope { streams = model.pondWorkspace?.roster.ducks?.first { $0.id == s.duckId }?.streams ?? [] } else { streams = [] }
        return HStack(spacing: Space.s) {
            Text(verbatim: RailChanges.filterLine(filter, streams: streams) ?? "").font(Typo.meta).foregroundStyle(Theme.muted).fixedSize()
            Spacer(minLength: Space.m)
            Button("Show all") { RailPopoverState.shared.changesFilter = nil }
                .buttonStyle(.squeakPlain).font(Typo.meta).fontWeight(.semibold).foregroundStyle(Theme.ink).fixedSize().pointerHand()
                .accessibilityLabel("Show all changes")
        }
        .padding(.horizontal, Space.m).frame(height: 30)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private func sectionHeader(_ section: RailChangeSection) -> some View {
        HStack(spacing: Space.s) {
            // A Duck in several Streams: its name once, then one header per Stream under it.
            if !section.continuesDuck { Text(verbatim: section.title).font(Typo.meta).fontWeight(.semibold).foregroundStyle(Theme.muted) }
            if let branch = section.branch {
                if section.continuesDuck { Lucide(.gitBranch, size: 10, color: Theme.subtle) }
                Text(verbatim: branch).font(Typo.meta).foregroundStyle(Theme.subtle)
            }
        }
        .fixedSize().padding(.horizontal, Space.s).padding(.top, Space.s).padding(.bottom, 2)
        .accessibilityAddTraits(.isHeader)
    }

    private func session(_ section: RailChangeSection) -> HostSession? {
        section.sessionKey.flatMap { SessionKey(stringValue: $0) }.flatMap { model.session($0) }
    }

    /// The section's Stream: a diff opened from it is read in that Stream's folder, not the Duck's chat folder.
    private func stream(_ section: RailChangeSection) -> TabStream? {
        section.streamId.map { TabStream(workspaceId: $0, branch: section.branch ?? "") }
    }

    private func open(_ row: RailChangeRow, in section: RailChangeSection) {
        if let session = session(section) { pick(.diff(session: session.key.stringValue, path: row.path, stream: stream(section))) }
    }

    private func reviewAll(_ section: RailChangeSection) {
        if let session = session(section) { pick(.reviewAll(session: session.key.stringValue, stream: stream(section))) }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// Where the Changes list and the rail's badge read from, by page scope.
@MainActor enum RailChangesSource {
    static func sections(scope: WorkPaneScope, model: AppModel) -> [RailChangeSection] {
        switch scope {
        case .pond(let p):
            let built = PondChangesStore.shared.model(for: p.projectId).sections
            return RailChanges.keyed(
                built, sessions: model.allSessions, mainSessionKey: p.changesSession(in: model.allSessions)?.key.stringValue)
        case .duck(let s):
            let duck = model.pondWorkspace?.roster.ducks?.first { $0.id == s.duckId }
            let filter = RailPopoverState.shared.changesFilter
            // A Duck in Streams (or opened from a chip) reads the Pond's list narrowed to it: that list groups per Stream.
            if usesPondList(s, model: model) {
                guard let projectId = model.pondWorkspace?.project.id else { return [] }
                let built = PondChangesStore.shared.model(for: projectId).sections
                return RailChanges.narrowed(RailChanges.keyed(built, sessions: model.allSessions, mainSessionKey: nil), duckId: s.duckId, filter: filter)
            }
            let files = model.changesStore(for: s.key.hostSessionId).changes?.files ?? []
            return RailChanges.duckSection(
                name: duck?.name ?? model.workbenchTitle(s), duckId: s.duckId, branch: s.branch, sessionKey: s.key.stringValue, files: files)
        }
    }

    static func isLoaded(scope: WorkPaneScope, model: AppModel) -> Bool {
        switch scope {
        case .pond(let p): return PondChangesStore.shared.model(for: p.projectId).loaded
        case .duck(let s):
            if usesPondList(s, model: model), let id = model.pondWorkspace?.project.id { return PondChangesStore.shared.model(for: id).loaded }
            return model.changesStore(for: s.key.hostSessionId).changes != nil
        }
    }

    /// A Duck in Streams, or a list a chip narrowed, reads the Pond's grouped list.
    private static func usesPondList(_ s: HostSession, model: AppModel) -> Bool {
        let duck = model.pondWorkspace?.roster.ducks?.first { $0.id == s.duckId }
        return !(duck?.streams.isEmpty ?? true) || RailPopoverState.shared.changesFilter != nil
    }

    /// The rail's badge count, read now and then: the Pond's list for a Pond page, or for a Duck that is in Streams.
    static func refreshBadge(scope: WorkPaneScope, model: AppModel, cached: Bool = false) async {
        switch scope {
        case .pond: await refresh(scope: scope, model: model, cached: cached)
        case .duck(let s):
            guard usesPondList(s, model: model), let id = model.pondWorkspace?.project.id else { return }
            await PondChangesStore.shared.model(for: id).refresh(projectId: id, host: model.nativeHost, cached: cached)
        }
    }

    static func refresh(scope: WorkPaneScope, model: AppModel, force: Bool = false, cached: Bool = false) async {
        switch scope {
        case .pond(let p): await PondChangesStore.shared.model(for: p.projectId).refresh(projectId: p.projectId, host: model.nativeHost, force: force, cached: cached)
        case .duck(let s):
            if usesPondList(s, model: model), let id = model.pondWorkspace?.project.id {
                await PondChangesStore.shared.model(for: id).refresh(projectId: id, host: model.nativeHost, force: force, cached: cached)
            } else {
                await model.changesStore(for: s.key.hostSessionId).refresh(sessionKey: s.key.hostSessionId, visible: true, activityChanged: true)
            }
        }
    }
}

extension WorkPaneScope {
    var isPond: Bool { if case .pond = self { true } else { false } }
}

// MARK: Artifacts

/// Flow: the person opens Artifacts to find something a Duck made and picks it to read it beside the list. The whole
/// Pond's artifacts are listed, the current Duck's own first.
struct RailArtifactsPopover: View {
    @Environment(ArtifactsStore.self) private var artifacts
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var rooms
    let scope: WorkPaneScope
    let pick: (TabItem) -> Void
    @Environment(AppModel.self) private var model
    @State private var query = ""
    private var projectId: String? { model.pondWorkspace?.project.id }

    var body: some View {
        RailListFrame {
            if let projectId {
                let feed = artifacts.model(for: projectId)
                let groups = RailArtifacts.groups(feed.items, currentDuckId: currentDuckId, query: query)
                // The Pond's Shelf (what its Ducks made: canvases, screenshots, pull requests, releases) sits below the artifacts, on a Pond page.
                let shelf = scope.isPond && query.isEmpty ? rooms.model(for: projectId).feed.shelf : []
                if !feed.items.isEmpty { searchField }
                if groups.isEmpty && shelf.isEmpty {
                    RailEmptyLine(text: feed.items.isEmpty
                        ? (feed.loaded ? (feed.failed ? "Squeak couldn't read this Pond's artifacts." : "Nothing to look at yet.") : "Looking for artifacts…")
                        : Artifacts.noMatch(query))
                    Spacer(minLength: 0)
                } else {
                    // Thumbnails two or three across (`CanvasGrid`), a Duck's group under its name; the Shelf's rows below.
                    CanvasPopoutList(groups: groups, shelf: shelf, pick: { open($0, projectId: projectId) },
                                     openAsTab: { openAsTab($0, projectId: projectId) }, openCard: { goToCard($0, projectId: projectId) })
                }
            } else {
                RailEmptyLine(text: "This Pond has no artifacts yet.")
                Spacer(minLength: 0)
            }
        }
        // The rail already follows the feed (`RailWarmer`); this only makes sure, and never stops it on close.
        .task(id: projectId) {
            if let projectId { artifacts.model(for: projectId).ensureFollowing(projectId, host: model.nativeHost) }
        }
    }

    private var currentDuckId: String? {
        if case .duck(let s) = scope { s.duckId } else { nil }
    }

    private var searchField: some View { PopoutSearchField(prompt: "Find an artifact", text: $query) }

    /// A Shelf row goes to the card it came from in the Room.
    private func goToCard(_ cardId: String, projectId: String) {
        rooms.model(for: projectId).requestJump(to: cardId)
        RailPopoverState.shared.close()
    }

    private func open(_ item: ArtifactItem, projectId: String) {
        pick(.artifact(pond: pondsModel.key(forProject: projectId), path: item.path))
    }

    /// The context menu's "Open as tab": pins it, the one explicit way to make a tab.
    private func openAsTab(_ item: ArtifactItem, projectId: String) {
        RailPopoverState.shared.close()
        model.openAsTab(.artifact(pond: pondsModel.key(forProject: projectId), path: item.path))
    }
}

// MARK: Tasks

/// Flow: the person opens Tasks to see what is blocked, working or waiting in the Pond and picks one to read it beside the
/// list (`RailTaskPreview`, whose Open Duck opens the Duck that has it). Same list on the Dashboard, the Room and in a Duck.
struct RailTasksPopover: View {
    let pick: (TabItem) -> Void
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var roomStore

    var body: some View {
        RailListFrame {
            let rows = rows()
            if rows.isEmpty {
                RailEmptyLine(text: RailTasks.emptyLine)
                Spacer(minLength: 0)
            } else {
                RailListScroll {
                    ForEach(rows) { row in
                        RailPickRow(title: row.title, detail: row.detail, action: { pick(.task(row.id)) }, leading: {
                            // Blocked is the one state that needs the person: the amber triangle, nothing else coloured.
                            if row.state == .blocked { Lucide(.triangleAlert, size: 14, color: Theme.warning) }
                        }, trailing: { EmptyView() })
                    }
                }
            }
        }
    }

    private func rows() -> [RailTaskRow] { RailTaskRows.current(model: model, rooms: roomStore) }
}

@MainActor enum RailTaskRows {
    static func current(model: AppModel, rooms: PondRoomStore) -> [RailTaskRow] {
        guard let workspace = model.pondWorkspace else { return [] }
        let feed = rooms.model(for: workspace.project.id).feed
        return RailTasks.rows(feed.jobs, threads: feed.threads)
    }
}

/// Flow: a Task picked in the Tasks list. Reads the Task (what was asked, its state, the Duck holding it, how it ended)
/// and offers Open Duck, which opens that Duck (disabled while no Duck has the Task). Drawn by `PondItemPage`, so the popout
/// and the expanded tab show the same thing.
struct RailTaskPreview: View {
    let taskId: String
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var roomStore

    var body: some View {
        let feed = roomStore.model(for: workspace.project.id).feed
        let row = RailTaskRows.current(model: model, rooms: roomStore).first { $0.id == taskId }
        let task = feed.jobs.first { $0.id == taskId }
        ScrollView {
            VStack(alignment: .leading, spacing: Space.m) {
                if let row, let task {
                    Text(verbatim: row.title).font(Typo.heading).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Space.s) {
                        if row.state == .blocked { Lucide(.triangleAlert, size: 13, color: Theme.warning) }
                        Text(verbatim: row.detail).font(Typo.meta).foregroundStyle(Theme.muted)
                    }
                    if !task.text.isEmpty, task.text != row.title {
                        Text(verbatim: task.text).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    }
                    if let result = task.result, !result.isEmpty {
                        Text("Result").font(Typo.meta).fontWeight(.semibold).foregroundStyle(Theme.muted)
                        Text(verbatim: result).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                    }
                    OpenDuckButton(enabled: row.duckSessionId != nil) { openDuck(row) }
                } else {
                    Text("This Task is no longer listed.").font(Typo.body).foregroundStyle(Theme.muted)
                }
            }
            .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func openDuck(_ row: RailTaskRow) {
        guard let sessionId = RailTasks.duckSessionId(forTask: row.id, in: RailTaskRows.current(model: model, rooms: roomStore)) else { return }
        _ = model.openFromPond(.duck(sessionId), pond: workspace.pond, page: Navigator.shared.page(of: workspace.pond), from: "railTaskPopover")
        RailPopoverState.shared.close()
    }
}

private struct OpenDuckButton: View {
    let enabled: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text("Open Duck").font(Typo.label).foregroundStyle(enabled ? Theme.ink : Theme.subtle)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(hovering && enabled ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.chip))
                .overlay(RoundedRectangle(cornerRadius: Radius.chip).stroke(Theme.lineStrong, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(!enabled)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help(enabled ? "Open the Duck that has this Task" : "No Duck has this Task yet")
    }
}

// MARK: Files

/// Flow: the person opens Files to find a file: types in the search, or picks from Recent (opened or shown by Ducks),
/// or walks the tree of the Pond's folder (in a Duck, that Duck's Stream). Picking a file previews it beside the list.
struct RailFilesPopover: View {
    let scope: WorkPaneScope
    let pick: (TabItem) -> Void
    @Environment(AppModel.self) private var model

    private var root: String? {
        switch scope {
        case .duck(let s): s.cwd.flatMap { $0.isEmpty ? nil : $0 }
        case .pond(let p): p.root.isEmpty ? nil : p.root
        }
    }

    var body: some View {
        RailListFrame {
            if let root, FileManager.default.fileExists(atPath: root) {
                FilesList(files: model.filesModel(root: root), root: root, pick: pick)
            } else {
                RailEmptyLine(text: "This folder is not on this Mac.")
                Spacer(minLength: 0)
            }
        }
    }
}

struct FilesList: View {
    let files: FilesModel
    let root: String
    let pick: (TabItem) -> Void
    /// Recent's files, when not read from this window's history (a snapshot's).
    var recentOverride: [String]?
    @Environment(AppModel.self) private var model
    /// Folders the person closed inside a search's narrowed tree (a search opens every folder it needs).
    @State private var closed: Set<String> = []

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Space.s) {
                Lucide(.search, size: 13, color: Theme.muted)
                TextField("Find a file", text: Bindable(files).filter).textFieldStyle(.plain).font(Typo.body)
                    .accessibilityLabel("Find a file")
                    .onSubmit { if let best = FileTreeFilter.result(matches: files.filtered).best { choose(best) } }
                if files.isFiltering {
                    Button { files.filter = "" } label: { Lucide(.x, size: 12, color: Theme.muted).frame(width: 20, height: 20) }
                        .buttonStyle(.squeakPlain).accessibilityLabel("Clear the search")
                }
            }
            .padding(.horizontal, Space.m).frame(height: 36)
            Rectangle().fill(Theme.line).frame(height: 1)
            RailListScroll {
                if files.isFiltering { narrowed } else { whole }
            }
        }
        .task(id: root) { await files.warm(maxAge: 5) }
        .onChange(of: files.filter) { closed = [] }
    }

    /// Typing narrows the tree itself: only the matching files, every folder above them open.
    @ViewBuilder private var narrowed: some View {
        let result = FileTreeFilter.result(matches: files.filtered)
        if result.rows.isEmpty {
            RailEmptyLine(text: "No file matches.")
        } else {
            if let line = FileTreeFilter.countLine(result) { heading(line) }
            ForEach(FileTreeFilter.collapsing(result.rows, collapsed: closed)) { row in
                treeRow(row, toggle: { path in
                    if closed.contains(path) { closed.remove(path) } else { closed.insert(path) }
                })
            }
        }
    }

    @ViewBuilder private var whole: some View {
        recent
        heading("All files")
        let rows = files.rows
        if rows.isEmpty { RailEmptyLine(text: files.children[""] == nil ? "Reading the folder\u{2026}" : "This folder is empty.") }
        ForEach(rows) { row in treeRow(row, toggle: { files.toggle($0) }) }
    }

    private var recentIds: [String] {
        if let recentOverride { return recentOverride.map { TabItem.pondFile(root: root, path: $0).id } }
        guard let workspace = model.pondWorkspace else { return [] }
        return RailRecentStore.shared.ids(in: workspace.project.id, openTabs: model.tabStore.pondItems(workspace.project.id))
    }

    @ViewBuilder private var recent: some View {
        let ids = recentIds
        if !ids.isEmpty {
            heading("Recent")
            ForEach(ids, id: \.self) { id in
                let item = TabItem(.file, id)
                let path = item.fileSource?.path ?? id
                RailPickRow(title: ChangesPresentation.fileName(path), detail: ChangeListing.split(path).folder.nilIfEmpty,
                            action: { pick(item) },
                            leading: { Lucide(.fileText, size: 13, color: Theme.muted) }, trailing: { EmptyView() })
                    .contextMenu { Button("Open as tab") { openAsTab(item) } }
            }
        }
    }

    private func heading(_ text: String) -> some View {
        Text(verbatim: text).font(Typo.meta).fontWeight(.semibold).foregroundStyle(Theme.muted)
            .fixedSize().padding(.horizontal, Space.s).padding(.top, Space.s).padding(.bottom, 2)
            .accessibilityAddTraits(.isHeader)
    }

    private func treeRow(_ row: FileRow, toggle: @escaping (String) -> Void) -> some View {
        let e = row.entry
        let button = Button {
            if e.isDirectory { toggle(e.path) } else { choose(e.path) }
        } label: {
            HStack(spacing: 5) {
                Group {
                    if e.isDirectory { Lucide(row.expanded ? .chevronDown : .chevronRight, size: 11, color: Theme.subtle) } else { Color.clear }
                }
                .frame(width: 14)
                Lucide(e.isDirectory ? .folder : .fileText, size: 13, color: row.ignored ? Theme.subtle : Theme.muted)
                Text(verbatim: e.name).font(Typo.body).foregroundStyle(row.ignored ? Theme.subtle : Theme.ink).fixedSize()
                Spacer(minLength: 4)
            }
            .padding(.leading, CGFloat(row.depth) * 12 + 8).padding(.trailing, Space.m)
            .frame(minWidth: RailPopoverMetrics.width - 2 * Space.s, minHeight: 26, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .accessibilityLabel(e.isDirectory ? "\(e.name), folder, \(row.expanded ? "open" : "closed")" : e.name)
        return Group {
            if e.isDirectory { button } else { button.contextMenu { Button("Open as tab") { openAsTab(.pondFile(root: root, path: e.path)) } } }
        }
    }

    private func choose(_ path: String) { pick(.pondFile(root: root, path: path)) }

    /// The context menu's "Open as tab": pins it, the one explicit way to make a tab.
    private func openAsTab(_ item: TabItem) {
        RailPopoverState.shared.close()
        model.openAsTab(item)
    }
}
