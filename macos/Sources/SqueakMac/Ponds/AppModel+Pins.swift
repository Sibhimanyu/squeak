import AppKit
import SqueakMacCore

/// Pins (ADR 0014): the opt-in way to keep something as a tab. The decisions are `PinRoute` and `TabStore` (Core); this carries them out.
enum PinModifiers {
    /// ⌘ is down right now: read where a click is handled, never stored.
    @MainActor static var commandHeld: Bool { NSEvent.modifierFlags.contains(.command) }
}

extension AppModel {
    /// "Open as tab" / ⌘-click on a Duck: its chat becomes a pin in the Pond it belongs to (the Pond on screen when it has none of
    /// its own). It never changes the Duck's Open or Closed state (ADR 0014 amends ADR 0007: a pin is a view, not membership of the
    /// open list). False when the chat is not a Squeak Duck or no Pond here holds it; the caller then opens it the usual way.
    @discardableResult
    func pinDuck(_ key: SessionKey) -> Bool {
        guard let session = session(key), isDuckChat(session) else { return false }
        let pond = PondsModel.shared.key(of: session) ?? PondsModel.shared.cwdPond(of: session) ?? screen.workspacePond
        guard let pond, PondWorkspace(pond: pond) != nil else { return false }
        if screen.workspacePond != pond { openPondHome(pond) }
        return Navigator.shared.pinItem(.duck(session: key.stringValue), pond: pond)
    }

    /// The ⋯ and context-menu verb for any item: pins it in the Pond on screen.
    @discardableResult
    func openAsTab(_ item: TabItem) -> Bool {
        if let key = item.duckSession.flatMap({ SessionKey(stringValue: $0) }) { return pinDuck(key) }
        return Navigator.shared.pinItem(item)
    }

    func isPinned(_ item: TabItem) -> Bool { Navigator.shared.isPinned(item) }

    /// Unpins `item` (the Pond on screen). The page underneath resumes when it was the current one.
    func unpin(_ item: TabItem) { closePondItem(item) }
}
