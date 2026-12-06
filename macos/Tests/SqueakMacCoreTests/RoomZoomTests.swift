import Foundation
import Testing

@testable import SqueakMacCore

// Room v3 lane E: the zoom state (card to chat and back), Esc in every phase, the feed underneath staying put, the rail following
// the zoomed Duck, the sidebar's Duck click, and the artifact chips on a result card.

private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

private func card(_ id: String, session: String = "s-pip", status: WorkCardStatus = .working, started: Int64 = 1_000, ended: Int64? = nil, outcome: String? = nil) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-pip", name: "Pip", sessionId: session), status: status, startedAt: started, endedAt: ended, outcome: outcome)
}

/// The feed as the Room holds it: row ids oldest first and where the scroll sits. A late arrival is an append (the feed is append-only
/// and id-stable); the zoom layer never touches it.
private struct FeedModel {
    var position = RoomFeedPosition(rowIds: ["w:t1", "g:1", "w:t2", "g:2", "g:3"], anchorId: "g:1", offset: 42)
    mutating func arrive(_ id: String) { position.rowIds.append(id) }
}

@Suite("Room zoom: state")
struct RoomZoomStateTests {
    @Test func roundTripKeepsTheFeedAnchorAndRowIds() {
        var feed = FeedModel()
        let before = feed.position
        var z = RoomZoom()
        #expect(z.zoomIn(cardId: "t1", sessionKey: key("s-pip"), feed: feed.position) == .zoomed)
        #expect(z.phase == .zoomingIn && z.cardId == "t1" && z.presence(of: "t1") == .placeholder && z.presence(of: "t2") == .shown && z.layerIsSource)
        z.settle()
        #expect(z.phase == .zoomed)
        // The layer is above the feed: a row arriving while zoomed is just an append; nothing else moves.
        feed.arrive("g:4")
        #expect(feed.position.anchorId == before.anchorId && feed.position.offset == before.offset)
        #expect(Array(feed.position.rowIds.prefix(before.rowIds.count)) == before.rowIds)
        let closing = z.zoomOut()
        #expect(closing)
        #expect(z.phase == .zoomingOut && z.presence(of: "t1") == .landing && !z.layerIsSource)
        // Nothing to put back: the feed stood on the saved anchor the whole time.
        #expect(z.restore(current: feed.position) == nil)
        z.settle()
        #expect(z.phase == .idle && z.cardId == nil && z.sessionKey == nil && z.savedAnchor == nil && !z.isActive)
        #expect(z.presence(of: "t1") == .shown)
    }

    @Test func aFeedThatMovedIsPutBackToTheSavedAnchor() {
        var z = RoomZoom()
        let saved = RoomFeedPosition(rowIds: ["a", "b", "c"], anchorId: "b", offset: 10)
        z.zoomIn(cardId: "t1", sessionKey: key("s"), feed: saved)
        let moved = RoomFeedPosition(rowIds: ["a", "b", "c", "d"], anchorId: "c", offset: 0)
        let put = z.restore(current: moved)
        #expect(put?.anchorId == "b" && put?.offset == 10 && put?.rowIds == moved.rowIds)
        // A saved row that is gone leaves the scroll alone.
        #expect(z.restore(current: RoomFeedPosition(rowIds: ["x"], anchorId: "x")) == nil)
    }

    @Test func aCardWhoseSessionIsMissingDoesNotZoom() {
        var z = RoomZoom()
        #expect(z.zoomIn(cardId: "t1", sessionKey: nil, feed: FeedModel().position) == .openChat)
        #expect(z.phase == .idle && !z.isActive && !z.showsLayer)
        #expect(RoomZoomTarget.sessionKey(forCardSession: "s-gone", known: [(id: "s-pip", key: key("s-pip"))]) == nil)
        #expect(RoomZoomTarget.sessionKey(forCardSession: "", known: [(id: "", key: key("x"))]) == nil)
        #expect(RoomZoomTarget.sessionKey(forCardSession: "s-pip", known: [(id: "s-pip", key: key("s-pip"))]) == key("s-pip"))
    }

