import Foundation
import Testing
@testable import SqueakMacCore

/// The Pond Dashboard's additive Stream fields (`aheadOfBase`, `behindBase`, `dirtyFiles`, `pr`, `landedLeftovers`) and the
/// done post's `streamId`/`branch`/`pr`: all optional on the wire, an older daemon sends none of them.
@Suite struct PondStreamFactsTests {
    private func streams(_ json: String) throws -> [PondStream] {
        try JSONDecoder().decode([PondStream].self, from: Data(json.utf8))
    }

    @Test func aStreamCarriesItsGitFactsAndPullRequest() throws {
        let s = try streams(#"[{"id":"w1","name":"fix","ducks":[],"aheadOfBase":3,"behindBase":1,"dirtyFiles":2,"pr":{"number":42,"state":"open","checks":"running"}}]"#)[0]
        #expect(s.aheadOfBase == 3)
        #expect(s.behindBase == 1)
        #expect(s.dirtyFiles == 2)
        #expect(s.pr == StreamPullRequest(number: 42, state: .open, checks: .running))
        #expect(s.landedLeftovers == 0)
    }

    @Test func mainCarriesTheLandedLeftoversCount() throws {
        let s = try streams(#"[{"id":"main","main":true,"ducks":[],"aheadOfBase":0,"behindBase":4,"dirtyFiles":0,"landedLeftovers":5}]"#)[0]
        #expect(s.isMain)
        #expect(s.landedLeftovers == 5)
        #expect(s.pr == nil)
    }

    @Test func anOlderDaemonSendsNoneOfThemAndNothingBreaks() throws {
        let s = try streams(#"[{"id":"w1","name":"fix","ducks":["d1"],"added":2,"removed":1}]"#)[0]
        #expect(s.aheadOfBase == nil)
        #expect(s.behindBase == nil)
        #expect(s.dirtyFiles == 0)
        #expect(s.pr == nil)
        #expect(s.landedLeftovers == 0)
        #expect(s.added == 2)
    }

    @Test func nullCountsAreUnknownAndNegativesClampToZero() throws {
        let s = try streams(#"[{"id":"w1","aheadOfBase":null,"behindBase":null,"dirtyFiles":-3,"landedLeftovers":-1}]"#)[0]
        #expect(s.aheadOfBase == nil)
        #expect(s.behindBase == nil)
        #expect(s.dirtyFiles == 0)
        #expect(s.landedLeftovers == 0)
    }

    @Test func aPullRequestOfAnUnknownStateIsDroppedWhileAnUnknownChecksWordReadsNone() throws {
        let odd = try streams(#"[{"id":"w1","pr":{"number":7,"state":"draft","checks":"passing"}}]"#)[0]
        #expect(odd.pr == nil)
        let checks = try streams(#"[{"id":"w1","pr":{"number":7,"state":"merged","checks":"flaky"}}]"#)[0]
        #expect(checks.pr == StreamPullRequest(number: 7, state: .merged, checks: .none))
        let noNumber = try streams(#"[{"id":"w1","pr":{"state":"open"}}]"#)[0]
        #expect(noNumber.pr == nil)
    }

    @Test func aPullRequestsURLDecodesLenientlyAndABadOneKeepsThePullRequest() throws {
        let s = try streams(#"[{"id":"w1","pr":{"number":4,"state":"open","checks":"none","url":"https://github.com/o/r/pull/4"}}]"#)[0]
        #expect(s.pr?.url == URL(string: "https://github.com/o/r/pull/4"))
        #expect(try streams(#"[{"id":"w1","pr":{"number":4,"state":"open"}}]"#)[0].pr?.url == nil)
        for bad in [#"4"#, #"null"#, #""javascript:alert(1)""#, #""""#] {
            let pr = try streams(#"[{"id":"w1","pr":{"number":4,"state":"open","url":"# + bad + "}}]")[0].pr
            #expect(pr == StreamPullRequest(number: 4, state: .open), "url \(bad)")
        }
    }

    @Test func aDonePostCarriesItsStreamBranchAndPullRequest() throws {
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":3,"id":"p3","kind":"done","text":"Shipped","streamId":"w1","branch":"sq/fix","pr":42,"at":1}"#.utf8))
        #expect(p.streamId == "w1")
        #expect(p.branch == "sq/fix")
        #expect(p.pr == 42)
    }

    @Test func aPostWithoutThemReadsNilAndABadPullRequestIsNil() throws {
        let plain = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":3,"id":"p3","text":"hi","at":1}"#.utf8))
        #expect(plain.streamId == nil && plain.branch == nil && plain.pr == nil)
        let bad = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":3,"id":"p3","text":"hi","streamId":"","branch":"","pr":0,"at":1}"#.utf8))
        #expect(bad.streamId == nil && bad.branch == nil && bad.pr == nil)
    }
}
