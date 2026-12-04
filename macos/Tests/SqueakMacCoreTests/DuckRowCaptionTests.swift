import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct DuckRowCaptionTests {
    @Test func blankOrMissingCaptionIsNil() {
        #expect(DuckRowCaption.clean(nil) == nil)
        #expect(DuckRowCaption.clean("  \n ") == nil)
    }

    @Test func captionIsOneTrimmedLine() {
        #expect(DuckRowCaption.clean("  Needs you: approval ") == "Needs you: approval")
        #expect(DuckRowCaption.clean("now: a\n b") == "now: a b")
    }

    @Test func onlyDucksShowCaption() {
        #expect(DuckRowCaption.shown(caption: "Done · PR #214 merged", isDuck: true) == "Done · PR #214 merged")
        #expect(DuckRowCaption.shown(caption: "Done · PR #214 merged", isDuck: false) == nil)
    }

    @Test func rowGrowsOnlyWithCaption() {
        let base = Tokens.Workbench.chatRowHeight
        #expect(DuckRowCaption.rowHeight(caption: nil) == base)
        #expect(DuckRowCaption.rowHeight(caption: "") == base)
        #expect(DuckRowCaption.rowHeight(caption: "Idle · 2d. Mention to wake") == base + DuckRowCaption.lineHeight)
    }

    @Test func roomThreadDecodesCaptionAndToleratesAbsence() throws {
        let with = #"{"sessionId":"s1","title":"T","state":"idle","caption":"Failed: Publishing"}"#
        let without = #"{"sessionId":"s1","title":"T","state":"idle"}"#
        #expect(try JSONDecoder().decode(RoomThread.self, from: Data(with.utf8)).caption == "Failed: Publishing")
        #expect(try JSONDecoder().decode(RoomThread.self, from: Data(without.utf8)).caption == nil)
    }

    @Test func nativeRowDecodesCaption() throws {
        let with = #"{"id":"a","caption":"now: Running swift test…"}"#
        let without = #"{"id":"a"}"#
        #expect(try JSONDecoder().decode(NativeSession.self, from: Data(with.utf8)).caption == "now: Running swift test…")
        #expect(try JSONDecoder().decode(NativeSession.self, from: Data(without.utf8)).caption == nil)
    }
}
