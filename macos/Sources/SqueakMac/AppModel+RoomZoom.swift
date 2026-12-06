import Foundation
import SqueakMacCore
import SwiftUI

extension AppModel {
    /// A Duck was clicked, anywhere: the one verb. `DuckOpener` (Core) owns the sequence: a Duck zooms in its OWN Pond's Room whatever page
    /// is on screen (never a tab), and a chat that is not a Duck (a Claude Code or Codex add-on session, Other) keeps its plain chat page.
    /// `entry` names the click for the log.
    func openDuck(_ key: SessionKey, from entry: DuckOpenEntry) { duckOpener.open(key, from: entry) }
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
        let cards = project.map { PondRoomStore.shared.model(for: $0.id).feed.jobs.compactMap(\.card) } ?? []
        let isOpen = project.flatMap { p in RoomRosterStore.shared.model(for: p.id).ducks?.first { $0.id == session.duckId }?.isOpen }
        let name = composerDuckName(session)
        let screen = screen
        return DuckOpenInputs(
            sessionId: sessionId, duckName: name.isEmpty ? workbenchTitle(session) : name, duckPond: pond, pondIsNative: project != nil,
            chatOnThisMac: pondDuckSession(sessionId) != nil, isClosed: isOpen == false, cards: cards,
            shownPond: screen.pagePond, roomShown: screen.shows == .pondPage(.room), cwdPond: cwdPond)
    }

    func showPlainChat(_ key: SessionKey) { selectChatPage(key) }

    func rememberWorkspace(_ key: SessionKey) { lastWorkspaceSession = key }

    func markDuckOpen(_ key: SessionKey) { if let s = session(key) { setOpen(s, open: true) } }

    /// The Pond's page, with the Room selected. A tab's item or an open Duck chat never stays over it.
    func showRoom(of pond: String) {
        Navigator.shared.deselectItem(pond: pond)
        Navigator.shared.send(.switchTo(.room), pond: pond)
        if case .pondHome(let shown) = location, shown == pond { return }
        openPondHome(pond)
    }

    func zoomState(pond: String) -> DuckZoomState? {
        guard let project = PondsModel.shared.native(key: pond) else { return nil }
        let zoom = PondRoomStore.shared.model(for: project.id).zoom
        return DuckZoomState(isActive: zoom.isActive, sessionKey: zoom.sessionKey, phase: zoom.phase)
    }

    func dismissZoom(pond: String) {
        guard let project = PondsModel.shared.native(key: pond) else { return }
        PondRoomStore.shared.model(for: project.id).dismissZoom(app: self)
    }

    func zoomIn(pond: String, target: RoomZoom.Target, key: SessionKey, sessionId: String) -> RoomZoom.Outcome {
        guard let project = PondsModel.shared.native(key: pond) else { return .openChat }
        return PondRoomStore.shared.model(for: project.id).zoomIn(target, sessionId: sessionId, app: self)
    }

    func note(_ words: String) { showDuckOpenNote(words) }

    func log(_ line: String, error: Bool) { if error { AppLog.error(line) } else { AppLog.timing(line) } }
}

/// The short line over the centre when a Duck click could not zoom (`AppModel.showDuckOpenNote`): it clears itself.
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