    @Test func aSecondZoomIsIgnoredWhileOneIsOn() {
        var z = RoomZoom()
        z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position)
        #expect(z.zoomIn(cardId: "t2", sessionKey: key("b"), feed: FeedModel().position) == .ignored)
        #expect(z.cardId == "t1" && z.sessionKey == key("a"))
        z.settle(); z.zoomOut()
        #expect(z.zoomIn(cardId: "t2", sessionKey: key("b"), feed: FeedModel().position) == .ignored)
    }

    @Test func closingWhileOpeningReversesFromWhereItIs() {
        var z = RoomZoom()
        z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position)
        let first = z.zoomOut()
        let second = z.zoomOut()
        #expect(first && z.phase == .zoomingOut)
        #expect(!second)
        z.settle()
        #expect(z.phase == .idle)
        var idle = RoomZoom()
        let closed = idle.zoomOut()
        #expect(!closed)
        idle.settle()
        #expect(idle.phase == .idle)
    }

    @Test func dismissLeavesAtOnce() {
        var z = RoomZoom()
        z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position)
        z.settle(); z.dismiss()
        #expect(z.phase == .idle && z.sessionKey == nil)
    }
}

@Suite("Room zoom: Esc and pinch")
struct RoomZoomEscapeTests {
    private func zoom(in phase: RoomZoom.Phase) -> RoomZoom {
        var z = RoomZoom()
        switch phase {
        case .idle: break
        case .zoomingIn: z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position)
        case .zoomed: z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position); z.settle()
        case .zoomingOut: z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position); z.settle(); z.zoomOut()
        }
        return z
    }

    @Test func escInEveryPhase() {
        #expect(zoom(in: .idle).escape == .passThrough)
        #expect(zoom(in: .zoomingIn).escape == .zoomOut)
        #expect(zoom(in: .zoomed).escape == .zoomOut)
        #expect(zoom(in: .zoomingOut).escape == .swallow)
    }

    @Test func theWindowRuleClosesTheZoomBeforeLeavingTheRoom() {
        #expect(EscapeRule.step(overlayOpen: false, page: .roomZoomed, turnRunning: false) == .unzoom)
        #expect(EscapeRule.step(overlayOpen: true, page: .roomZoomed, turnRunning: false) == .nothing)
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false) == .toDashboard)
    }

    @Test func pinchThresholds() {
        #expect(RoomZoom.pinch(scale: 1.4, onCard: true) == .zoomIn)
        #expect(RoomZoom.pinch(scale: 1.05, onCard: true) == .none)
        #expect(RoomZoom.pinch(scale: 0.6, onCard: true) == .none)
        #expect(RoomZoom.pinch(scale: 0.6, onCard: false) == .zoomOut)
        #expect(RoomZoom.pinch(scale: 0.95, onCard: false) == .none)
        #expect(RoomZoom.pinch(scale: 1.6, onCard: false) == .none)
        #expect(RoomZoom.pinch(scale: .nan, onCard: true) == .none)
        #expect(RoomZoom.pinch(scale: 0, onCard: false) == .none)
    }
}

@Suite("Room zoom: the rail follows the Duck")
struct RailContextTests {
    private func zoomed(_ id: String = "a") -> RoomZoom {
        var z = RoomZoom()
        z.zoomIn(cardId: "t1", sessionKey: key(id), feed: FeedModel().position)
        z.settle()
        return z
    }

    @Test func switchingIntoAndOutOfTheZoom() {
        var z = RoomZoom()
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .pond)
        z.zoomIn(cardId: "t1", sessionKey: key("a"), feed: FeedModel().position)
        // Opening: the rail already follows the Duck the card is zooming into.
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .duck(key("a")))
        z.settle()
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .duck(key("a")))
        z.zoomOut()
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .pond)
        z.settle()
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .pond)
    }

    @Test func aChatTabAndOtherPagesStayAsTheyWere() {
        #expect(RailContext.for(roomZoom: RoomZoom(), duckView: key("tab"), onPondPage: false) == .duck(key("tab")))
        #expect(RailContext.for(roomZoom: RoomZoom(), duckView: nil, onPondPage: false) == .none)
        // A zoom never changes a page that is not a Pond page.
        #expect(RailContext.for(roomZoom: zoomed(), duckView: key("tab"), onPondPage: false) == .duck(key("tab")))
        #expect(RailContext.for(roomZoom: zoomed(), duckView: nil, onPondPage: false) == .none)
    }
}

