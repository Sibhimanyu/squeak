import Foundation
import Testing
@testable import SqueakMacCore

/// Ponds start folded and a double-click toggles; a Stream lists its Ducks (one row per Duck, not per chat): needs you first,
/// then working, then most recent; a click routes to the Duck's current chat.
@Suite struct StreamChatsTests {
    private func chat(_ id: String, duck: String?, at: TimeInterval, working: Bool = false, needs: Bool = false) -> HostSession {
        var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + id), title: "T-" + id, repoName: "p", cwd: "/p", state: .idle,
                            lastActivityAt: Date(timeIntervalSince1970: at))
        s.duckId = duck
        if working { s.chatStatus = ChatStatus(working: true, busy: true, needsYou: nil, recent: true) }
        if needs { s.chatStatus = ChatStatus(working: false, busy: false, needsYou: .init(reason: .question), recent: true) }
        return s
    }
    private let roster = [PondDuck(id: "a", name: "Upma"), PondDuck(id: "b", name: "Kiwi"), PondDuck(id: "c", name: "Pip")]

    @Test func oneRowPerDuckNotPerChatAndTheNewestChatIsTheCurrentOne() {
        let s = PondStream(id: "w", ducks: ["a", "b"])
        let rows = StreamDucks.rows(stream: s, sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "b", at: 30), chat("3", duck: "a", at: 20), chat("4", duck: "z", at: 99)], roster: roster)
        #expect(rows.map(\.name) == ["Kiwi", "Upma"])
        #expect(rows.map(\.chatTitle) == ["T-2", "T-3"])
        #expect(rows.map(\.key?.hostSessionId) == [NativeAdapter.keyPrefix + "2", NativeAdapter.keyPrefix + "3"])
    }

    @Test func theRostersCurrentSessionWinsOverANewerChat() {
        var duck = PondDuck(id: "a", name: "Upma"); duck.currentSessionId = "1"
        let rows = StreamDucks.rows(stream: PondStream(id: "w", ducks: ["a"]), sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "a", at: 50)], roster: [duck])
        #expect(rows.map(\.chatTitle) == ["T-1"])
    }

    @Test func needsYouFirstThenWorkingThenMostRecent() {
        let s = PondStream(id: "w", ducks: ["a", "b", "c"])
        let rows = StreamDucks.rows(stream: s, sessions: [chat("1", duck: "a", at: 90), chat("2", duck: "b", at: 10, working: true), chat("3", duck: "c", at: 5, needs: true)], roster: roster)
        #expect(rows.map(\.name) == ["Pip", "Kiwi", "Upma"])
        #expect(rows.map(\.status) == [.needsYou, .working, .idle])
        #expect(rows.map(\.mark) == [.waiting, .working, .idle])
    }

    @Test func idleDucksOrderByRecencyAndTiesKeepTheDaemonsOrder() {
        let rows = StreamDucks.rows(stream: PondStream(id: "w", ducks: ["b", "a", "c"]), sessions: [chat("1", duck: "a", at: 7), chat("2", duck: "b", at: 7), chat("3", duck: "c", at: 9)], roster: roster)
        #expect(rows.map(\.name) == ["Pip", "Kiwi", "Upma"])
    }

    @Test func statusTextSaysTheStepNeedsYouOrIdleAge() {
        let now = Date(timeIntervalSince1970: 1000)
        let s = PondStream(id: "w", ducks: ["a", "b", "c"])
        let rows = StreamDucks.rows(stream: s, sessions: [chat("1", duck: "a", at: 1000 - 240), chat("2", duck: "b", at: 1000, working: true), chat("3", duck: "c", at: 1000, needs: true)],
                                    roster: roster, steps: ["b": "Editing PresenceDot.swift", "a": "ignored while idle"])
        let text = Dictionary(uniqueKeysWithValues: rows.map { ($0.name, $0.statusText(now: now)) })
        #expect(text == ["Upma": "Idle \u{00B7} 4m", "Kiwi": "Editing PresenceDot.swift", "Pip": "Needs you"])
        #expect(StreamDucks.rows(stream: PondStream(id: "w", ducks: ["b"]), sessions: [chat("2", duck: "b", at: 1, working: true)], roster: roster)[0].statusText() == "Working")
    }

    @Test func aStreamWithNoDucksAndAnArchivedOrClosedDuckListNothing() {
        #expect(StreamDucks.rows(stream: PondStream(id: "e"), sessions: [chat("1", duck: "a", at: 1)], roster: roster).isEmpty)
        var gone = chat("3", duck: "a", at: 5); gone.archivedAt = Date()
        #expect(StreamDucks.rows(stream: PondStream(id: "w", ducks: ["a"]), sessions: [gone], roster: [PondDuck(id: "a", name: "Upma")]).first?.key == nil)
        let closed = PondDuck(id: "a", name: "Upma", isOpen: false)
        #expect(StreamDucks.rows(stream: PondStream(id: "w", ducks: ["a"]), sessions: [chat("1", duck: "a", at: 1)], roster: [closed]).isEmpty)
    }

    @Test func aDuckOnAnotherMacIsListedButHasNoChatToOpen() {
        let rows = StreamDucks.rows(stream: PondStream(id: "w", ducks: ["a"]), sessions: [], roster: roster)
        #expect(rows.map(\.name) == ["Upma"] && rows[0].key == nil && rows[0].chatTitle == nil)
        #expect(StreamDucks.rows(stream: PondStream(id: "w", ducks: ["nobody"]), sessions: [], roster: roster).isEmpty)
    }

    @Test func aDuckInTwoStreamsIsListedUnderBothAndOnlyOnceEach() {
        let sessions = [chat("1", duck: "a", at: 1)]
        #expect(StreamDucks.rows(stream: PondStream(id: "x", ducks: ["a"]), sessions: sessions, roster: roster).count == 1)
        #expect(StreamDucks.rows(stream: PondStream(id: "y", ducks: ["a", "b", "a"]), sessions: sessions, roster: roster).count == 2)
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
        #expect(StreamDuckChoice.decide([], isPlainFolder: true) == .room)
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
