import Foundation
import Testing

@testable import SqueakMacCore

private actor Spy: DuckOpenSetting {
    var calls: [String] = []
    var fail = false
    func setFail() { fail = true }
    func setDuckOpen(_ duckId: String, open: Bool) async throws -> PondDuck? {
        calls.append("\(duckId):\(open)")
        if fail { throw NativeHostError.badResponse }
        return nil
    }
}

/// Open and Closed is the Duck's own flag, meaning "present in the Room". Never a tab.
@Suite struct DuckOpenFlagTests {
    @Test func closingADuckSendsOpenFalseOnce() async {
        let spy = Spy()
        let out = await DuckOpenFlag.set(duckId: "A", open: false, isHostMac: true, via: spy)
        #expect(out == .sent)
        #expect(await spy.calls == ["A:false"])
    }

    @Test func bringingADuckBackSendsOpenTrue() async {
        let spy = Spy()
        let out = await DuckOpenFlag.set(duckId: "A", open: true, isHostMac: true, via: spy)
        #expect(out == .sent)
        #expect(await spy.calls == ["A:true"])
    }

    @Test func aJoinedPondSendsNothing() async {
        let spy = Spy()
        #expect(await DuckOpenFlag.set(duckId: "A", open: false, isHostMac: false, via: spy) == .localOnly)
        #expect(await DuckOpenFlag.set(duckId: nil, open: false, isHostMac: true, via: spy) == .localOnly)
        #expect(await DuckOpenFlag.set(duckId: "", open: false, isHostMac: true, via: spy) == .localOnly)
        #expect(await spy.calls.isEmpty)
    }

    @Test func aRefusedFlagSaysSo() async {
        let spy = Spy()
        await spy.setFail()
        #expect(await DuckOpenFlag.set(duckId: "A", open: false, isHostMac: true, via: spy) == .failed)
    }

    @Test func theRosterAndRoomShareTheClientsRoute() {
        // The roster's action and the client call hit the same route; the client method is what both send.
        #expect(DuckAction.setOpen(duck: "A", open: true).request.path == "/native/ducks/A/state")
    }

    /// Opening a Closed Duck is `openDuck`'s own rule (`DuckOpenRoute`, `setsOpen`), not a tab's.
    @Test func openingAClosedDuckSetsItOpenThroughTheRoute() {
        let route = DuckOpenRoute.decide(DuckOpenInputs(
            sessionId: "s1", duckName: "Mithu", duckPond: "p", pondIsNative: true, chatOnThisMac: true, isClosed: true, cards: [],
            shownPond: nil, roomShown: false))
        guard case .zoom(_, _, _, let setsOpen) = route else { Issue.record("expected a zoom"); return }
        #expect(setsOpen)
    }
}
