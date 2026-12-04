import Foundation
import Testing
@testable import SqueakMacCore

/// PR D: Ponds start folded and a double-click toggles; an unfolded Stream lists every chat of its Ducks, newest first.
@Suite struct StreamChatsTests {
    private func chat(_ id: String, duck: String?, at: TimeInterval, working: Bool = false) -> HostSession {
        var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + id), title: "T-" + id, repoName: "p", cwd: "/p", state: .idle,
                            lastActivityAt: Date(timeIntervalSince1970: at))
        s.duckId = duck
        if working { s.chatStatus = ChatStatus(working: true, busy: true, needsYou: nil, recent: true) }
        return s
    }
    private let roster = [PondDuck(id: "a", name: "Upma"), PondDuck(id: "b", name: "Kiwi")]

    @Test func severalChatsOnOneStreamListNewestFirst() {
        let s = PondStream(id: "w", ducks: ["a", "b"])
        let rows = StreamChats.rows(of: s, sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "b", at: 30), chat("3", duck: "a", at: 20), chat("4", duck: "z", at: 99)], roster: roster)
        #expect(rows.map(\.title) == ["T-2", "T-3", "T-1"])
        #expect(rows.map(\.duckName) == ["Kiwi", "Upma", "Upma"])
    }

    @Test func mainListsItsOwnDucksChatsAndAnEmptyStreamNone() {
        let main = PondStream(id: "main", isMain: true, ducks: ["a"])
        #expect(StreamChats.rows(of: main, sessions: [chat("1", duck: "a", at: 1), chat("2", duck: "b", at: 2)], roster: roster).map(\.title) == ["T-1"])
        #expect(StreamChats.rows(of: PondStream(id: "e"), sessions: [chat("1", duck: "a", at: 1)], roster: roster).isEmpty)
    }

    @Test func aChatShowsWorkingOnlyWhileItWorksAndArchivedChatsLeave() {
        let s = PondStream(id: "w", ducks: ["a"])
        var gone = chat("3", duck: "a", at: 5); gone.archivedAt = Date()
        let rows = StreamChats.rows(of: s, sessions: [chat("1", duck: "a", at: 10, working: true), chat("2", duck: "a", at: 9), gone], roster: roster)
        #expect(rows.map(\.mark) == [.working, .idle])
    }

    @Test func aDuckInTwoStreamsListsItsChatsUnderBoth() {
        let sessions = [chat("1", duck: "a", at: 1)]
        #expect(StreamChats.rows(of: PondStream(id: "x", ducks: ["a"]), sessions: sessions, roster: roster).count == 1)
        #expect(StreamChats.rows(of: PondStream(id: "y", ducks: ["a", "b"]), sessions: sessions, roster: roster).count == 1)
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
