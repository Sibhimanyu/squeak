import Foundation
import Testing

@testable import SqueakMacCore

// Opening a Duck: which Pond it belongs to and why it cannot open (`DuckOpenRoute`), the card the Stage's bar names for it, the
// session a card names, and the artifact chips on a result card.

private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

private func card(_ id: String, session: String = "s-pip", status: WorkCardStatus = .working, started: Int64 = 1_000, ended: Int64? = nil, outcome: String? = nil) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-pip", name: "Pip", sessionId: session), status: status, startedAt: started, endedAt: ended, outcome: outcome)
}

@Suite("Open a Duck: the session a card names")
struct DuckSessionLookupTests {
    @Test func aCardWhoseSessionIsMissingHasNoChat() {
        #expect(DuckSessionLookup.sessionKey(forCardSession: "s-gone", known: [(id: "s-pip", key: key("s-pip"))]) == nil)
        #expect(DuckSessionLookup.sessionKey(forCardSession: "", known: [(id: "", key: key("x"))]) == nil)
        #expect(DuckSessionLookup.sessionKey(forCardSession: "s-pip", known: [(id: "s-pip", key: key("s-pip"))]) == key("s-pip"))
    }
}

@Suite("Open a Duck: the card the Stage names for it")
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

@Suite("Open a Duck: every Duck click opens in its own pond")
struct DuckOpenRouteTests {
    private func inputs(
        session: String = "s-pip", pond: String? = "pond-a", native: Bool = true, here: Bool = true, closed: Bool = false
    ) -> DuckOpenInputs {
        DuckOpenInputs(sessionId: session, duckName: "Pip", duckPond: pond, pondIsNative: native, chatOnThisMac: here, isClosed: closed)
    }

    @Test func aDuckOpensInItsOwnPond() {
        #expect(DuckOpenRoute.decide(inputs()) == .open(pond: "pond-a", setsOpen: false))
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
        #expect(DuckOpenRoute.decide(own) == .open(pond: "pond-a", setsOpen: false))
        var none = inputs(native: false, here: false)
        none.memberDuckId = ""
        #expect(DuckOpenRoute.decide(none) == .cannot(.ownerMacOnly(name: "Pip")))
    }

    @Test func aMemberRemotePondWithNoSharedTimelineCannotOpen() {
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

    @Test func aClosedDuckIsBroughtBackByOpeningIt() {
        #expect(DuckOpenRoute.decide(inputs(closed: true)) == .open(pond: "pond-a", setsOpen: true))
    }

    @Test func noPondAndEmptySessionAreRefused() {
        #expect(DuckOpenRoute.decide(inputs(pond: nil)) == .cannot(.noPond(name: "Pip")))
        #expect(DuckOpenRefusal.noPond(name: "Mithu").words == "Mithu isn't in a pond.")
        #expect(DuckOpenRoute.decide(inputs(session: "")) == .cannot(.notOnThisMac(name: "Pip")))
    }
}
