import Foundation
import Testing
@testable import SqueakMacCore

/// 05.18 characterisation: the rules `ArtifactsModel` followed inline before they moved to Core, pinned as they were.
@Suite struct ArtifactsFeedTests {
    private func row(_ path: String, at: Double = 0) -> ArtifactItem { ArtifactItem(path: path, modifiedAt: Date(timeIntervalSince1970: at)) }

    @Test func followingAnotherPondResetsAndTheSamePondKeeps() {
        #expect(ArtifactsFeed.resetsOnFollow(current: "", new: "a"))
        #expect(ArtifactsFeed.resetsOnFollow(current: "a", new: "b"))
        #expect(!ArtifactsFeed.resetsOnFollow(current: "a", new: "a"))
    }

    @Test func aSlowReadForAPondLeftBehindIsDropped() {
        #expect(ArtifactsFeed.accepts(readFor: "a", current: "a"))
        #expect(!ArtifactsFeed.accepts(readFor: "a", current: "b"))
    }

}
