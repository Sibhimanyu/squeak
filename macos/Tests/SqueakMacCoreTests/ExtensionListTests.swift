import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct ExtensionListTests {
    private let addons = [
        AddonInfo(id: "conductor", name: "Conductor", blurb: "b", available: true, enabled: true),
        AddonInfo(id: "rasanai", name: "RasanAI", blurb: "r", available: true, enabled: false),
    ]

    @Test func mergesAddonsThenBuiltIns() {
        let items = ExtensionList.items(addons: addons, telegram: nil, cliq: nil, voice: nil)
        #expect(items.map(\.id) == ["conductor", "rasanai", "telegram", "cliq", "calls"])
        #expect(items.map(\.status) == [.added, .notAdded, .notAdded, .notAdded, .notAdded])
    }

    @Test func sidebarListsOnlyAddedExtensions() {
        let items = ExtensionList.items(
            addons: addons, telegram: ChannelsStatus.Telegram(configured: true, polling: .ok), cliq: nil, voice: nil)
        #expect(ExtensionList.sidebarSections(items) == [.addons, .hostLink, .telegram])
    }
}
