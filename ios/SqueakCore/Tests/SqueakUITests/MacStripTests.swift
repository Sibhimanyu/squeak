import XCTest
import SqueakCore
@testable import SqueakUI

final class MacStripTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let us = Locale(identifier: "en_US")

    private func strip(awake: MacStrip.Awake? = nil, power: PhoneSnapshot.MacPower? = nil,
                       liveness: MacLiveness = .answering, sleepProblem: String? = nil,
                       lastEnd: PhoneSnapshot.AwakeEnd? = nil, offered: Bool = true) -> MacStrip? {
        MacStrip.compose(awake: awake, power: power, liveness: liveness, sleepProblem: sleepProblem,
                         lastEnd: lastEnd, offered: offered, now: now, locale: us)
    }

    private let battery = PhoneSnapshot.MacPower(percent: 64, onBattery: true, watts: 12, lidClosed: false)




    func testSafetySentenceReplacesBattery() throws {
        let s = try XCTUnwrap(strip(awake: .init(until: nil, lid: "on", safety: "Low Power Mode on · Battery at 38%"), power: battery))
        XCTAssertEqual(s.lines[1], "Lid closed OK · Low Power Mode on · Battery at 38%")
    }




    func testNotAnsweringReplacesStaleAwakeAndBattery() throws {
        let s = try XCTUnwrap(strip(awake: .init(until: now.addingTimeInterval(3600), lid: "on"), power: battery,
                                    liveness: .silent(since: now.addingTimeInterval(-37 * 60))))
        XCTAssertEqual(s.tone, .silent)
        XCTAssertEqual(s.lines[0], "Mac offline · last heard 37m ago")
        XCTAssertFalse(s.spoken.contains("battery"))
    }

    func testAnOfflineMacInAnAwakeSessionSaysToOpenPersonalHotspot() throws {
        let silent = MacLiveness.silent(since: now.addingTimeInterval(-3 * 60))
        let awake = MacStrip.Awake(until: now.addingTimeInterval(3600), lid: "on")
        let ready = PhoneSnapshot.Hotspot(configured: true, ssid: "Phone", enabled: true, onHotspot: false)
        let s = try XCTUnwrap(MacStrip.compose(awake: awake, power: battery, liveness: silent, hotspot: ready, now: now))
        XCTAssertEqual(s.tone, .silent)
        XCTAssertEqual(s.lines[0], "Mac offline · last heard 3m ago")
        XCTAssertTrue(s.lines[1].hasPrefix("Open Settings › Personal Hotspot on this iPhone"))
        // Already on the hotspot: the hotspot is what to check.
        let on = PhoneSnapshot.Hotspot(configured: true, ssid: "Phone", enabled: true, onHotspot: true)
        XCTAssertTrue(try XCTUnwrap(MacStrip.compose(awake: awake, power: nil, liveness: silent, hotspot: on, now: now))
            .lines[1].contains("still on"))
        // No hotspot set up: say where to set one up.
        XCTAssertTrue(try XCTUnwrap(MacStrip.compose(awake: awake, power: nil, liveness: silent, hotspot: nil, now: now))
            .lines[1].contains("Squeak's Settings"))
        // No awake session: an asleep Mac is the usual reason, so no advice.
        XCTAssertEqual(try XCTUnwrap(MacStrip.compose(awake: nil, power: nil, liveness: silent, hotspot: ready, now: now)).lines,
                       ["Mac not answering", "Last heard 3m ago"])
    }
}

final class MacControlsFormatTests: XCTestCase {


    func testTheCommandCarriesExactlyOneControl() throws {
        let json = String(decoding: try JSONEncoder().encode(ControlsCommand.Change.fans("60")), as: UTF8.self)
        XCTAssertEqual(json, #"{"fans":"60"}"#)
        XCTAssertEqual(ControlsCommand.Change.volume(140).volume, 100)
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(ControlsCommand.Change.displaySleep), as: UTF8.self), #"{"displaySleep":true}"#)
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(ControlsCommand.Change.open("com.apple.Notes")), as: UTF8.self), #"{"open":"com.apple.Notes"}"#)
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(ControlsCommand.Change.space("left")), as: UTF8.self), #"{"space":"left"}"#)
        let result = try JSONDecoder().decode(CommandResult.self, from: Data(#"{"status":"sent","apps":[{"id":"com.apple.Notes","name":"Notes"}]}"#.utf8))
        XCTAssertEqual(result.apps, [.init(id: "com.apple.Notes", name: "Notes")])
    }
}
