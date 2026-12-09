import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct ExtensionActionsTests {

    @Test func errorStaysOnItsCardAndClearsOnRetry() {
        var s = ExtensionActionState()
        _ = s.begin("cliq")
        s.finish("cliq", error: ExtensionActionState.timedOutMessage("Zoho Cliq"))
        #expect(s.error("cliq") == "Zoho Cliq didn't answer in time. Try again.")
        #expect(s.error("telegram") == nil)
        let again = s.begin("cliq")
        #expect(again)
        #expect(s.error("cliq") == nil)
    }

    @Test func daemonOnlyAddonsOfferAddWhenAvailable() {
        let addons = [
            AddonInfo(id: "conductor", name: "Conductor", blurb: "", available: true, enabled: false),
            AddonInfo(id: "codex", name: "Codex (external)", blurb: "", available: true, enabled: false),
            AddonInfo(id: "gone", name: "Gone", blurb: "", available: false, enabled: false),
        ]
        let items = ExtensionList.items(addons: addons, telegram: nil, cliq: nil, voice: nil)
        #expect(items[0].offersAdd && !items[0].notInThisBuild)
        #expect(items[1].offersAdd && items[1].canAdd && !items[1].notInThisBuild)
        #expect(!items[2].canAdd)
        #expect(items[3].offersAdd)
    }
}
