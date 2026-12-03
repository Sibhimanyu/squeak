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

    // 08.4: opening a Duck's chat from anywhere sets it Open.
    @Test func openingAClosedOwnDucksChatOpensIt() {
        #expect(DuckTabPolicy.opensOnShow(duckId: "A", isOpen: false, isHostMac: true))
    }

    @Test func openingAnOpenDuckSendsNothing() {
        #expect(!DuckTabPolicy.opensOnShow(duckId: "A", isOpen: true, isHostMac: true))
    }

    @Test func aJoinedPondStaysAsItsOwnerHasIt() {
        #expect(!DuckTabPolicy.opensOnShow(duckId: "A", isOpen: false, isHostMac: false))
    }

    @Test func noDuckOrNoRosterYetSendsNothing() {
        #expect(!DuckTabPolicy.opensOnShow(duckId: nil, isOpen: false, isHostMac: true))
        #expect(!DuckTabPolicy.opensOnShow(duckId: "", isOpen: false, isHostMac: true))
        #expect(!DuckTabPolicy.opensOnShow(duckId: "A", isOpen: nil, isHostMac: true))
    }

    /// Search, notifications, the closed list and the strip all end in `AppModel.select`; nothing else may put a chat on screen.
    @Test func selectIsTheOnlyWayAChatReachesTheScreen() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Sources/SqueakMac").standardized
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter { $0.pathExtension == "swift" }
        #expect(!files.isEmpty)
        var setters: [String] = []
        for f in files where try String(contentsOf: f, encoding: .utf8).contains("location = .chat(") { setters.append(f.lastPathComponent) }
        #expect(setters == ["AppModel.swift"])
    }
}
