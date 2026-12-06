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
        // The layer grows first (its surface and back bar need nothing from the chat); the chat loads on the next turn of the run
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

    /// Esc, the back button or a pinch out: the layer shrinks back onto its card.
    func zoomOut(app: AppModel) {
        guard zoom.phase == .zoomingIn || zoom.phase == .zoomed else { return }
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
        let reload = putBackChat && app.location.isPondRoute && app.roomZoomChat == app.lastChat
        zoom.dismiss()
        app.endRoomZoomChat(restore: zoomResume, reload: reload)
        zoomResume = nil
    }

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
        let reload = app.location.isPondRoute && app.roomZoomChat == app.lastChat
        app.endRoomZoomChat(restore: zoomResume, reload: reload)
        zoomResume = nil
    }
}

// MARK: The layer

struct RoomZoomLayer: View {
    let room: PondRoomModel
    let namespace: Namespace.ID
    /// The card the layer grew from (its title and Duck); nil if the feed no longer has it.
    let card: WorkCard?
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The chat's own fade: in once the frame is growing, out as it shrinks. The frame itself is the namespace's.
    @State private var chatShown = false

    var body: some View {
        let zoom = room.zoom
        if let key = zoom.sessionKey, let layerId = zoom.layerId, let session = model.session(key) {
            GeometryReader { geo in
                ZStack(alignment: .top) {
                    Theme.surfaceRaised
                    VStack(spacing: 0) {
                        bar(session: session)
                        // Mounted once the chat is loaded (a turn after the layer starts to grow), so it never draws the chat that was
                        // loaded under the Room; its follow starts as it mounts.
                        if model.roomZoomChat == session.key {
                            SessionDetail(session: session).id(session.key)
                        } else {
                            Color.clear
                        }
                    }
                    // The final size, always: the growing frame reveals the chat, it never resizes it.
                    .frame(width: geo.size.width, height: geo.size.height)
                    .opacity(chatShown ? 1 : 0)
                }
                .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                .matchedGeometryEffect(id: layerId, in: namespace, properties: .frame, isSource: zoom.layerIsSource)
            }
            .simultaneousGesture(MagnifyGesture().onEnded { value in
                if RoomZoom.pinch(scale: Double(value.magnification), onCard: false) == .zoomOut { room.zoomOut(app: model) }
            })
            .onAppear { withAnimation(reduceMotion ? nil : Motion.standard) { chatShown = true } }
            .onChange(of: zoom.phase) { _, phase in
                if phase == .zoomingOut { withAnimation(reduceMotion ? nil : Motion.standard) { chatShown = false } }
            }
            .accessibilityElement(children: .contain)
            .onChange(of: cardIds) { _, _ in adoptArrivedCard(session: session) }
            .accessibilityLabel("\(shownCard?.duck.name ?? duckLine(session)?.name ?? "Duck") chat, zoomed from the Room")
        } else {
            // The chat is gone (the Duck was removed): the card comes back.
            Color.clear.frame(width: 0, height: 0).onAppear { room.zoomOut(app: model) }
        }
    }

    /// The cards the Room holds now; a change is how a card arriving for the zoomed Duck is noticed.
    private var cardIds: [String] { room.feed.jobs.compactMap(\.card).map(\.id) }

    /// The card the header names: the one handed in, else the zoom's own card.
    private var shownCard: WorkCard? {
        card ?? room.zoom.cardId.flatMap { id in room.feed.jobs.compactMap(\.card).first { $0.id == id } }
    }

    /// The Duck's roster row (name and status) for a zoom with no card.
    private func duckLine(_ session: HostSession) -> RosterDuck? {
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let ducks = RoomRosterStore.shared.model(for: room.projectId).list
        let roster = RoomRoster.roster(ducks, threads: room.feed.threads)
        return (roster.open + roster.closed).first { $0.sessionId == sessionId }
    }

    /// A session zoom whose Duck just got a card becomes that card's zoom: same chat, same layer, nothing remounts.
    private func adoptArrivedCard(session: HostSession) {
        guard room.zoom.target == .session else { return }
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let mine = room.feed.jobs.compactMap(\.card).filter { $0.duck.sessionId == sessionId }
        guard case .card(let id) = DuckOpenRoute.currentTarget(sessionId: sessionId, cards: mine) else { return }
        _ = room.zoom.adoptCard(id, forSession: session.key)
    }

    /// The only chrome the zoom adds to the chat: a way back.
    private func bar(session: HostSession) -> some View {
        HStack(spacing: 10) {
            Button { room.zoomOut(app: model) } label: {
                HStack(spacing: 6) {
                    Lucide(.chevronLeft, size: 14, color: Theme.muted)
                    Text("Room").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 8).frame(height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .help("Back to the card (Esc)").accessibilityLabel("Back to the Room card")
            if let card = shownCard {
                DuckAvatar(sessionId: card.duck.sessionId, size: 18)
                Text(verbatim: card.title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
            } else {
                // No card: the Duck's name, its chat title and its status.
                let line = duckLine(session)
                DuckAvatar(sessionId: NativeAdapter.nativeId(session) ?? session.key.hostSessionId, size: 18)
                Text(verbatim: line?.name ?? session.title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                if line != nil, !session.title.isEmpty {
                    Text(verbatim: session.title).font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                }
                if let status = line?.presenceLine, !status.isEmpty {
                    Text(verbatim: status).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
                }
            }
            // The Duck's Streams, context meter, Git, rules and ⋯ (DESIGN.md "Zoom header"); the same words for a card and a bare session.
            ZoomHeaderTrail(room: room, session: session, target: room.zoom.target == .session ? .session : .card)        }
        .padding(.vertical, 6)
        // The Room's own column width (780 plus the side inset), centred; the hairline below spans the layer.
        .roomColumn(padded: true)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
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
