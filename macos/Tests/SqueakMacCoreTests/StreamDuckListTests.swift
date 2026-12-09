import Foundation
import Testing
@testable import SqueakMacCore

/// The Pond Streams wire additions: `duckList`, `openDucks`, `closedDucks`, `phase`, `finishedCount` (all optional: an older daemon
/// omits them), the Active / Finished split, and what Clean up says.
@Suite struct StreamDuckListTests {
    private func decode(_ json: String) throws -> [PondStream] {
        try JSONDecoder().decode([Failable<PondStream>].self, from: Data(json.utf8)).compactMap(\.value)
    }

    @Test func decodesTheNewFieldsWhenTheDaemonSendsThem() throws {
        let s = try decode("""
        [{"id":"main","main":true,"ducks":["a","b","c"],"phase":"active","finishedCount":2,"openDucks":2,"closedDucks":1,
          "duckList":[{"id":"a","name":"Upma","colourSeed":"u","state":"working","statusLine":"Working","lastActiveAt":5000,"currentSessionId":"s1"},
                      {"id":"b","name":"Kiwi","state":"needs_you","statusLine":null,"lastActiveAt":null,"currentSessionId":null},
                      {"id":"c","name":"Pip","state":"closed","statusLine":"Closed 3d ago"}]}]
        """)[0]
        #expect(s.duckList.map(\.id) == ["a", "b", "c"])
        #expect(s.duckList.map(\.state) == [.working, .needsYou, .closed])
        #expect(s.duckList[0].colourSeed == "u" && s.duckList[1].colourSeed == "b")   // seed falls back to the id
        #expect(s.duckList[0].lastActiveAt == 5000 && s.duckList[0].currentSessionId == "s1" && s.duckList[1].statusLine == nil)
        #expect(s.openDucks == 2 && s.closedDucks == 1)
        #expect(s.phase == .active && s.finishedCount == 2)
    }

    @Test func anOlderDaemonOmittingThemStillDecodesFromTheIds() throws {
        let s = try decode(#"[{"id":"w","ducks":["a","b","a"]}]"#)[0]
        #expect(s.duckList.map(\.id) == ["a", "b"] && s.duckList.allSatisfy { $0.state == .open })
        #expect(s.openDucks == 2 && s.closedDucks == 0 && s.phase == .active && s.finishedCount == 0)
    }

    @Test func countsComeFromTheListSoTheyCanNeverDisagreeWithIt() throws {
        let s = try decode(#"[{"id":"w","openDucks":50,"closedDucks":50,"duckList":[{"id":"a","state":"open"},{"id":"b","state":"closed"}]}]"#)[0]
        #expect(s.openDucks == 1 && s.closedDucks == 1)
    }

    @Test func oddValuesAreToleratedAndOnlyABrokenDuckIsDropped() throws {
        let s = try decode(#"[{"id":"w","phase":"later","finishedCount":-4,"duckList":[{"id":"a","state":"asleep","name":7},{"nope":1},{"id":"b","state":"working"}]}]"#)[0]
        #expect(s.phase == .active && s.finishedCount == 0)
        #expect(s.duckList.map(\.id) == ["a", "b"] && s.duckList[0].state == .open && s.duckList[0].name == "Duck")
    }

}