@Suite("Room zoom: a session target")
struct RoomZoomSessionTargetTests {
    private let feed = RoomFeedPosition(rowIds: ["g:1"], anchorId: "g:1")

    @Test func zoomsInAndEscClosesIt() {
        var z = RoomZoom()
        let outcome = z.zoomIn(target: .session, sessionKey: key("s-idle"), feed: feed)
        #expect(outcome == .zoomed)
        #expect(z.phase == .zoomingIn && z.target == .session && z.cardId == nil && z.sessionKey == key("s-idle"))
        // No card row is hidden for a session zoom.
        #expect(z.presence(of: "t1") == .shown)
        #expect(z.escape == .zoomOut)
        z.settle()
        let closing = z.zoomOut()
        #expect(closing)
        z.settle()
        #expect(!z.isActive && z.target == nil && z.layerId == nil)
    }

    @Test func railFollowsTheZoomedSession() {
        var z = RoomZoom()
        z.zoomIn(target: .session, sessionKey: key("s-idle"), feed: feed); z.settle()
        #expect(RailContext.for(roomZoom: z, duckView: nil, onPondPage: true) == .duck(key("s-idle")))
    }

    @Test func switchingDucksLeavesThenZoomsTheOther() {
        var z = RoomZoom()
        z.zoomIn(target: .session, sessionKey: key("a"), feed: feed); z.settle()
        // A zoom in flight ignores a second one; the app dismisses first, as it does between cards.
        let second = z.zoomIn(target: .session, sessionKey: key("b"), feed: feed)
        #expect(second == .ignored)
        z.dismiss()
        let third = z.zoomIn(target: .card("t2"), sessionKey: key("b"), feed: feed)
        #expect(third == .zoomed)
        #expect(z.sessionKey == key("b") && z.cardId == "t2" && z.presence(of: "t2") == .placeholder)
    }

    @Test func aCardArrivingForTheZoomedSessionKeepsTheLayerAndChat() {
        var z = RoomZoom()
        z.zoomIn(target: .session, sessionKey: key("a"), feed: feed); z.settle()
        let layer = z.layerId, phase = z.phase
        let adopted = z.adoptCard("t9", forSession: key("a"))
        #expect(adopted)
        #expect(z.target == .card("t9") && z.cardId == "t9")
        #expect(z.layerId == layer && z.sessionKey == key("a") && z.phase == phase)
        // The card has no frame to land on: its row is not hidden.
        #expect(z.presence(of: "t9") == .shown)
    }

    @Test func aCardForAnotherSessionOrWhileClosingIsNotAdopted() {
        var z = RoomZoom()
        let idle = z.adoptCard("t9", forSession: key("a"))
        z.zoomIn(target: .session, sessionKey: key("a"), feed: feed); z.settle()
        let other = z.adoptCard("t9", forSession: key("b"))
        z.zoomOut()
        let closing = z.adoptCard("t9", forSession: key("a"))
        #expect(!idle && !other && !closing)
        #expect(z.target == .session)
    }
}

@Suite("Room zoom: what a Duck zooms onto")
struct DuckCurrentTargetTests {
    @Test func itsOwnCard() {
        let cards = [card("t1", session: "s-pip", status: .working, started: 100), card("t2", session: "s-bean", started: 200)]
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-pip", cards: cards) == .card("t1"))
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-bean", cards: cards) == .card("t2"))
    }

    @Test func theBareSessionWhenItHoldsNoCard() {
        let cards = [card("t1", session: "s-pip")]
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-other", cards: cards) == .session)
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-pip", cards: []) == .session)
    }

