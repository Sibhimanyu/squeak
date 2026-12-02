import SqueakIcons
import SqueakMacCore
import SwiftUI

/// The Streams layout of one Pond's sidebar section (flag `sidebarStreams`, 11.4a): draws the daemon's `/state.pondStreams`
/// rows as sent. It owns drawing and the click; it must not group, count or roll anything up (the classic path's helpers
/// stay in WorkbenchSidebar).
struct StreamSidebarRows: View {
    @Environment(PondsModel.self) private var pondsModel
    /// The NATIVE project id: the key of `/state.pondStreams` (never the Flotilla pond id).
    let projectId: String?
    /// The classic tree's workspaces for this Pond: used only to find the chats a Stream row opens.
    let workspaces: [SidebarWorkspace]
    let pins: Set<String>
    /// The Pond's folder has no Git (`NativeProject.isPlainFolder`): a click opens its Room (`StreamDuckChoice`).
    var isPlainFolder = false
    let onOpen: (SidebarWorkspace) -> Void
    let onTogglePin: (String) -> Void
    @Environment(AppModel.self) private var model
    @State private var streams: [String: [PondStream]] = [:]
    /// The Stream whose "Which Duck?" popout is open (one at a time).
    @State private var popoutFor: String?

    var body: some View {
        let mine = StreamLookup.streams(in: streams, projectId: projectId)
        let rows = StreamClick.pinnedFirst(SidebarStreams.rows(mine), in: workspaces, pins: pins)
        let pinned = StreamClick.pinnedIds(rows, in: workspaces, pins: pins)
        let roster = projectId.map { RoomRosterStore.shared.model(for: $0) }
        ForEach(rows) { row in
            let ducks = duckChoices(row, in: mine, roster: roster)
            StreamRowView(row: row, pinned: pinned.contains(row.id), workspace: StreamClick.workspace(for: row, in: workspaces),
                          nativeWorkspace: model.git.workspaces.first { $0.id == row.id },
                          onClick: { click(row, ducks: ducks, rosterKnown: roster?.ducks != nil) }, onTogglePin: { onTogglePin($0) })
                .popover(isPresented: Binding(get: { popoutFor == row.id }, set: { if !$0, popoutFor == row.id { popoutFor = nil } }), arrowEdge: .trailing) {
                    StreamDuckPopout(ducks: ducks, onOpen: { duck in popoutFor = nil; open(duck, row: row) },
                                     onNewDuck: { popoutFor = nil; newDuck(row) })
                }
        }
        // The roster is the host's list, read through its one shared model (one poll per Pond).
        .task(id: projectId) { roster?.keepFresh(host: model.nativeHost) }
        // The state is the daemon's, read on its own tick (the answer is cached by ETag, so a tick is cheap).
        .task {
            while !Task.isCancelled {
                if let state = try? await model.client.state(), state.pondStreams != streams { streams = state.pondStreams }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func duckChoices(_ row: StreamRow, in mine: [PondStream], roster: RoomRosterModel?) -> [StreamDuck] {
        guard let stream = mine.first(where: { $0.id == row.id }), let roster else { return [] }
        return StreamDuckChoice.ducks(of: stream, roster: roster.list)
    }

    /// Core decides (`StreamDuckChoice`): one Duck opens, several ask, none offers a new one, no Git opens the Room. Until the
    /// roster has answered, or when a Duck has no chat here, the click does what 11.4a did.
    private func click(_ row: StreamRow, ducks: [StreamDuck], rosterKnown: Bool) {
        guard StreamClick.isClickable(row) else { return }
        switch StreamDuckChoice.decide(ducks, isPlainFolder: isPlainFolder) {
        case .room: if let projectId { WorkbenchNav.openProject(model, key: pondsModel.key(forProject: projectId)) }
        case .newDuck: if rosterKnown { popoutFor = row.id } else { classicClick(row) }
        case .open(let duck): open(duck, row: row)
        case .popout: popoutFor = row.id
        }
    }

    private func open(_ duck: StreamDuck, row: StreamRow) {
        if let key = StreamDuckChoice.chat(of: duck, in: model.sessions) { model.select(key) } else { classicClick(row) }
    }

    /// "New Duck in this Stream": the one front door with the Stream named, which carries the role chip (22.8).
    private func newDuck(_ row: StreamRow) {
        guard let projectId else { return }
        if row.isMain || row.id == PondStream.mainId { model.openStart(pondKey: pondsModel.key(forProject: projectId)) }
        else { model.openNewThread(projectId: projectId, workspaceId: row.id) }
    }

    private func classicClick(_ row: StreamRow) {
        switch StreamClick.target(row, in: workspaces) {
        case .open(let id): if let w = workspaces.first(where: { $0.id == id }) { onOpen(w) }
        case .startInMain: if let projectId { model.openStart(pondKey: pondsModel.key(forProject: projectId)) }
        case .newDuck(let id): if let projectId { model.openNewThread(projectId: projectId, workspaceId: id) }
        case .none: break
        }
    }
}

private struct StreamRowView: View {
    let row: StreamRow
    let pinned: Bool
    let workspace: SidebarWorkspace?
    let nativeWorkspace: NativeWorkspace?
    let onClick: () -> Void
    let onTogglePin: (String) -> Void
    @Environment(AppModel.self) private var model
    @State private var hovering = false

    private var selected: Bool { workspace.map { model.focus.workspace == $0.id } ?? false }
    private var unread: Bool { workspace?.chats.contains { model.isUnread($0) } ?? false }

    var body: some View {
        let content = HStack(spacing: 10) {
            StreamStateMark(state: row.mark, slotWidth: 20)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: row.title).font(.system(size: 14, weight: unread ? .semibold : .regular))
                    .foregroundStyle(selected || unread || row.isMain ? Theme.ink : Theme.muted).lineLimit(1).truncationMode(.tail)
                secondLine
            }
            if workspace?.chats.contains(where: { $0.showsHostBadge }) == true { HostMarker(size: 12) }
            if pinned { Lucide(.pin, size: 11, color: Theme.subtle).accessibilityLabel("Pinned") }
            Spacer(minLength: 0)
            avatars
            if let mark = nativeWorkspace.flatMap({ WorkspaceLifecycle.mark($0.state) }) { LifecycleSlot(mark: mark) }
            if let port = model.git.runs[row.id]?.running == true ? (model.git.runs[row.id]?.port ?? nativeWorkspace?.port) : nil {
                Text(verbatim: ":\(port)").font(.system(size: 11, design: .monospaced)).foregroundStyle(Theme.subtle).help("Running on localhost:\(port)")
            }
        }
        .padding(.leading, 22).padding(.trailing, 10)
        .frame(height: 40)
        .sidebarRowWash(selected: selected, hovering: hovering)
        .contentShape(Rectangle())
        Group {
            if StreamClick.isClickable(row) {
                Button(action: onClick) { content }.buttonStyle(.squeakPlain)
            } else {
                content.opacity(0.7)
            }
        }
        .onHover { hovering = $0 }
        .help(row.accessibilityLabel)
        .accessibilityLabel(row.accessibilityLabel)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .transition(Motion.fold)
        .squeakContextMenu {
            if let workspace {
                Button(pinned ? "Unpin" : "Pin to top") { onTogglePin(workspace.id) }
                if let nativeWorkspace { Divider(); WorkspaceMenu(workspace: nativeWorkspace) }
            }
        }
    }

    /// Change counts and last activity, quiet, on the second line.
    @ViewBuilder private var secondLine: some View {
        let age = row.age()
        HStack(spacing: 6) {
            if let c = row.changeWords {
                Text("+\(c.added)").foregroundStyle(Theme.success)
                Text("\u{2212}\(c.removed)").foregroundStyle(Theme.negative)
            }
            if !age.isEmpty { Text(verbatim: age).foregroundStyle(Theme.subtle) }
        }
        .font(.system(size: 11, design: .monospaced)).lineLimit(1)
    }

    @ViewBuilder private var avatars: some View {
        HStack(spacing: -4) {
            ForEach(row.avatars.prefix(3)) { a in DuckAvatar(sessionId: a.colourSeed, size: 16) }
        }
        .accessibilityHidden(true)
    }
}
