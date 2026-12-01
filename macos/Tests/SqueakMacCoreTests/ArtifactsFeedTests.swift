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

    @Test func ensureFollowingSkipsOnlyTheSamePondAlreadyFollowed() {
        #expect(ArtifactsFeed.skipsFollow(isFollowing: true, current: "a", new: "a"))
        #expect(!ArtifactsFeed.skipsFollow(isFollowing: false, current: "a", new: "a"))
        #expect(!ArtifactsFeed.skipsFollow(isFollowing: true, current: "a", new: "b"))
        // Nothing followed yet: a first ask always follows, even with an empty id.
        #expect(!ArtifactsFeed.skipsFollow(isFollowing: false, current: "", new: ""))
    }

    @Test func aSlowReadForAPondLeftBehindIsDropped() {
        #expect(ArtifactsFeed.accepts(readFor: "a", current: "a"))
        #expect(!ArtifactsFeed.accepts(readFor: "a", current: "b"))
    }

    @Test func anUnchangedReadDoesNotWriteTheList() {
        #expect(!ArtifactsFeed.changes([row("x")], from: [row("x")]))
        #expect(ArtifactsFeed.changes([row("x"), row("y")], from: [row("x")]))
        #expect(ArtifactsFeed.changes([row("x", at: 2)], from: [row("x", at: 1)]))
        #expect(!ArtifactsFeed.changes([], from: []))
    }
}
