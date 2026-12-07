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

    @Test func aFinishedPhaseDecodes() throws {
        #expect(try decode(#"[{"id":"w","phase":"finished"}]"#)[0].phase == .finished)
    }

    @Test func finishedStreamsGroupApartAndKeepTheDaemonsOrder() throws {
        let streams = try decode("""
        [{"id":"main","main":true,"phase":"active"},{"id":"f1","phase":"finished"},{"id":"w1","phase":"active"},{"id":"f2","phase":"finished"},{"id":"old"}]
        """)
        let groups = StreamPhases.split(SidebarStreams.rows(streams))
        #expect(groups.active.map(\.id) == ["main", "w1", "old"])
        #expect(groups.finished.map(\.id) == ["f1", "f2"])
        let rail = StreamPhases.split(PondStreamsRail.rows(streams))
        #expect(rail.active.map(\.id) == ["main", "w1", "old"] && rail.finished.map(\.id) == ["f1", "f2"])
    }

    @Test func theFinishedGroupAndItsCleanUpSayWhatTheyDo() {
        #expect(FinishedStreams.title(3) == "Finished \u{00B7} 3")
        #expect(FinishedStreams.button == "Clean up")
        #expect(FinishedStreams.confirmTitle(1) == "Clean up 1 finished Stream?" && FinishedStreams.confirmTitle(4) == "Clean up 4 finished Streams?")
        #expect(FinishedStreams.confirmMessage == "Removes their folders and keeps their branches.")
    }

    @Test func theCleanFinishedRouteIsInTheTableWithItsClientMethod() {
        #expect(NativeRoutes.streamsCleanFinished.method == "POST")
        #expect(NativeRoutes.streamsCleanFinished.pattern == "/native/ponds/{id}/streams/clean-finished")
        #expect(NativeRoutes.streamsCleanFinished.clients == ["cleanFinishedStreams"])
        #expect(NativeRoutes.all.contains { $0.pattern == NativeRoutes.streamsCleanFinished.pattern })
    }
}
