import Foundation
import Testing
@testable import SqueakMacCore

/// Ponds start folded and a double-click toggles; a Stream lists its Ducks from the daemon's `duckList` (one row per Duck, not
/// per chat), in the daemon's order, open ones then closed; a click routes to the Duck's current chat.
@Suite struct StreamChatsTests {
    private func chat(_ id: String, duck: String?, at: TimeInterval) -> HostSession {
        var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + id), title: "T-" + id, repoName: "p", cwd: "/p", state: .idle,
                            lastActivityAt: Date(timeIntervalSince1970: at))
        s.duckId = duck
        return s
    }
    private func stream(_ ducks: [StreamDuckWire]) -> PondStream { PondStream(id: "w", ducks: ducks.map(\.id), duckList: ducks) }
    private let a = StreamDuckWire(id: "a", name: "Upma", state: .open)
    private let b = StreamDuckWire(id: "b", name: "Kiwi", state: .working)
    private let c = StreamDuckWire(id: "c", name: "Pip", state: .needsYou)

    @Test func oneRowPerDuckNotPerChatAndTheNewestChatIsTheCurrentOne() {
        let out = StreamDucks.sections(stream: stream([b, a]), sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "b", at: 30), chat("3", duck: "a", at: 20), chat("4", duck: "z", at: 99)])
        #expect(out.open.map(\.name) == ["Kiwi", "Upma"])
        #expect(out.open.map(\.chatTitle) == ["T-2", "T-3"])
        #expect(out.open.map(\.key?.hostSessionId) == [NativeAdapter.keyPrefix + "2", NativeAdapter.keyPrefix + "3"])
    }

    @Test func theDaemonsCurrentSessionWinsOverANewerChat() {
        var duck = a; duck.currentSessionId = "1"
        let out = StreamDucks.sections(stream: stream([duck]), sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "a", at: 50)])
        #expect(out.open.map(\.chatTitle) == ["T-1"])
    }

    @Test func theDaemonsOrderAndStatesAreDrawnAsSentNothingIsReordered() {
        let out = StreamDucks.sections(stream: stream([a, c, b]), sessions: [])
        #expect(out.open.map(\.name) == ["Upma", "Pip", "Kiwi"])
        #expect(out.open.map(\.status) == [.idle, .needsYou, .working])
        #expect(out.open.map(\.mark) == [.idle, .waiting, .working])
    }

    @Test func statusTextIsTheHostsLineElseTheStepNeedsYouOrIdleAge() {
        let now = Date(timeIntervalSince1970: 1000)
        var idle = a; idle.lastActiveAt = (1000 - 240) * 1000
        var hostSaid = b; hostSaid.statusLine = "Working on tests"
        let out = StreamDucks.sections(stream: stream([idle, b, c]), sessions: [], steps: ["b": "Editing PresenceDot.swift", "a": "ignored while idle"])
        #expect(out.open.map { $0.statusText(now: now) } == ["Idle \u{00B7} 4m", "Editing PresenceDot.swift", "Needs you"])
        #expect(StreamDucks.sections(stream: stream([hostSaid]), sessions: []).open[0].statusText() == "Working on tests")
        var closed = a; closed.state = .closed; closed.statusLine = "Closed 3d ago"
        #expect(StreamDucks.sections(stream: stream([closed]), sessions: []).closed[0].statusText() == "Closed 3d ago")
    }

    @Test func closedDucksAreListedNotLeftOutAndAnArchivedChatLeavesNoKey() {
        var closed = a; closed.state = .closed
        let out = StreamDucks.sections(stream: stream([b, closed]), sessions: [chat("1", duck: "a", at: 1)])
        #expect(out.open.map(\.id) == ["b"] && out.closed.map(\.id) == ["a"] && out.closed[0].isClosed)
        #expect(out.closed[0].key?.hostSessionId == NativeAdapter.keyPrefix + "1")
        var gone = chat("3", duck: "a", at: 5); gone.archivedAt = Date()
        #expect(StreamDucks.sections(stream: stream([a]), sessions: [gone]).open.first?.key == nil)
        #expect(StreamDucks.sections(stream: PondStream(id: "e"), sessions: [chat("1", duck: "a", at: 1)]) == StreamDuckSections())
    }

    @Test func aDuckOnAnotherMacIsListedButHasNoChatToOpen() {
        let out = StreamDucks.sections(stream: stream([a]), sessions: [])
        #expect(out.open.map(\.name) == ["Upma"] && out.open[0].key == nil && out.open[0].chatTitle == nil)
    }

    @Test func aDuckInTwoStreamsIsListedUnderBothAndOnlyOnceEach() {
        let sessions = [chat("1", duck: "a", at: 1)]
        #expect(StreamDucks.sections(stream: PondStream(id: "x", duckList: [a]), sessions: sessions).open.count == 1)
        #expect(StreamDucks.sections(stream: PondStream(id: "y", duckList: [a, b, a]), sessions: sessions).open.count == 2)
        #expect(StreamDucks.newDuckTitle == "New Duck in this Stream")
    }

    @Test func pondsStartFoldedAndToggleOpen() {
        #expect(!SidebarOpenSet.isOpen("p", in: ""))
        let opened = SidebarOpenSet.toggled("p", in: "")
        #expect(SidebarOpenSet.isOpen("p", in: opened))
        #expect(!SidebarOpenSet.isOpen("p", in: SidebarOpenSet.toggled("p", in: opened)))
        #expect(SidebarOpenSet.streamKey(project: "p", stream: "main") != SidebarOpenSet.streamKey(project: "q", stream: "main"))
    }

    @Test func aDoubleClickIsTheSameRowTwiceWithinTheIntervalOnly() {
        let d = DoubleClickDetector()
        #expect(!d.register("a", at: 100, interval: 0.5))
        #expect(d.register("a", at: 100.3, interval: 0.5))
        #expect(!d.register("a", at: 100.4, interval: 0.5))   // the pair was consumed
        #expect(!d.register("b", at: 100.5, interval: 0.5))
        #expect(!d.register("a", at: 102, interval: 0.5))
    }

    @Test func aPlainFolderStillOpensItsRoom() {
        #expect(StreamDuckChoice.decide(StreamDuckSections(), isPlainFolder: true) == .room)
    }
}

@Suite("Sidebar fold plan")
struct SidebarFoldPlanTests {
    // Regression: a plain-folder Pond (StuTalk) drew its Main row but its chevron only opened home and its fold state read the
    // legacy set, so it stayed unfolded and could not be collapsed.
    @Test func everyPondFoldsThroughTheOpenSetInTheStreamsLayout() {
        #expect(SidebarFoldPlan.usesOpenSet(streamsLayout: true, demo: false))
        #expect(!SidebarFoldPlan.usesOpenSet(streamsLayout: false, demo: false))
        #expect(!SidebarFoldPlan.usesOpenSet(streamsLayout: true, demo: true))
    }

    @Test func openedPondFoldsAgainOnSecondToggle() {
        let opened = SidebarOpenSet.toggled("stutalk", in: "")
        #expect(SidebarOpenSet.isOpen("stutalk", in: opened))
        #expect(!SidebarOpenSet.isOpen("stutalk", in: SidebarOpenSet.toggled("stutalk", in: opened)))
    }
}
