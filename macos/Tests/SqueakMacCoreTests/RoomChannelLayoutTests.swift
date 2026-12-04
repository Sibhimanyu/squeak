import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Room channel layout")
struct RoomChannelLayoutTests {
    private func source(_ path: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appendingPathComponent("Sources/" + path), encoding: .utf8)
    }

    @Test func feedAndComposerUseChannelEdges() throws {
        let view = try source("SqueakMac/PondRoomView.swift")
        #expect(!view.contains("740 + 2 * Metrics.readingInset"), "a channel must not return to a centred transcript column")
        #expect(view.contains("RoomRowPlan.channelInset - RoomRowPlan.rowSidePad"))
        #expect(RoomRowPlan.channelInset >= RoomRowPlan.rowSidePad)
        #expect(RoomRowPlan.rowPad * 2 < RoomRowPlan.groupLead, "continuations are closer than new senders")
    }

    @Test func updatesAreMessagesRatherThanRaisedCards() throws {
        let view = try source("SqueakMac/Room/RoomCardView.swift")
        #expect(!view.contains(".background(Theme.surfaceRaised"))
        #expect(!view.contains("strokeBorder"))
        #expect(view.contains(".textSelection(.enabled)"))
        #expect(view.contains(".popover(isPresented: $showDetails"), "long details remain available")
    }

    @Test func searchHasAVisibleEntryPoint() throws {
        let view = try source("SqueakMac/PondRoomView.swift")
        #expect(view.contains("Label(\"Search\", systemImage: \"magnifyingglass\")"))
        #expect(view.contains("Button { search.open() }"))
    }
}
