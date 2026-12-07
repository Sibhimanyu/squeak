import AppKit
import Foundation
import SqueakMacCore

// How the app opens the Stage. `StageRouting` (Core) is the table of entry points; this carries a row out: it makes sure the Pond's
// page is on screen, names the Duck on the bar and hands the entry to the Pond's `StageModel`. A plain click opens the Stage and
// never a tab; a tab is an explicit pin (`pinPondItem`).

extension AppModel {
    /// What the window shows now, for the origin of a Stage opened from here.
    var stageContext: StageContext {
        // The Duck whose tab is up: closing the Stage comes back to it (`StageOrigin.zoom`, reopened through `openDuck`).
        let zoomed = WorkPaneActions.tabDuck(model: self)?.key.stringValue
        let roomShown = screen.shows == .pondPage(.room)
        return StageContext(zoomedSessionKey: zoomed, chatSessionKey: location.chatKey?.stringValue, roomShown: roomShown)
    }

    /// Opens `way` in the Stage of `pond`. `duck` is the session the work came from (a card's Duck, a diff's chat); nil lets the
    /// Stage choose (the Duck whose tab is up, the chat on screen, else the Duck the work itself names; never a guess). False when the Stage does
    /// not take this way or the Pond has no workspace here; the caller then keeps its old path.
    @discardableResult
    func openStage(_ way: StageWay, pond: String, duck: SessionKey? = nil, chip: StageChipOrigin? = nil) -> Bool {
        guard PondWorkspace(pond: pond) != nil else { return false }
        var context = stageContext
        context.pond = pond
        guard let entry = StageRouting.entry(way, context: context) else { return false }
        // The Pond's page first (a Stage covers its page, so the page it covers must be this Pond's).
        if screen.workspacePond != pond { openPondHome(pond) } else { Navigator.shared.send(.showStage, pond: pond) }
        let key = duck
            ?? context.zoomedSessionKey.flatMap { SessionKey(stringValue: $0) }
            ?? context.chatSessionKey.flatMap { SessionKey(stringValue: $0) }
            ?? StageRouting.duck(of: entry.work).flatMap { SessionKey(stringValue: $0) }
        RailPopoverState.shared.close()
        stages.model(for: pond).open(entry, duck: key, chip: chip, app: self)
        return true
    }

    /// The chat key of a card's Duck (the card names its native session id).
    func stageDuckKey(forCardSession sessionId: String) -> SessionKey? {
        let known = allSessions.filter { $0.source == .squeak }.map { (id: NativeAdapter.nativeId($0) ?? $0.key.hostSessionId, key: $0.key) }
        return DuckSessionLookup.sessionKey(forCardSession: sessionId, known: known) ?? pondDuckSession(sessionId)?.key
    }

    /// The Stage that is up over the Pond on screen, if any.
    var stageOnScreen: StageModel? {
        guard let pond = screen.workspacePond else { return nil }
        let stage = stages.model(for: pond)
        return stage.showsLayer ? stage : nil
    }

    /// A navigation went elsewhere: a Stage whose Pond (or chat) is no longer on screen leaves at once, letting go of its chat.
    func stageLocationChanged() {
        guard let stage = stages.current else { return }
        if screen.workspacePond != stage.pond { stage.dismiss(app: self) }
    }

    /// "Open as tab": the explicit way to make an item a tab. A plain click opens the Stage (`openPondItem`).
    @discardableResult
    func pinPondItem(_ item: TabItem) -> Bool { Navigator.shared.pinItem(item) }

    /// A rail tool's Expand: the item picked in its popout, or the tool's own full view, in the Stage; a tool the Stage has no view
    /// for stays a pin.
    func expandToStage(tool: RailTool, picked: TabItem?) {
        if tool == .streams, openStreamsExpand() { return }
        if let pond = screen.workspacePond, openStage(.railExpand(tool, picked: picked), pond: pond) { return }
        pinPondItem(picked ?? .tool(tool))
    }

    /// Opens the Stage's chat drawer on the Pond on screen (⌘↑). False with no Stage up or no Duck on its bar.
    @discardableResult
    func openStageDrawer() -> Bool { stageOnScreen?.openDrawer() ?? false }

    @discardableResult
    func closeStageDrawer() -> Bool { stageOnScreen?.closeDrawer() ?? false }

    /// "Open in Figcraft": `open -a <openApp> <openPath>` through NSWorkspace; the file's default app when the named app is not found.
    func openInFigcraft(_ render: FigcraftState.Render, app name: String) {
        let file = URL(fileURLWithPath: render.openPath)
        let candidates = [
            "/Applications/\(name).app", NSString(string: "~/Applications/\(name).app").expandingTildeInPath,
        ]
        if let path = candidates.first(where: { FileManager.default.fileExists(atPath: $0) }) {
            NSWorkspace.shared.open([file], withApplicationAt: URL(fileURLWithPath: path), configuration: NSWorkspace.OpenConfiguration())
        } else {
            NSWorkspace.shared.open(file)
        }
    }
}
