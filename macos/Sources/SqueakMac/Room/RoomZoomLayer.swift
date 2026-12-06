import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room v3, the zoom: a work card grows into its Duck's real chat in place, and Esc (or a pinch out) shrinks it back.
//
// The chat is `SessionDetail(session:)` for the Duck, in a layer ABOVE the Room's feed (never a row inside it): the feed stays
// mounted underneath, so its scroll position and row ids are exactly as they were. The card and the layer share one geometry
// namespace: the card's frame becomes the layer's frame and back. The chat inside the layer keeps its final size and is only
// revealed by the growing frame (a chat is never resized while it animates). The state is `RoomZoom` (Core); the chat itself is
// loaded through `AppModel.beginRoomZoomChat`, which leaves the page the Room.

enum RoomZoomID {
    static func layer(_ cardId: String) -> String { "zoom:" + cardId }
}

extension EnvironmentValues {
    @Entry var roomZoomNamespace: Namespace.ID?
}

// MARK: Driving the state

extension PondRoomModel {
    /// A card (or a Duck) was pressed or pinched: it zooms into its Duck's chat. With no chat for it on this Mac nothing zooms and the caller opens
    /// the chat instead (`.openChat`).
    @discardableResult
    func zoomIn(card: WorkCard, app: AppModel) -> RoomZoom.Outcome {
        zoomIn(.card(card.id), sessionId: card.duck.sessionId, app: app)
    }

    /// A Duck zooms into its chat: onto its card, or as a bare session when it holds none.
    @discardableResult
    func zoomIn(_ target: RoomZoom.Target, sessionId: String, app: AppModel) -> RoomZoom.Outcome {
        guard zoom.phase == .idle else { return .ignored }
        let known = app.allSessions.filter { $0.source == .squeak }.map { (id: NativeAdapter.nativeId($0) ?? $0.key.hostSessionId, key: $0.key) }
        let key = RoomZoomTarget.sessionKey(forCardSession: sessionId, known: known)
            ?? app.pondDuckSession(sessionId)?.key
        guard let key else { return .openChat }
        // The layer grows first (its surface and header need nothing from the chat); the chat loads on the next turn of the run
        // loop, after that frame is committed, and the layer mounts the chat once it is loaded (`RoomZoomLayer.body`). The load
        // saves the old draft, settles seen and paints the cached timeline: none of it should hold up the first frame.
        zoomResume = app.lastChat
        let feed = feedPosition()
        withAnimation(Motion.standard) { _ = zoom.zoomIn(target: target, sessionKey: key, feed: feed) }
        scheduleZoomSettle(app: app)
        DispatchQueue.main.async { [weak self, weak app] in
            MainActor.assumeIsolated {
                // The zoom may have closed or moved to another Duck before this turn came: then there is nothing to load.
                guard let self, let app, self.zoom.isActive, self.zoom.sessionKey == key else { return }
                app.beginRoomZoomChat(key)
            }
        }
        return .zoomed
    }

    /// A Member pressed a card: the Owner's Duck zooms read-only (`MemberDuckTimeline`); there is no local chat to load, so the zoom's
    /// session key is only a stand-in for the Duck's id. The timeline reads while the layer is up and stops when it leaves.
    @discardableResult
    func zoomInMember(card: WorkCard, pond: String, app: AppModel) -> RoomZoom.Outcome {
        guard zoom.phase == .idle else { return .ignored }
        let host = app.nativeHost
        guard case .member(let timeline) = ZoomSources.zoomSource(
            for: card, member: true, pond: pond, loader: PondsClient(host: host), sender: ZoomComposerSend(host: host))
        else { return .openChat }
        memberZoom = timeline
        zoomResume = nil
        let feed = feedPosition()
        withAnimation(Motion.standard) {
            _ = zoom.zoomIn(target: .card(card.id), sessionKey: SessionKey(provider: "member", hostSessionId: card.duck.duckId), feed: feed)
        }
        scheduleZoomSettle(app: app)
        return .zoomed
    }

