import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Awake wording")
struct AwakeFormatTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func decodesTheRichState() throws {
        let json = #"{"active":[],"keepAwake":true,"awake":{"until":null,"lid":true,"lidStatus":"failed","lidProblem":"x","lowPower":true,"safety":"Battery at 38%"},"awakeLidActions":{"displayOff":true,"mute":false,"lowPower":true,"freezeApps":true},"awakeLastEnd":{"reason":"battery","at":"2026-10-20T04:26:41.785Z"},"awakeSleepProblem":"p","hotspot":{"configured":true,"ssid":"S","enabled":true,"onHotspot":false,"last":{"note":"Joined","ok":true}}}"#
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
        #expect(state.awake?.lidStatus == "failed" && state.awake?.safety == "Battery at 38%" && state.awake?.lowPower == true)
        #expect(state.awakeLidActions == DaemonLidActions(displayOff: true, mute: false, lowPower: true, freezeApps: true))
        #expect(state.awakeLastEnd?.reason == "battery" && state.awakeSleepProblem == "p")
        #expect(state.hotspot?.lastNote == "Joined")
    }

    @Test func decodesTheRules() throws {
        let json = #"{"active":[],"keepAwake":false,"awakeRules":{"lowPowerPercent":35,"endPercent":8,"heat":true}}"#
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
        #expect(state.awakeRules == DaemonAwakeRules(lowPowerPercent: 35, endPercent: 8, heat: true))
        let older = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[]}"#.utf8))
        #expect(older.awakeRules == nil)
    }

    @Test func hotspotInputIsCheckedLikeTheDaemonChecksIt() {
        #expect(AwakeFormat.hotspotProblem(ssid: "Sibhi's iPhone", password: "secret-pass") == nil)
        #expect(AwakeFormat.hotspotProblem(ssid: "  ", password: "secret-pass") != nil)
        #expect(AwakeFormat.hotspotProblem(ssid: String(repeating: "a", count: 33), password: "secret-pass") != nil)
        #expect(AwakeFormat.hotspotProblem(ssid: "bad\nname", password: "secret-pass") != nil)
        #expect(AwakeFormat.hotspotProblem(ssid: "Phone", password: "short") != nil)
        #expect(AwakeFormat.hotspotProblem(ssid: "Phone", password: String(repeating: "a", count: 64)) != nil)
        #expect(AwakeFormat.hotspotProblem(ssid: "Phone", password: "ünicode!!") != nil)
        // No password: only fine when this name is already saved with one.
        #expect(AwakeFormat.hotspotProblem(ssid: "Phone", password: "") == "Enter the hotspot's password.")
        #expect(AwakeFormat.hotspotProblem(ssid: "Phone", password: "", keepsPassword: true) == nil)
    }

    private func decode(_ json: String) throws -> DaemonState {
        try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
    }

    @Test func readsARunningAwakeSessionAndItsEnd() throws {
        let state = try decode(#"{"active":[],"keepAwake":true,"awake":{"startedAt":"2026-10-20T02:26:41.785Z","until":"2026-10-20T04:26:41.785Z","lid":false,"lidStatus":"off"}}"#)
        #expect(state.awakeOffered)
        #expect(state.awake?.until == DaemonDate.parse("2026-10-20T04:26:41.785Z"))
        #expect(state.awake?.lid == false)
    }

    @Test func noSessionAndAnOlderDaemonReadDifferently() throws {
        let off = try decode(#"{"active":[],"keepAwake":false}"#)
        #expect(off.awakeOffered && off.awake == nil)
        let older = try decode(#"{"active":[]}"#)
        #expect(!older.awakeOffered && older.awake == nil)
        let untilEnded = try decode(#"{"active":[],"keepAwake":true,"awake":{"startedAt":"2026-10-20T02:26:41.785Z","lid":false}}"#)
        #expect(untilEnded.awake != nil && untilEnded.awake?.until == nil)
    }

    @Test func readsTheHotspotWithoutAPassword() throws {
        let state = try decode(#"{"active":[],"hotspot":{"configured":true,"ssid":"Phone","enabled":true,"onHotspot":true,"last":null}}"#)
        #expect(state.hotspot == DaemonHotspot(configured: true, ssid: "Phone", enabled: true, onHotspot: true))
    }
}
