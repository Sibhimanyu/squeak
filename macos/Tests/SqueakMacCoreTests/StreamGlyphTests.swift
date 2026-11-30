import Foundation
import SqueakIcons
import Testing

@testable import SqueakMacCore

@Suite struct StreamGlyphTests {
    // The glyph state is a 1:1 drawing of the chat's mark, and the mark is read from the daemon's `chatStatus` (the rows below
    // are the ones its own test wrote): nothing here decides what a chat is doing.
    @Test func theGlyphStateDrawsTheDaemonsWord() throws {
        func state(_ fixture: String, unread: Bool = false) throws -> StreamGlyphState {
            StreamGlyphState(mark: ChatMark.of(try StatusFixture.session(fixture), unread: unread))
        }
        #expect(StreamGlyphState(mark: nil) == .idle)
        #expect(try state("idle-old") == .idle)
        #expect(try state("idle-old", unread: true) == .unread)
        #expect(try state("working") == .working)
        #expect(try state("awaiting-approval") == .waiting)
        #expect(try state("stalled") == .waiting)
        #expect(try state("failed-unseen") == .failed)
        #expect(try state("failed-seen") == .idle)
    }

    @Test func aRollupCountsTheRowsAndTheDaemonsWordsWin() throws {
        func rollup(_ names: [String]) throws -> StatusRollup { StatusRollup.counting(try names.map { try StatusFixture.session($0).chatStatus }) }
        #expect(try rollup([]).state == .idle)
        #expect(try rollup(["idle-old", "idle-old"]).state == .idle)
        #expect(try rollup(["working", "awaiting-plan"]).state == .waiting)
        let mixed = try rollup(["failed-unseen", "working"])
        #expect(mixed.state == .working && mixed.working == 1 && mixed.needsYou == 1)
        #expect(try rollup(["failed-unseen"]).state == .failed)
        #expect(try rollup(["idle-old", "working"]).state == .working)
        // A row with no `chatStatus` (an older daemon) is counted as nothing.
        #expect(StatusRollup.counting([nil, nil]).state == .idle)
    }

    @Test func aChatWithOnlyADucklingRunningIsWorkingAndItsMarkIsStill() throws {
        let chat = try StatusFixture.session("duckling-only-working")
        #expect(chat.chatStatus?.working == true && chat.chatStatus?.needsYou == nil)
        #expect(ChatMark.of(chat, unread: false) == ChatMark(.working, quiet: true))
        #expect(StatusRollup.counting([chat.chatStatus]).state == .working)
        #expect(SessionOrdering.isActive(chat))
    }

    // The owner's bug: an idle Duck drew the working glyph. Whether helpers keep a chat working is now the daemon's word
    // (`chatStatus.working`), so a chat it calls idle draws nothing whatever its helpers count says.
    @Test func aShellLeftUpDoesNotKeepAnIdleChatWorking() throws {
        let key = SessionKey(provider: "squeak", hostSessionId: "dev")
        var chat = HostSession(key: key, state: .finished, ducklings: DucklingSet(running: 1)).saying(.quiet)
        chat.helpersWorking = false
        #expect(!chat.helpersKeepWorking)
        #expect(!chat.isActive)
        #expect(ChatMark.of(chat, unread: false) == nil)
        #expect(StreamGlyphState(mark: ChatMark.of(chat, unread: false)) == .idle)
        #expect(StatusRollup.counting([chat.chatStatus]).state == .idle)
        // The daemon says the helpers keep it working: the quiet mark.
        chat.chatStatus = .workingNow
        chat.helpersWorking = true
        #expect(ChatMark.of(chat, unread: false) == ChatMark(.working, quiet: true))
        #expect(chat.isActive)
        // An older host that says nothing keeps the count's meaning.
        chat.helpersWorking = nil
        #expect(chat.helpersKeepWorking)
    }

    @Test func anErroredChatNeverDrawsWorkingBecauseOfHelpers() throws {
        let key = SessionKey(provider: "squeak", hostSessionId: "err")
        for says in [nil, true] as [Bool?] {
            var chat = HostSession(key: key, state: .error, lastActivityAt: Date(), ducklings: DucklingSet(running: 1))
            chat.helpersWorking = says
            #expect(!chat.helpersKeepWorking)
            #expect(!chat.isActive)
        }
        // And the daemon's word for a failure is the failed mark.
        #expect(ChatMark.of(try StatusFixture.session("failed-unseen"), unread: false) == ChatMark(.failed))
    }

    @Test func accessibilityWords() {
        #expect(StreamGlyphState.working.label(for: "Hong Kong") == "Hong Kong, working")
        #expect(StreamGlyphState.idle.label(for: "Hong Kong") == "Hong Kong")
        #expect(StreamGlyphState.waiting.label(for: "A") == "A, waiting on you")
    }

    @Test func onlyTheWorkingLeafMoves() {
        // A rollup over visible chats never animates; the chat itself does.
        #expect(StreamGlyphState.working.asRollup(childrenVisible: true) == .idle)
        #expect(StreamGlyphState.working.asRollup(childrenVisible: false) == .working)
        // Waiting and failed still show on the rollup, as still marks.
        #expect(StreamGlyphState.waiting.asRollup(childrenVisible: true) == .waiting)
        #expect(StreamGlyphState.failed.asRollup(childrenVisible: true) == .failed)
        #expect(ChatMark(.working).asRollup(childrenVisible: true) == nil)
        #expect(ChatMark(.working, quiet: true).asRollup(childrenVisible: true) == nil)
        #expect(ChatMark(.working).asRollup(childrenVisible: false) == ChatMark(.working))
        #expect(ChatMark(.failed).asRollup(childrenVisible: true) == ChatMark(.failed))
    }

    @Test func glyphOnlyWhenWorking() {
        for state in [StreamGlyphState.idle, .unread, .waiting, .failed] {
            #expect(state.glyph(reduceMotion: false) == .none)
            #expect(state.glyph(reduceMotion: true) == .none)
        }
        #expect(StreamGlyphState.working.glyph(reduceMotion: false) == .animatedGlyph)
        #expect(StreamGlyphState.working.glyph(reduceMotion: true) == .reduceMotionIcon)
        // A folded row shows it only when a duck under it works right now; an open one leaves it to the chats.
        #expect(StreamGlyphState(mark: ChatMark(.unread)).glyph(reduceMotion: false) == .none)
        #expect(StreamGlyphState(mark: ChatMark(.working, quiet: true)).asRollup(childrenVisible: false).glyph(reduceMotion: false) == .animatedGlyph)
        #expect(StreamGlyphState.working.asRollup(childrenVisible: true).glyph(reduceMotion: false) == .none)
    }
}
