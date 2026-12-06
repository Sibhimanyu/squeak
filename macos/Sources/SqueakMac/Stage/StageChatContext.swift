import SqueakMacCore
import SwiftUI

// What the Stage's prompt bar and drawer tell the chat they hold (moved here from the deleted zoom card, unchanged). Lane S replaces the
// composer; until then `ChatBottomBar` and `SessionDetail` read these values.

/// What the composer does and how the chat inside it is drawn. Set by the Stage for the chat it holds; absent for every other chat
/// surface, which keeps its own composer.
struct ZoomComposerContext {
    var mode: ZoomComposerMode = .steer
    var presentation: ZoomPresentation = .zoomOverlay
    /// A Room post (the `.roomMention` mode): called with the typed words instead of sending to the Duck's chat.
    var send: ((String) -> Void)?
    /// Who the chat belongs to: its transcript draws the Duck's name and avatar on the first message of a run, steps inline.
    var duck: DuckIdentity?
    /// The Duck's own name for the composer chip, never the chat's title.
    var duckName = ""
    var pondName = ""
    /// The task's title: the opening prompt that says the same thing is not drawn again.
    var cardTitle: String?
}

extension EnvironmentValues {
    @Entry var zoomComposer: ZoomComposerContext?
    /// What the chat's bottom edge fades into and the dock sits on: the window's ground, or the card's surface.
    @Entry var chatGround: Color = Theme.bg
    /// The chat draws its transcript alone: a surface that holds the composer itself (the Stage's card) says so.
    @Entry var chatHidesDock = false
}
