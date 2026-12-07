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
    /// The folded groups the person opened (kept across launches; Finished starts folded).
    @AppStorage("sidebarOpenStreams") private var openStreamsRaw = ""

    /// The Finished group's fold and its Clean up (confirm, run).
    @State private var confirmClean = false
    @State private var cleaning = false

    var body: some View {
        let mine = StreamLookup.streams(in: model.pondStreams, projectId: projectId)
        let rows = StreamClick.pinnedFirst(SidebarStreams.rows(mine), in: workspaces, pins: pins)
        let pinned = StreamClick.pinnedIds(rows, in: workspaces, pins: pins)
        let groups = StreamPhases.split(rows)
        ForEach(groups.active) { row in streamRow(row, mine: mine, pinned: pinned) }
        if !groups.finished.isEmpty && !isPlainFolder {
            let finishedKey = "finished|" + (projectId ?? "")
            let finishedOpen = SidebarOpenSet.isOpen(finishedKey, in: openStreamsRaw)
            StreamFoldRow(title: FinishedStreams.title(groups.finished.count), open: finishedOpen, indent: 22,
                          action: (FinishedStreams.button, { confirmClean = true }, cleaning),
                          toggle: { withAnimation(Motion.standard) { openStreamsRaw = SidebarOpenSet.toggled(finishedKey, in: openStreamsRaw) } })
                .confirmationDialog(FinishedStreams.confirmTitle(groups.finished.count), isPresented: $confirmClean, titleVisibility: .visible) {
                    Button(FinishedStreams.confirmButton, role: .destructive) { cleanUp() }
                    Button("Cancel", role: .cancel) {}
                } message: { Text(FinishedStreams.confirmMessage) }
            if finishedOpen { ForEach(groups.finished) { row in streamRow(row, mine: mine, pinned: pinned) } }
        }
    }

    /// A Stream row: name, age and the open Ducks' avatars. It does not unfold into Duck rows; a click goes to the Stream's destination.
    @ViewBuilder private func streamRow(_ row: StreamRow, mine: [PondStream], pinned: Set<String>) -> some View {
        StreamRowView(row: row, pinned: pinned.contains(row.id), workspace: StreamClick.workspace(for: row, in: workspaces),
                      nativeWorkspace: model.git.workspaces.first { $0.id == row.id },
                      onClick: { click(row, stream: mine.first { $0.id == row.id }) }, onTogglePin: { onTogglePin($0) })
    }

    private func cleanUp() {
        guard let projectId, !cleaning else { return }
        cleaning = true
        Task {
            _ = try? await model.nativeHost.cleanFinishedStreams(pondId: projectId)
            await model.refreshPondStreams()
            cleaning = false
        }
    }

    /// A click on a Stream goes through the one routing decision the Dashboard's Streams card uses too (`StreamRouting`).
    private func click(_ row: StreamRow, stream: PondStream?) {
        guard StreamClick.isClickable(row), let projectId else { return }
        model.openStreamDestination(StreamRouting.destination(pondId: projectId, streamId: row.id, isPlainFolder: isPlainFolder), stream: stream,
                                    pondKey: pondsModel.key(forProject: projectId), from: "streamDucks")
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
                content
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
            ForEach(row.shownAvatars) { a in DuckAvatar(sessionId: a.colourSeed, size: 16) }
            if row.moreAvatars > 0 { Text(verbatim: "+\(row.moreAvatars)").font(.system(size: 11)).foregroundStyle(Theme.muted).padding(.leading, 8) }
        }
        .accessibilityHidden(true)
    }
}
