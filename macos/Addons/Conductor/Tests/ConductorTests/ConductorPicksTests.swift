import XCTest
@testable import Conductor
@testable import SqueakMacCore

final class ConductorPicksTests: XCTestCase {

    private func state(_ json: String) throws -> DaemonState {
        try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
    }

    func testDaemonListWinsAndIsCached() throws {
        let r = ConductorPicks.resolve(state: try state(#"{"conductorWorkspaces":["a"]}"#), cached: ["z"])
        XCTAssertEqual(r.picked, ["a"])
        XCTAssertEqual(r.toCache, ["a"])
    }


    func testDaemonDownUsesCacheElseNothing() {
        XCTAssertEqual(ConductorPicks.resolve(state: nil, cached: ["z"]).picked, ["z"])
        XCTAssertEqual(ConductorPicks.resolve(state: nil, cached: nil).picked, [])
    }


}
