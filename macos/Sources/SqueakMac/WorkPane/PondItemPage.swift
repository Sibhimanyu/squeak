import SqueakMacCore
import SwiftUI

/// Hosts the existing viewers in the centre. Each item identifies its own source, even if opened from another Duck.
struct PondItemPage: View {
    let item: TabItem
    let workspace: PondWorkspace
    /// The docked composer under the item (spec 25.12). Off where the page is only a preview inside another item (a tool's list).
    var composer = true
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            page
            if composer, ItemComposerFlag.isOn, ItemComposerItem.hosts(item) {
                PondItemComposer(item: item, workspace: workspace).id(item)
            }
        }
    }

    private var page: some View {
        Group {
            if let gone = PondLiveTabsModel.shared.live(workspace.project.id).goneState(item) {
                // The source is gone: say so, and leave closing to the person.
                PondItemUnavailable(title: gone.title, message: gone.detail) { model.closePondItem(item) }
            } else {
                content
            }
        }
        .id(item)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
        .heresayPrivate()
        .onAppear { PondLiveTabsModel.shared.visit(item, pond: workspace.project.id) }
    }

    @ViewBuilder private var content: some View {
        Group {
            switch item.kind {
            case .file:
                if let source = item.fileSource {
                    PondFilePage(files: model.filesModel(root: source.root), path: source.path) { model.closePondItem(item) }
                } else {
                    unavailable("This file is unavailable.")
                }
            case .diff, .reviewAll:
                if let source = item.diffSource, let key = SessionKey(stringValue: source.session),
                   let session = model.session(key), let root = session.cwd, !root.isEmpty {
                    // A Stream's tab opens its files from the Stream's folder; the chat's folder is the Pond's.
                    let filesRoot = model.streamRoot(source.stream) ?? root
                    if let path = source.path {
                        PondDiffTab(session: session, path: path, stream: source.stream, files: model.filesModel(root: filesRoot)) {
                            model.closePondItem(item)
                        }
                    } else {
                        PondReviewAllTab(session: session, stream: source.stream, files: model.filesModel(root: filesRoot))
                    }
                } else {
                    unavailable("This Duck’s changes are unavailable.")
                }
            case .artifact:
                if let source = ArtifactTabID.parse(item.id) {
                    ArtifactTab(pond: source.pond, path: source.path)
                } else {
                    unavailable("This artifact is unavailable.")
                }
            case .notebook:
                // A Memory tab (once the Notebook) saved before spec 09.2: the same host as the expanded tool.
                if let scope = WorkPaneActions.scope(model: model) { ToolHost(tool: .notebook, scope: scope, container: .tab) }
            case .tool:
                if let tool = item.railTool, let scope = WorkPaneActions.scope(model: model) {
                    ToolHost(tool: tool, scope: scope, container: .tab)
                } else {
                    unavailable("This tool is unavailable here.")
                }
            case .task:
                RailTaskPreview(taskId: item.id, workspace: workspace)
            case .duckling:
                if let source = item.ducklingSource, let key = SessionKey(stringValue: source.session), let parent = model.session(key) {
                    DucklingPanel(session: parent, chip: model.ducklings(for: parent)?.items.first { $0.id == source.task }, taskId: source.task, centred: true)
                } else {
                    unavailable("This duckling’s Duck is unavailable.")
                }
            case .duck:
                EmptyView()
            }
        }
    }

    private func unavailable(_ message: String) -> some View {
        PondItemUnavailable(message: message) { model.closePondItem(item) }
    }
}

private struct PondFilePage: View {
    let files: FilesModel
    let path: String
    let close: () -> Void
    @State private var read = false

    var body: some View {
        Group {
            if let file = files.open.first(where: { $0.path == path }) {
                FileViewer(files: files, file: file)
            } else if read {
                PondItemUnavailable(message: "This file could not be opened.", close: close)
            } else {
                Text("Reading the file…").font(Typo.body).foregroundStyle(Theme.muted)
            }
        }
        .task {
            await files.loadPondFile(path)
            read = true
        }
    }
}

private struct PondItemUnavailable: View {
    var title: String?
    let message: String
    let close: () -> Void

    var body: some View {
        VStack(spacing: Space.s) {
            if let title { Text(verbatim: title).font(Typo.heading).foregroundStyle(Theme.ink) }
            Text(verbatim: message).font(Typo.body).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            Button("Close tab", action: close).buttonStyle(SecondaryButtonStyle()).fixedSize()
        }
        .padding(Space.l)
    }
}

