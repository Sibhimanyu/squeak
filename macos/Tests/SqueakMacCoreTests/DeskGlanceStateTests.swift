import Foundation
import Testing
@testable import SqueakMacCore

// Slice 27.1 (spec 27): `/state.deskGlance` decodes. `Fixtures/desk-glance/state.json` is written by the daemon's own
// test (`src/fleet/desk-glance.test.ts`, `UPDATE_FIXTURES=1`, never by hand), so the shape cannot drift. The Mac reads the
// groups, order and mood as sent and derives none of them.

private func fixture() throws -> Data {
    let url = try #require(Bundle.module.url(forResource: "state", withExtension: "json", subdirectory: "desk-glance"))
    return try Data(contentsOf: url)
}

@Suite struct DeskGlanceStateTests {
    @Test func decodesTheDaemonsRealGlance() throws {
        let state = try JSONDecoder().decode(DaemonState.self, from: fixture())
        let glance = try #require(state.deskGlance)
        #expect(glance.mood == .needsYou)
        #expect(glance.needsYou.map(\.key) == ["d"])
        #expect(glance.needsYou.first?.duckName == "Moss")
        #expect(glance.needsYou.first?.reason == "question")
        #expect(glance.needsYou.first?.urgency == "now")
        #expect(glance.needsYou.first?.ask == "Want me to open a PR?")
        #expect(glance.needsYou.first?.since != nil)
        // Pond order and Duck order are the daemon's; a chat in no Pond is a group with a nil id.
        #expect(glance.working.map(\.pondId) == ["p-stutalk", nil, "p-other"])
        #expect(glance.working.first?.ducks.map(\.key) == ["a", "b"])
        #expect(glance.working.first?.ducks.first?.line == "Editing the router")
        #expect(glance.rooms == [.init(pondId: "p-stutalk", unread: 3, mentions: 1), .init(pondId: "p-quiet", unread: 2, mentions: 0)])
    }

    @Test func aDaemonWithoutItLeavesItNil() throws {
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[]}"#.utf8))
        #expect(state.deskGlance == nil)
    }

    @Test func everyMoodWordDecodesAndAnUnknownOneReadsAsleep() throws {
        for (word, mood) in [("asleep", DeskMood.asleep), ("idle", .idle), ("working", .working), ("needs_you", .needsYou), ("offline", .offline), ("finished", .finished)] {
            let g = try JSONDecoder().decode(DeskGlanceState.self, from: Data(#"{"mood":"\#(word)"}"#.utf8))
            #expect(g.mood == mood)
        }
        let unknown = try JSONDecoder().decode(DeskGlanceState.self, from: Data(#"{"mood":"dancing"}"#.utf8))
        #expect(unknown.mood == .asleep)
    }

    @Test func aRowThatCannotBeReadIsDroppedNotHalfDrawn() throws {
        let json = #"{"mood":"working","needsYou":[{"title":"no key"},{"key":"k","reason":"plan"}],"working":[{"pondId":"p","ducks":[{"line":"x"},{"key":"w"}]}],"rooms":[{"unread":1},{"pondId":"p","unread":-4,"mentions":2}]}"#
        let g = try JSONDecoder().decode(DeskGlanceState.self, from: Data(json.utf8))
        #expect(g.needsYou.map(\.key) == ["k"])
        #expect(g.needsYou.first?.urgency == "now")
        #expect(g.working.first?.ducks.map(\.key) == ["w"])
        #expect(g.rooms.map(\.pondId) == ["p"])
        #expect(g.rooms.first?.unread == 0)
        #expect(g.rooms.first?.mentions == 2)
    }
}