    @Test func prefersOpenWorkOverASettledCard() {
        let cards = [
            card("old", session: "s-pip", status: .working, started: 100),
            card("new", session: "s-pip", status: .done, started: 900, ended: 950, outcome: "PR #1 merged"),
        ]
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-pip", cards: cards) == .card("old"))
        let settledOnly = [card("a", session: "s-pip", status: .done, started: 100, ended: 150, outcome: "Done"), card("b", session: "s-pip", status: .done, started: 300, ended: 350, outcome: "Done")]
        #expect(DuckOpenRoute.currentTarget(sessionId: "s-pip", cards: settledOnly) == .card("b"))
    }
}

@Suite("Work card: artifacts")
struct WorkArtifactTests {
    private func decode(_ json: String) throws -> WorkCard { try JSONDecoder().decode(WorkCard.self, from: Data(json.utf8)) }

    private func resultJSON(artifacts: String?, kind: String = "result") -> String {
        """
        {"id":"t1","postId":"p1","title":"Make the poster","duck":{"duckId":"d","name":"Pip","sessionId":"s-pip"},"status":"done",
         "moment":{"kind":"\(kind)","summary":"Made it"\(artifacts.map { ",\"artifacts\":\($0)" } ?? "")}}
        """
    }

    @Test func decodesChipsWithAndWithoutThumbs() throws {
        let c = try decode(resultJSON(artifacts: """
        [{"id":"a1","kind":"canvas","title":"Poster","thumb":"https://x/t.png","openPath":"/p/poster.canvas"},
         {"id":"a2","kind":"screenshot","openPath":"/p/shot.png"},
         {"id":"a3","kind":"design","title":"Logo","openPath":"/p/logo.design"}]
        """))
        #expect(c.artifacts.map(\.id) == ["a1", "a2", "a3"])
        #expect(c.artifacts[0].thumb == "https://x/t.png" && c.artifacts[1].thumb == nil)
        #expect(c.artifacts[1].label == "Screenshot" && c.artifacts[0].label == "Poster")
        #expect(c.artifacts.map(\.kind) == [.canvas, .screenshot, .design])
    }

    @Test func absentMeansNoneAndBadEntriesAreSkipped() throws {
        #expect(try decode(resultJSON(artifacts: nil)).artifacts.isEmpty)
        let c = try decode(resultJSON(artifacts: """
        [{"id":"ok","kind":"canvas","openPath":"/p/a"},{"id":"x","kind":"video","openPath":"/p/v"},"junk"]
        """))
        #expect(c.artifacts.map(\.id) == ["ok"])  // no openPath is tolerated now (a Member card drops it): see WorkCardCountsTests
    }

