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

}
