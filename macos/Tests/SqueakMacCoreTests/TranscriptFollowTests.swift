import AppKit
import Testing
@testable import SqueakMacCore

@Suite struct TranscriptFollowTests {
    @Test func opensFollowingAndScrollsToEnd() {
        var f = TranscriptFollow()
        #expect(f.handle(.opened) == .scrollToBottom)
        #expect(f.following)
    }

    @Test func streamingWhileFollowingScrollsEveryChange() {
        var f = TranscriptFollow()
        f.handle(.opened)
        for _ in 0..<50 { #expect(f.handle(.contentChanged) == .scrollToBottom) }
        #expect(f.following)
    }

    @Test func userScrollUpDetaches() {
        var f = TranscriptFollow()
        f.handle(.opened)
        #expect(f.handle(.userScrolled(distanceFromBottom: 300)) == .none)
        #expect(!f.following)
    }

    @Test func smallUserNudgeStaysAttachedAndNeverFightsTheGesture() {
        var f = TranscriptFollow()
        f.handle(.opened)
        #expect(f.handle(.userScrolled(distanceFromBottom: 10)) == .none)
        #expect(f.following)
        // Settles on the end only when the gesture is over.
        #expect(f.handle(.userScrollEnded(distanceFromBottom: 10)) == .scrollToBottom)
    }

    @Test func contentGrowthWhileDetachedDoesNothing() {
        var f = TranscriptFollow()
        f.handle(.opened)
        f.handle(.userScrolled(distanceFromBottom: 500))
        for _ in 0..<50 { #expect(f.handle(.contentChanged) == .none) }
        #expect(!f.following)
    }

    @Test func scrollingBackNearTheEndReattaches() {
        var f = TranscriptFollow()
        f.handle(.opened)
        f.handle(.userScrolled(distanceFromBottom: 400))
        #expect(!f.following)
        f.handle(.userScrolled(distanceFromBottom: 24))
        #expect(f.following)
        #expect(f.handle(.contentChanged) == .scrollToBottom)
        f.handle(.userScrolled(distanceFromBottom: 25))
        #expect(!f.following)
    }

    @Test func jumpReattaches() {
        var f = TranscriptFollow()
        f.handle(.opened)
        f.handle(.userScrolled(distanceFromBottom: 900))
        #expect(f.handle(.jumpTapped) == .scrollToBottom)
        #expect(f.following)
        #expect(f.handle(.contentChanged) == .scrollToBottom)
    }

    @Test func prependKeepsTheReadersRowWhileDetached() {
        var f = TranscriptFollow()
        f.handle(.opened)
        f.handle(.userScrolled(distanceFromBottom: 1200))
        f.handle(.holdPlace(distanceFromBottom: 1200))
        // Older rows land above: hold the distance from the end, so the same row stays where it was.
        #expect(f.handle(.contentChanged) == .restore(distanceFromBottom: 1200))
        // The reader keeps scrolling while the page lays out: their place is the new one.
        f.handle(.userScrolled(distanceFromBottom: 1100))
        #expect(f.handle(.contentChanged) == .restore(distanceFromBottom: 1100))
        f.handle(.releasePlace)
        #expect(f.handle(.contentChanged) == .none)
    }

}

/// The AppKit side on a real (never shown) NSScrollView: a flipped document that grows like SwiftUI's hosting view.
@MainActor
@Suite struct TranscriptScrollFollowerTests {
    private final class Doc: NSView { override var isFlipped: Bool { true } }

    private func rig(content: CGFloat = 1000, viewport: CGFloat = 400) -> (NSScrollView, Doc, TranscriptScrollFollower) {
        let sv = NSScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: viewport))
        let doc = Doc(frame: NSRect(x: 0, y: 0, width: 300, height: content))
        sv.documentView = doc
        let follower = TranscriptScrollFollower(frame: .zero)
        doc.addSubview(follower)
        follower.attach()
        return (sv, doc, follower)
    }

    private var origin: (NSScrollView) -> CGFloat { { $0.contentView.bounds.origin.y } }

}

@Suite struct TranscriptRowCacheTests {
    private func messages(_ n: Int) -> [ChatMessage] {
        (0..<n).map { i in
            ChatMessage(
                id: "m\(i)", role: i % 2 == 0 ? .user : .assistant,
                text: String(repeating: "A long paragraph with `code` and **bold** words. ", count: 60), at: Date(timeIntervalSince1970: Double(i) * 60))
        }
    }

}
