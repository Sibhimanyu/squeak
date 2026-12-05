import SqueakMacCore
import SwiftUI

private struct ChatViewKey: EnvironmentKey { static let defaultValue: ChatView? = nil }

extension EnvironmentValues {
    /// The shared view of the chat this page shows: nil for a chat Squeak does not run, and for the first frame before the
    /// claim lands (readers then fall back to what this Mac last held: `AppModel.timeline(for:)`).
    var chatView: ChatView? {
        get { self[ChatViewKey.self] }
        set { self[ChatViewKey.self] = newValue }
    }
}

/// The one place a page claims a chat. While the page is mounted the chat is held (`ChatFollowers.claim`), so its follow runs
/// and its `ChatView` is the same object in every place that shows the chat; when the page goes the claim is released, and
/// the last release ends the follow. Hiding and showing the window never restarts it: the task id carries the chat only.
private struct ChatViewModifier: ViewModifier {
    @Environment(AppModel.self) private var model
    let session: HostSession

    func body(content: Content) -> some View {
        content
            .environment(\.chatView, session.source == .squeak ? model.chat(session.key) : nil)
            .task(id: "native-\(session.key.stringValue)") {
                guard session.source == .squeak else { return }
                await model.runNativeChat(session)
            }
    }
}

extension View {
    /// Claims `session`'s chat for this page and puts its `ChatView` in the environment.
    func chatView(_ session: HostSession) -> some View { modifier(ChatViewModifier(session: session)) }
}
