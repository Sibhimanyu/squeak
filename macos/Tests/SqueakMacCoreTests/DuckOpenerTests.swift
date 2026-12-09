import Foundation
import Testing

@testable import SqueakMacCore

// A Duck opens one way, through `DuckOpener`: a click inside the Room, or Reply, opens a thread; every other click opens the Duck's
// tab. These tests drive its one verb with a fake host that records every effect in order.

private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

@MainActor
private final class FakeDuckOpenHost: DuckOpenHost {
    /// Every effect, in order. Facts (reads) are not recorded.
    var calls: [String] = []
    var notes: [String] = []
    var threads: [RoomThreadTarget] = []
    var facts: [SessionKey: DuckOpenInputs] = [:]

    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs? { facts[key] }
    func showPlainChat(_ key: SessionKey) { calls.append("plainChat:\(key.hostSessionId)") }
    func rememberWorkspace(_ key: SessionKey) { calls.append("remember") }
    func markDuckOpen(_ key: SessionKey) { calls.append("markOpen") }
    func openTab(_ key: SessionKey, pond: String) { calls.append("tab:\(pond):\(key.hostSessionId)") }
    func openThread(_ target: RoomThreadTarget) { calls.append("thread:\(target.pondKey):\(target.sessionId)"); threads.append(target) }
    func note(_ words: String) { calls.append("note"); notes.append(words) }
    func log(_ line: String, error: Bool) {}
}

@MainActor
private struct Rig {
    let host = FakeDuckOpenHost()
    let opener: DuckOpener

    init() { opener = DuckOpener(host: host) }

    /// Pip: a Duck of Pond `b` (Closed or not).
    func pip(pond: String = "b", closed: Bool = false) -> SessionKey {
        let k = key("s-pip")
        host.facts[k] = DuckOpenInputs(sessionId: "s-pip", duckName: "Pip", duckPond: pond, pondIsNative: true, chatOnThisMac: true, isClosed: closed)
        return k
    }
}

@Suite("Open a Duck: the routing decision")
struct DuckOpenTargetTests {
    @Test func theRoomAndReplyOpenAThreadEverywhereElseOpensTheTab() {
        let table: [(DuckOpenOrigin, DuckOpenTarget)] = [
            (.room, .thread(quotePostId: nil)),
            (.reply(quotePostId: "post-1"), .thread(quotePostId: "post-1")),
            (.reply(quotePostId: nil), .thread(quotePostId: nil)),
            (.dashboard, .tab), (.sidebar, .tab), (.search, .tab), (.notification, .tab), (.deepLink, .tab), (.other, .tab),
        ]
        for (origin, target) in table { #expect(DuckOpenTarget.decide(origin: origin) == target, "\(origin)") }
    }

    @Test func everyEntryTheWindowNamesLandsWhereItsSurfaceBelongs() {
        let tabs: [DuckOpenEntry] = [
            "homeCard", "homeContinue", "dashboardStreamDucks", "sidebarRow", "sidebarWorkspace", "streamDucks", "commandPalette",
            "deskNeedsYou", "deskGlance", "needsYouPill", "needsYouNext", "menuBarPopup", "restore", "backForward", "pin", "stage", "unknown",
        ]
        for e in tabs { #expect(DuckOpenTarget.decide(origin: DuckOpenOrigin.of(e)) == .tab, "\(e.word)") }
        let room: [DuckOpenEntry] = ["room", "roomCard", "roomAvatar", "roomMessage"]
        for e in room { #expect(DuckOpenTarget.decide(origin: DuckOpenOrigin.of(e)) == .thread(quotePostId: nil), "\(e.word)") }
        #expect(DuckOpenOrigin.of("roomReply") == .reply(quotePostId: nil))
    }
}

@MainActor
@Suite("Open a Duck: DuckOpener")
struct DuckOpenerTests {
    @Test func dashboardSidebarSearchNotificationsAndDeepLinksOpenTheDucksTab() {
        let entries: [DuckOpenEntry] = ["homeCard", "sidebarRow", "commandPalette", "deskNeedsYou", "restore"]
        for entry in entries {
            let rig = Rig()
            let k = rig.pip()
            #expect(rig.opener.open(k, from: entry) == .openedTab(pond: "b"), "\(entry.word)")
            #expect(rig.host.calls == ["remember", "tab:b:s-pip"], "\(entry.word)")
            #expect(rig.host.threads.isEmpty)
        }
    }

    @Test func aClosedDuckIsBroughtBackBeforeItOpens() {
        let rig = Rig()
        let k = rig.pip(closed: true)
        #expect(rig.opener.open(k, from: "sidebarRow") == .openedTab(pond: "b"))
        #expect(rig.host.calls == ["remember", "markOpen", "tab:b:s-pip"])
    }

    @Test func aDuckThatCannotOpenIsRefusedWithWordsAndNothingMoves() {
        let rig = Rig()
        let k = key("s-pip")
        rig.host.facts[k] = DuckOpenInputs(sessionId: "s-pip", duckName: "Pip", duckPond: "b", pondIsNative: false, chatOnThisMac: true)
        let entries: [DuckOpenEntry] = ["sidebarRow", "roomAvatar"]
        for entry in entries { #expect(rig.opener.open(k, from: entry) == .refused(.ownerMacOnly(name: "Pip"))) }
        #expect(rig.host.calls == ["note", "note"])
        #expect(rig.host.notes.first == DuckOpenRefusal.ownerMacOnly(name: "Pip").words)
    }

    @Test func aMembersSharedDuckIsReadThroughItsTabNotOpenedHere() {
        let rig = Rig()
        let k = key("")
        rig.host.facts[k] = DuckOpenInputs(sessionId: "", duckName: "Pip", duckPond: "b", pondIsNative: false, chatOnThisMac: false, memberDuckId: "duck-1")
        #expect(rig.opener.open(k, from: "sidebarRow") == .memberReadOnly(pond: "b", duckId: "duck-1"))
        #expect(rig.host.calls.isEmpty)
    }

    @Test func aChatThatIsNotADuckOpensItsChatPage() {
        let rig = Rig()
        #expect(rig.opener.open(key("s-other"), from: "x") == .openedAsChatPage)
        #expect(rig.host.calls == ["plainChat:s-other"])
    }
}

@MainActor
@Suite("Open a Duck: MountLatch")
struct MountLatchTests {
}
