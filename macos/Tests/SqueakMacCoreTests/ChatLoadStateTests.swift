import Foundation
import Testing
@testable import SqueakMacCore

@Suite("A chat that is still loading")
struct ChatLoadStateTests {
    @Test func aSlowReadNeverShowsTheEmptyState() {
        // The host's timeline read took 28 s: the whole time the body is a skeleton, never "No messages yet" / "New duck".
        for elapsed in stride(from: 0.0, through: 45, by: 1) {
            let s = ChatLoadState.decide(phase: .loading, elapsed: elapsed, failure: nil)
            #expect(s != .empty && s != .content)
        }
        #expect(ChatLoadState.decide(phase: .loading, elapsed: 0.5, failure: nil) == .skeleton(slow: false))
        #expect(ChatLoadState.decide(phase: .loading, elapsed: 3, failure: nil) == .skeleton(slow: true))
        #expect(ChatLoadState.decide(phase: .loading, elapsed: 28, failure: nil) == .skeleton(slow: true))
    }

    @Test func aFailedOrTimedOutReadSaysSo() {
        #expect(ChatLoadState.decide(phase: .loading, elapsed: 2, failure: "Host unreachable") == .failed("Host unreachable"))
        #expect(ChatLoadState.decide(phase: .loading, elapsed: 61, failure: nil) == .failed(ChatLoadState.timedOutWords))
    }

    @Test func onlyAnAnsweredReadMaySayEmpty() {
        #expect(ChatLoadState.decide(phase: .empty, elapsed: 1, failure: nil) == .empty)
        #expect(ChatLoadState.decide(phase: .content, elapsed: 99, failure: "x") == .content)
    }
}

@Suite("A Duck with no project opens in its folder's Pond")
struct DuckNoProjectRouteTests {
    private func inputs(duckPond: String?, cwdPond: String?, native: Bool = true) -> DuckOpenInputs {
        DuckOpenInputs(sessionId: "s", duckName: "Roti", duckPond: duckPond, pondIsNative: native, chatOnThisMac: true, cwdPond: cwdPond)
    }

    @Test func theFolderPondIsUsedWhenTheDirectoryPlacesNone() {
        #expect(DuckOpenRoute.decide(inputs(duckPond: nil, cwdPond: "pond-a")) == .zoom(pond: "pond-a", target: .session, navigate: true, setsOpen: false))
        #expect(DuckOpenRoute.decide(inputs(duckPond: nil, cwdPond: nil)) == .cannot(.noPond(name: "Roti")))
        // The directory's own placement wins over the folder's.
        #expect(DuckOpenRoute.decide(inputs(duckPond: "pond-b", cwdPond: "pond-a")) == .zoom(pond: "pond-b", target: .session, navigate: true, setsOpen: false))
    }

    @Test func theFolderMatchIsByWholePathPartsAndTheDeepestWins() {
        let roots = [(pond: "a", root: "/work/app"), (pond: "b", root: "/work/app/sub"), (pond: "c", root: "/work/app2")]
        #expect(DuckCwdPond.pond(cwd: "/work/app/src", roots: roots) == "a")
        #expect(DuckCwdPond.pond(cwd: "/work/app/sub/x", roots: roots) == "b")
        #expect(DuckCwdPond.pond(cwd: "/work/app2", roots: roots) == "c")
        #expect(DuckCwdPond.pond(cwd: "/work/application", roots: roots) == nil)
        #expect(DuckCwdPond.pond(cwd: nil, roots: roots) == nil)
    }
}