    @Test func onlyAResultMomentCarriesThem() throws {
        let c = try decode(resultJSON(artifacts: #"[{"id":"a","kind":"canvas","openPath":"/p/a"}]"#, kind: "failure"))
        #expect(c.artifacts.isEmpty)
    }

    @Test func presentationHandsThemToTheResultSection() throws {
        let c = try decode(resultJSON(artifacts: #"[{"id":"a","kind":"canvas","title":"Poster","openPath":"/p/a"}]"#))
        let found = WorkCardPresentation(c).sections.compactMap { s -> WorkCardPresentation.Result? in if case .result(let r) = s { r } else { nil } }.first
        #expect(found?.artifacts.map(\.id) == ["a"])
    }
}

@Suite("Room zoom: every Duck click zooms in its own pond")
struct DuckOpenRouteTests {
    private func inputs(
        session: String = "s-pip", pond: String? = "pond-a", native: Bool = true, here: Bool = true, closed: Bool = false,
        cards: [WorkCard] = [], shown: String? = nil, room: Bool = false
    ) -> DuckOpenInputs {
        DuckOpenInputs(sessionId: session, duckName: "Pip", duckPond: pond, pondIsNative: native, chatOnThisMac: here, isClosed: closed, cards: cards, shownPond: shown, roomShown: room)
    }

    @Test func everyEntryZoomsInTheDucksOwnPond() {
        // Dashboard, a tab, another pond's Room, its own Room: always a zoom in pond-a, never a tab.
        let cards = [card("t1", session: "s-pip")]
        for (shown, room) in [(nil, false), ("pond-a", false), ("pond-b", true), ("pond-a", true)] as [(String?, Bool)] {
            let r = DuckOpenRoute.decide(inputs(cards: cards, shown: shown, room: room))
            guard case .zoom(let pond, let target, _, _) = r else { Issue.record("not a zoom: \(r)"); continue }
            #expect(pond == "pond-a" && target == .card("t1"))
        }
    }

    @Test func theMithuCaseAnIdleDuckInAnotherPondsRoom() {
        #expect(DuckOpenRoute.decide(inputs(shown: "pond-b", room: true)) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: false))
        #expect(DuckOpenRoute.decide(inputs(shown: nil, room: false)) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: false))
        // The Dashboard of its own pond is not its Room.
        #expect(DuckOpenRoute.decide(inputs(shown: "pond-a", room: false)) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: false))
    }

    @Test func itsOwnRoomShownMeansNoNavigation() {
        #expect(DuckOpenRoute.decide(inputs(shown: "pond-a", room: true)) == .zoom(pond: "pond-a", target: .session, navigate: false, setsOpen: false))
    }

    @Test func picksOpenWorkOverSettledThenNewest() {
        let cards = [
            card("old", session: "s-pip", status: .working, started: 100),
            card("new", session: "s-pip", status: .done, started: 900, ended: 950, outcome: "PR #1 merged"),
            card("other", session: "s-bean", started: 5_000),
        ]
        #expect(DuckOpenRoute.decide(inputs(cards: cards)) == .zoom(pond: "pond-a", target: .card("old"), navigate: true, setsOpen: false))
        let settled = [card("a", status: .done, started: 100, ended: 150, outcome: "Done"), card("b", status: .done, started: 300, ended: 350, outcome: "Done")]
        #expect(DuckOpenRoute.decide(inputs(cards: settled)) == .zoom(pond: "pond-a", target: .card("b"), navigate: true, setsOpen: false))
        let two = [card("x", status: .working, started: 100), card("y", status: .working, started: 200)]
        #expect(DuckOpenRoute.decide(inputs(cards: two)) == .zoom(pond: "pond-a", target: .card("y"), navigate: true, setsOpen: false))
    }

    @Test func aMemberRemotePondReadsASharedDuckReadOnly() {
        var shared = inputs(native: false, here: false)
        shared.memberDuckId = "duck-1"
        #expect(DuckOpenRoute.decide(shared) == .memberReadOnly(duckId: "duck-1"))
        // The card's session is blank for a Member: still the shared timeline.
        shared.sessionId = ""
        #expect(DuckOpenRoute.decide(shared) == .memberReadOnly(duckId: "duck-1"))
        // A native pond never takes this road, and an empty id is no shared timeline.
        var own = inputs()
        own.memberDuckId = "duck-1"
        #expect(DuckOpenRoute.decide(own) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: false))
        var none = inputs(native: false, here: false)
        none.memberDuckId = ""
        #expect(DuckOpenRoute.decide(none) == .cannot(.ownerMacOnly(name: "Pip")))
    }

    @Test func aMemberRemotePondWithNoSharedTimelineCannotZoom() {
        let r = DuckOpenRoute.decide(inputs(native: false, here: false))
        #expect(r == .cannot(.ownerMacOnly(name: "Pip")))
        guard case .cannot(let why) = r else { return }
        #expect(why.words.contains("Owner's Mac"))
    }

    @Test func aChatNotOnThisMacIsRefused() {
        let r = DuckOpenRoute.decide(inputs(here: false))
        #expect(r == .cannot(.notOnThisMac(name: "Pip")))
        #expect(DuckOpenRefusal.notOnThisMac(name: "Mithu").words == "Mithu's chat isn't on this Mac.")
    }

    @Test func aClosedDuckIsOpenedByZooming() {
        #expect(DuckOpenRoute.decide(inputs(closed: true)) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: true))
    }

    @Test func noPondAndEmptySessionAreRefused() {
        #expect(DuckOpenRoute.decide(inputs(pond: nil)) == .cannot(.noPond(name: "Pip")))
        #expect(DuckOpenRefusal.noPond(name: "Mithu").words == "Mithu isn't in a pond.")
        #expect(DuckOpenRoute.decide(inputs(session: "")) == .cannot(.notOnThisMac(name: "Pip")))
    }
}
