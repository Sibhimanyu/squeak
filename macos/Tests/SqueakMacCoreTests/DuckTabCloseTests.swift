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

@Suite struct DuckTabCloseTests {
    @Test func closingADuckTabSendsOpenFalseOnce() async {
        let spy = Spy()
        let out = await DuckTabPolicy.setOpen(duckId: "A", open: false, isHostMac: true, via: spy)
        #expect(out == .sent)
        #expect(await spy.calls == ["A:false"])
    }

    @Test func theRostersReopenSendsOpenTrue() async {
        let spy = Spy()
        let out = await DuckTabPolicy.setOpen(duckId: "A", open: true, isHostMac: true, via: spy)
        #expect(out == .sent)
        #expect(await spy.calls == ["A:true"])
    }

    @Test func aJoinedPondClosesLocallyAndSendsNothing() async {
        let spy = Spy()
        #expect(await DuckTabPolicy.setOpen(duckId: "A", open: false, isHostMac: false, via: spy) == .localOnly)
        #expect(await DuckTabPolicy.setOpen(duckId: nil, open: false, isHostMac: true, via: spy) == .localOnly)
        #expect(await spy.calls.isEmpty)
    }

    @Test func aRefusedCloseSaysSoSoTheTabComesBack() async {
        let spy = Spy()
        await spy.setFail()
        #expect(await DuckTabPolicy.setOpen(duckId: "A", open: false, isHostMac: true, via: spy) == .failed)
    }

    @Test func theRosterAndRoomShareTheClientsRoute() {
        // The roster's action and the client call hit the same route; the client method is what both send.
        #expect(DuckAction.setOpen(duck: "A", open: true).request.path == "/native/ducks/A/state")
    }

    @Test func aFailedCloseShowsTheTabAgain() {
        var s = TabStore()
        s.hideDuck("A")
        s.showDuck("A")
        #expect(s.duckTabs(openIds: ["A", "B"]) == ["A", "B"])
    }
}
