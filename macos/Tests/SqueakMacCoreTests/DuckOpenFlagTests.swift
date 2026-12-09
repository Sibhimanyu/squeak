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

    @Test func aRefusedFlagSaysSo() async {
        let spy = Spy()
        await spy.setFail()
        #expect(await DuckOpenFlag.set(duckId: "A", open: false, isHostMac: true, via: spy) == .failed)
    }

}