    /// Esc, the collapse button or a pinch out: the layer shrinks back onto its card.
    func zoomOut(app: AppModel) {
        guard zoom.phase == .zoomingIn || zoom.phase == .zoomed else { return }
        memberZoom?.stop()
        withAnimation(Motion.standard) { _ = zoom.zoomOut() }
        scheduleZoomSettle(app: app)
    }

    /// What Esc does for the zoom: true when the key was taken.
    func handleEscape(app: AppModel) -> Bool {
        switch zoom.escape {
        case .passThrough: return false
        case .swallow: return true
        case .zoomOut: zoomOut(app: app); return true
        }
    }

    /// The layer leaves at once, with no animation: the person went elsewhere (another page, a tab opened from the zoom). The chat
    /// the Room covered is loaded again only when nothing else has taken the page.
    func dismissZoom(app: AppModel, putBackChat: Bool = true) {
        guard zoom.isActive else { return }
        zoomSettleTask?.cancel()
        endMemberZoom()
        let reload = putBackChat && app.location.isPondRoute && app.roomZoomChat == app.lastChat
        zoom.dismiss()
        app.endRoomZoomChat(restore: zoomResume, reload: reload)
        zoomResume = nil
    }

    private func endMemberZoom() { memberZoom?.stop(); memberZoom = nil }

    private func scheduleZoomSettle(app: AppModel) {
        zoomSettleTask?.cancel()
        let seconds = MotionToken.standard.resolved(reduceMotion: Motion.reduceMotion).duration + 0.05
        zoomSettleTask = Task { [weak self, weak app] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, let app else { return }
            self.settleZoom(app: app)
        }
    }

    private func settleZoom(app: AppModel) {
        let closing = zoom.phase == .zoomingOut
        if !closing { PerfSignpost.lap(.duckOpen, "zoomSettled") }
        zoom.settle()
        guard closing, !zoom.isActive else { return }
        endMemberZoom()
        let reload = app.location.isPondRoute && app.roomZoomChat == app.lastChat
        app.endRoomZoomChat(restore: zoomResume, reload: reload)
        zoomResume = nil
    }
}

// MARK: The layer

