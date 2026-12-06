import Foundation
import SqueakMacCore
import SwiftUI

extension AppModel {
    /// A Duck was clicked, anywhere: the one verb. `DuckOpener` (Core) decides by where the click came from: a click inside the Room
    /// (or Reply) opens a thread beside the Room, any other click (Dashboard, sidebar, Search, notifications, deep links) opens the
    /// Duck's tab. A chat that is not a Duck (a Claude Code or Codex add-on session, Other) keeps its plain chat page.
    /// `entry` names the click for the log and for the routing (`DuckOpenOrigin.of`).
    /// A ⌘-click on a Duck pins its chat instead (`PinRoute.duckPin`, ADR 0014): the same tab.
    func openDuck(_ key: SessionKey, from entry: DuckOpenEntry, quotePostId: String? = nil) {
        if PinRoute.duckPin(command: PinModifiers.commandHeld, entry: entry, session: key.stringValue) != nil, pinDuck(key) { return }
        if case .memberReadOnly(let pond, let duckId) = duckOpener.open(key, from: entry, quotePostId: quotePostId) {
            openMemberDuckTab(pond: pond, duckId: duckId)
        }
    }

    /// Opens the Duck's tab in `pond` (a pin, the full chat). Pairs with `openDuckThread`: this is the Duck click outside the Room.
    @discardableResult
    func openDuckTab(sessionId: String, pond: String) -> Bool {
        guard let session = pondDuckSession(sessionId) else { return false }
        return openDuckTab(session.key, pond: pond)
    }

    @discardableResult
    func openDuckTab(_ key: SessionKey, pond: String) -> Bool {
        roomThread = nil
        if screen.workspacePond != pond { openPondHome(pond) }
        return Navigator.shared.pinItem(.duck(session: key.stringValue), pond: pond)
    }

    /// Opens a thread with the Duck beside `pond`'s Room: shows the Room and sets `roomThread` (the Room draws the panel from it).
    /// `quotePostId` is the message a Reply quotes. Pairs with `openDuckTab`: this is the Duck click inside the Room.
    func openDuckThread(sessionId: String, pond: String, quotePostId: String? = nil) {
        showRoom(of: pond)
        roomThread = RoomThreadTarget(pondKey: pond, sessionId: sessionId, quotePostId: quotePostId)
    }

    /// Closes the thread panel (Esc or its close button).
    func closeRoomThread() { roomThread = nil }

    /// A Member's read-only Duck, as a tab in the Member's Pond (`MemberDuckTab` draws it): the pin's session is a stand-in key that
    /// carries the Duck's id.
    func openMemberDuckTab(pond: String, duckId: String) {
        let key = SessionKey(provider: "member", hostSessionId: duckId)
        _ = Navigator.shared.pinItem(.duck(session: key.stringValue), pond: pond)
    }
}

/// The adapter `DuckOpener` runs on: live state in, window effects out, no decisions.
extension AppModel: DuckOpenHost {
    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs? {
        guard let session = session(key), isDuckChat(session) else { return nil }
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let own = PondsModel.shared.key(of: session)
        let cwdPond = own == nil ? PondsModel.shared.cwdPond(of: session) : nil
        let pond = own ?? cwdPond
        let project = pond.flatMap { PondsModel.shared.native(key: $0) }
        let isOpen = project.flatMap { p in RoomRosterStore.shared.model(for: p.id).ducks?.first { $0.id == session.duckId }?.isOpen }
        let name = composerDuckName(session)
        // A Member's remote Pond: its Room cards carry the Duck's id, and that id is the way into the Owner's shared chat.
        let memberDuckId = project == nil ? memberDuckId(pond: pond, sessionId: sessionId, duckId: session.duckId) : nil
        return DuckOpenInputs(
            sessionId: sessionId, duckName: name.isEmpty ? workbenchTitle(session) : name, duckPond: pond, pondIsNative: project != nil,
            chatOnThisMac: pondDuckSession(sessionId) != nil, isClosed: isOpen == false, cwdPond: cwdPond, memberDuckId: memberDuckId)
    }

    /// `card.duck.duckId` of the Member's Room card for this Duck; nil when the pond is not a Member's or no card names the Duck.
    private func memberDuckId(pond: String?, sessionId: String, duckId: String?) -> String? {
        guard let pond, let projectId = PondsModel.shared.entry(pond)?.projectId else { return nil }
        let cards = PondRoomStore.shared.model(for: projectId, member: true).feed.jobs.compactMap(\.card)
        let card = cards.first { !sessionId.isEmpty && $0.duck.sessionId == sessionId } ?? cards.first { duckId != nil && $0.duck.duckId == duckId }
        return card.map(\.duck.duckId).flatMap { $0.isEmpty ? nil : $0 }
    }

    func showPlainChat(_ key: SessionKey) { selectChatPage(key) }

    func rememberWorkspace(_ key: SessionKey) { lastWorkspaceSession = key }

    func markDuckOpen(_ key: SessionKey) { if let s = session(key) { setOpen(s, open: true) } }

    func openTab(_ key: SessionKey, pond: String) { openDuckTab(key, pond: pond) }

    func openThread(_ target: RoomThreadTarget) { openDuckThread(sessionId: target.sessionId, pond: target.pondKey, quotePostId: target.quotePostId) }

    /// The Pond's page, with the Room selected. A tab's item or an open Duck chat never stays over it.
    func showRoom(of pond: String) {
        Navigator.shared.deselectItem(pond: pond)
        Navigator.shared.send(.switchTo(.room), pond: pond)
        if case .pondHome(let shown) = location, shown == pond { return }
        openPondHome(pond)
    }

    func note(_ words: String) { showDuckOpenNote(words) }

    func log(_ line: String, error: Bool) { if error { AppLog.error(line) } else { AppLog.timing(line) } }
}

/// The short line over the centre when a Duck click could not open (`AppModel.showDuckOpenNote`): it clears itself.
struct DuckOpenNoteToast: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let text = model.duckOpenNote {
                Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.ink)
                    .padding(.horizontal, Space.m).padding(.vertical, 8)
                    .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
                    .padding(.bottom, Space.l)
                    .accessibilityLabel(text)
                    .transition(.opacity)
            }
        }
        .animation(Motion.quick, value: model.duckOpenNote)
    }
}