/// The off switch for the docked composer (finished features ship on; this is only a way out): `defaults write <app> squeak.itemComposer -bool NO`.
enum ItemComposerFlag {
    static var isOn: Bool { UserDefaults.standard.object(forKey: "squeak.itemComposer") as? Bool ?? true }
}

/// Docks `ItemComposer` under an item tab. Who it writes to and whether it may send come from the Pond's roster and the chat's
/// own rule (`ItemComposerDuck`); the words go as a Room message to that Duck, the same path as the Room composer.
private struct PondItemComposer: View {
    let item: TabItem
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var rooms
    @Environment(PondsModel.self) private var pondsModel
    @State private var composer = ItemComposerModel()

    private var pondName: String { pondsModel.name(key: workspace.pond) }
    private var room: PondRoomModel { rooms.model(for: workspace.project.id) }

    private func session(of duck: PondDuck) -> HostSession? {
        model.allSessions.first { $0.duckId == duck.id || NativeAdapter.nativeId($0) == duck.currentSessionId }
    }

    private var ducks: [ItemComposerDuck] {
        workspace.roster.list.map { duck in
            ItemComposerDuck(duck, pondId: workspace.project.id, pondName: pondName, chatTakesMessages: session(of: duck).map(ChatsRules.canSend) ?? false)
        }
    }

    private func duckId(ofSession key: String) -> String? { SessionKey(stringValue: key).flatMap { model.session($0)?.duckId } }

    private var target: ItemComposerTarget {
        ItemComposerTargeting.resolve(
            pondId: workspace.project.id, pondName: pondName, ducks: ducks, picked: composer.picked,
            owner: ItemComposerItem.owner(of: item, duckOfSession: duckId(ofSession:)),
            openedFrom: model.location.chatKey.flatMap { model.session($0)?.duckId },
            lastTalkedTo: model.lastUsed.flatMap { model.session($0)?.duckId })
    }

    var body: some View {
        let list = ducks
        let current = target
        ItemComposer(
            host: .docked, model: composer, target: current, can: pondsModel.chrome(key: workspace.pond).can,
            choices: ItemComposerTargeting.choices(pondId: workspace.project.id, ducks: list),
            progress: ItemComposerProgress.make(duck: list.first { $0.id == composer.sentTo }, sentTo: composer.sentTo, reply: nil),
            pondName: pondName, onSend: { send($0) }, onSendAndOpen: { send($0) }, onOpenChat: openChat, onNewDuck: nil
        )
        .padding(.horizontal, Space.l).padding(.bottom, Space.m).padding(.top, Space.s)
        .frame(maxWidth: 820)
        .frame(maxWidth: .infinity)
        .onAppear {
            if composer.chips.isEmpty, let chip = ItemComposerItem.chip(for: item) { composer.replaceChips([chip]) }
        }
    }

    private func send(_ message: ItemComposerSend) -> String? {
        guard let sessionId = message.target.sessionId else { return "\(message.target.name) has no chat yet." }
        switch message.route {
        case .direct:
            // Straight into the Duck's chat, as typing in its own composer does .
            guard let session = duckSession(message.target) else { return "\(message.target.name)\u{2019}s chat isn\u{2019}t available." }
            // Pictures go the way the chat composer's do: saved in the chat's folder, named in the message (`ImageAttachments`).
            var text = message.text
            if !message.attachments.isEmpty {
                let images = message.attachments.compactMap { a in ImageAttachments.kind(of: a.data).map { PreparedImage(data: a.data, ext: $0) } }
                do {
                    let refs = try ImageAttachments.save(images, into: session.cwd ?? "")
                    text = ImageAttachments.compose(text, refs: refs)
                } catch { return (error as? ImageAttachmentError)?.errorDescription ?? "Squeak couldn\u{2019}t save the image." }
            }
            Task { _ = await model.send(text, to: session.key) }
        case .room, .none:
            // A Member's message is words only for now (the Room's rule): pictures and files stay on the Mac they were attached on.
            if room.member, !message.attachments.isEmpty { return "Pictures and files aren\u{2019}t shared with the Owner\u{2019}s Mac yet." }
            let text = RoomMention.roomText(message.text, to: .thread(sessionId: sessionId, title: message.target.name))
            let attachments = message.attachments
            let host = model.nativeHost
            let room = room
            Task { await room.send(text, attachments: attachments, host: host) }
        }
        if message.opensChat { openChat(message.target) }
        return nil
    }

    private func duckSession(_ duck: ItemComposerDuck) -> HostSession? {
        model.allSessions.first { $0.duckId == duck.id || NativeAdapter.nativeId($0) == duck.sessionId }
    }

    private func openChat(_ duck: ItemComposerDuck) {
        guard let session = duckSession(duck) else { return }
        model.open(session.key)
    }
}
