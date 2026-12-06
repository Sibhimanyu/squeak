import SqueakMacCore
import SwiftUI

// The Duck's tab: the high-control chat (ADR 0014, amended). It is the Duck tab as it was before the zoom replaced it (Mac 2.43): the
// Duck's subheader (Streams, Git, rules, ⋯) over the chat page, so the timeline is the NativeChat one with its tool calls, skill
// calls, steps, the owner's messages, Room messages to the Duck and the Duck's replies, and the chat's own composer. Nothing here
// forks the timeline: the page is `SessionDetail`, the chat is loaded the way every surface that is not a chat page loads it
// (`AppModel.holdChat`), and `ChatTopFade` is the one soft edge under the subheader.
//
// A Member reads a Duck of an Owner through `MemberDuckTab` (below): the same page shape over the read-only mirror.

struct DuckTabChat: View {
    let session: HostSession
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 0) {
            DuckSubheader(session: session, workspace: workspace)
            // Mounted once the chat is loaded, so it never draws the chat that was loaded under the tab; its follow starts as it mounts.
            if model.heldChat == session.key {
                SessionDetail(session: session).id(session.key)
                    .modifier(ChatTopFade(active: true))
            } else {
                Color.clear
            }
        }
        .onAppear { model.holdChat(session.key) }
        // The Stage lets go of the chat it shared with this tab: the tab holds it again.
        .onChange(of: model.heldChat) { _, held in if held == nil { model.holdChat(session.key) } }
        .onDisappear { if model.heldChat == session.key { model.releaseHeldChat(restore: nil, reload: false) } }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(model.composerDuckName(session)) chat, tab")
    }
}

/// A Member's read-only Duck, as a tab: `MemberDuckTimeline` (relay-fed) drawn by `MemberDuckChatCard`. Reads while the tab is up.
struct MemberDuckTab: View {
    let pond: String
    let duckId: String
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @State private var timeline: MemberDuckTimeline?

    var body: some View {
        Group {
            if let timeline {
                MemberDuckChatCard(timeline: timeline, pondName: pondsModel.name(key: pond))
                    .accessibilityLabel("\(timeline.duckName) chat, read-only")
            } else {
                Color.clear
            }
        }
        .task(id: duckId) {
            let host = model.nativeHost
            let name = memberDuckName()
            timeline = MemberDuckTimeline(
                pond: pond, duckId: duckId, duckName: name, loader: PondsClient(host: host), sender: ZoomComposerSend(host: host))
        }
    }

    /// The Duck's name from the Pond's Room cards (a Member's Room carries each Duck's card).
    private func memberDuckName() -> String {
        guard let projectId = pondsModel.entry(pond)?.projectId else { return "Duck" }
        let cards = PondRoomStore.shared.model(for: projectId, member: true).feed.jobs.compactMap(\.card)
        return cards.first { $0.duck.duckId == duckId }?.duck.name ?? "Duck"
    }
}
