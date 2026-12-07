import SqueakMacCore
import SwiftUI

/// Hosts the existing viewers in the centre. Each item identifies its own source, even if opened from another Duck.
struct PondItemPage: View {
    let item: TabItem
    let workspace: PondWorkspace
    /// The docked composer under the item (spec 25.12). Off where the page is only a preview inside another item (a tool's list).
    var composer = true
    /// What "Close tab" does where the page is not a tab (the Stage closes itself); nil closes the tab.
    var onClose: (() -> Void)?
    /// A tab in the centre column: the page has no ground of its own and the column's wash shows through; off inside the Stage and in previews.
    var wash = false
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
                PondItemUnavailable(title: gone.title, message: gone.detail) { closeItem() }
            } else {
                content
            }
        }
        .id(item)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // A tab in the centre column draws no ground and no wash of its own: the column's one wash (from the window top) shows
        // through, so the gradient never restarts below the tab strip. Elsewhere (Stage, previews) the page is opaque.
        .background { if !PondWash.pageLetsColumnWashShow(isCentreTab: wash) { Theme.bg } }
        .heresayPrivate()
        .onAppear { PondLiveTabsModel.shared.visit(item, pond: workspace.project.id) }
    }

    @ViewBuilder private var content: some View {
        Group {
            switch item.kind {
            case .file:
                if let source = item.fileSource {
                    PondFilePage(files: model.filesModel(root: source.root), path: source.path) { closeItem() }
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
                            closeItem()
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
                // A Task has no page of its own any more: its row in Tasks opens its Duck's thread. Only an old saved tab lands here.
                unavailable("This Task is shown in Tasks now.")
            case .duck:
                // The Duck's tab: the full chat (`DuckTabChat`), or a Member's read-only mirror of an Owner's Duck.
                if let key = item.duckSession.flatMap({ SessionKey(stringValue: $0) }) {
                    if key.provider == "member" {
                        MemberDuckTab(pond: workspace.pond, duckId: key.hostSessionId)
                    } else if let session = model.session(key) {
                        DuckTabChat(session: session, workspace: workspace).id(key)
                    } else {
                        unavailable("This Duck’s chat is unavailable.")
                    }
                } else {
                    unavailable("This Duck’s chat is unavailable.")
                }
            }
        }
    }

    private func closeItem() { if let onClose { onClose() } else { model.closePondItem(item) } }

    private func unavailable(_ message: String) -> some View {
        PondItemUnavailable(message: message) { closeItem() }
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

    private func send(_ message: ItemComposerSend) -> String? { ItemComposerDelivery.send(message, model: model, rooms: rooms) }

    private func openChat(_ duck: ItemComposerDuck) { ItemComposerDelivery.openChat(duck, model: model) }
}
