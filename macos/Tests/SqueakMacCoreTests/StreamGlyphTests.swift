import Foundation
import SqueakIcons
import Testing

@testable import SqueakMacCore

@Suite struct StreamGlyphTests {
    @Test func aRollupCountsTheRowsAndTheDaemonsWordsWin() throws {
        func rollup(_ names: [String]) throws -> StatusRollup { StatusRollup.counting(try names.map { try StatusFixture.session($0).chatStatus }) }
        #expect(try rollup([]).state == .idle)
        #expect(try rollup(["idle-old", "idle-old"]).state == .idle)
        #expect(try rollup(["working", "awaiting-plan"]).state == .waiting)
        let mixed = try rollup(["failed-unseen", "working"])
        #expect(mixed.state == .working && mixed.working == 1 && mixed.needsYou == 1)
        #expect(try rollup(["failed-unseen"]).state == .failed)
        #expect(try rollup(["idle-old", "working"]).state == .working)
        // A row the host has not ruled on is counted as nothing.
        #expect(StatusRollup.counting([.unruled, .unruled]).state == .idle)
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