/// The zoom over the Room: the Room column, centred, holding a `DuckChatCard` (the card grown), the Room dimmed behind. The card and
/// the layer share one geometry namespace: the card's frame becomes the layer's frame and back. The chat inside keeps its final size
/// and is only revealed by the growing frame. The caller injects how the composer behaves (`composerMode`, `send`): the owner's
/// live zoom passes `.steer`.
struct RoomZoomLayer: View {
    let room: PondRoomModel
    let namespace: Namespace.ID
    /// The card the layer grew from (its title and Duck); nil if the feed no longer has it.
    let card: WorkCard?
    var composerMode: ZoomComposerMode = .steer
    var send: ((String) -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The dim and the chat's own fade: in once the frame is growing, out as it shrinks. The frame itself is the namespace's.
    @State private var shown = false

    /// How much of the Room still shows through behind the card (the mock dims it to 22%).
    private static let dim = 0.78

    var body: some View {
        let zoom = room.zoom
        if let layerId = zoom.layerId, let timeline = room.memberZoom, zoom.sessionKey != nil {
            // A Member's read-only zoom: the Owner's Duck read through the Pond, no local chat behind it.
            shell(zoom, layerId) {
                MemberDuckChatCard(
                    timeline: timeline, card: shownCard, onCollapse: { room.zoomOut(app: model) },
                    pondName: pondsModel.name(key: pondsModel.key(forProject: room.projectId)))
            }
            .accessibilityLabel("\(timeline.duckName) chat, read-only, zoomed from the Room")
        } else if let key = zoom.sessionKey, let layerId = zoom.layerId, let session = model.session(key) {
            shell(zoom, layerId) {
                DuckChatCard(
                    session: session, source: shownCard.map { .card($0) } ?? .session, projectId: room.projectId,
                    composerMode: composerMode, presentation: .zoomOverlay, chatReady: model.roomZoomChat == session.key,
                    onCollapse: { room.zoomOut(app: model) }, onDismiss: { room.dismissZoom(app: model) },
                    onOpenAsTab: { model.pinDuck(session.key) }, send: send)
            }
            .onChange(of: cardIds) { _, _ in adoptArrivedCard(session: session) }
            .accessibilityLabel("\(shownCard?.duck.name ?? model.composerDuckName(session)) chat, zoomed from the Room")
        } else {
            // The chat is gone (the Duck was removed): the card comes back.
            Color.clear.frame(width: 0, height: 0).onAppear { room.zoomOut(app: model) }
        }
    }

    /// The layer's frame, dim, geometry and gestures around whichever card the zoom holds.
    @ViewBuilder private func shell<Content: View>(_ zoom: RoomZoom, _ layerId: String, @ViewBuilder content: () -> Content) -> some View {
        let inner = content()
        ZStack {
            Button { room.zoomOut(app: model) } label: {
                Theme.bg.opacity(shown ? Self.dim : 0).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel("Collapse to the Room card").accessibilityHidden(true)
            GeometryReader { geo in
                ZStack(alignment: .top) {
                    inner
                        // The final size, always: the growing frame reveals the chat, it never resizes it.
                        .frame(width: geo.size.width, height: geo.size.height)
                        .opacity(shown ? 1 : 0)
                }
                .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                .matchedGeometryEffect(id: layerId, in: namespace, properties: .frame, isSource: zoom.layerIsSource)
            }
            // The Room's own column (780 plus the side inset on each side), centred; the card's top and bottom breathe.
            .padding(.top, 12).padding(.bottom, 14)
            .roomColumn(padded: true)
        }
        .simultaneousGesture(MagnifyGesture().onEnded { value in
            if RoomZoom.pinch(scale: Double(value.magnification), onCard: false) == .zoomOut { room.zoomOut(app: model) }
        })
        .onAppear { withAnimation(reduceMotion ? nil : Motion.standard) { shown = true } }
        .onChange(of: zoom.phase) { _, phase in
            if phase == .zoomingOut { withAnimation(reduceMotion ? nil : Motion.standard) { shown = false } }
        }
        .accessibilityElement(children: .contain)
    }

    /// The cards the Room holds now; a change is how a card arriving for the zoomed Duck is noticed.
    private var cardIds: [String] { room.feed.jobs.compactMap(\.card).map(\.id) }

    /// The card the header names: the one handed in, else the zoom's own card.
    private var shownCard: WorkCard? {
        card ?? room.zoom.cardId.flatMap { id in room.feed.jobs.compactMap(\.card).first { $0.id == id } }
    }

    /// A session zoom whose Duck just got a card becomes that card's zoom: same chat, same layer, nothing remounts.
    private func adoptArrivedCard(session: HostSession) {
        guard room.zoom.target == .session else { return }
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let mine = room.feed.jobs.compactMap(\.card).filter { $0.duck.sessionId == sessionId }
        guard case .card(let id) = DuckOpenRoute.currentTarget(sessionId: sessionId, cards: mine) else { return }
        _ = room.zoom.adoptCard(id, forSession: session.key)
    }
}

// MARK: The card's side

/// Marks a card's frame as the zoom's geometry: the layer grows out of it and shrinks back onto it.
struct RoomZoomSource: ViewModifier {
    let cardId: String
    let namespace: Namespace.ID?
    let isSource: Bool

    func body(content: Content) -> some View {
        if let namespace {
            content.matchedGeometryEffect(id: RoomZoomID.layer(cardId), in: namespace, properties: .frame, isSource: isSource)
        } else {
            content
        }
    }
}
