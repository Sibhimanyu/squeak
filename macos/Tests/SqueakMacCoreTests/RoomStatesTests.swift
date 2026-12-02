import Testing
@testable import SqueakMacCore

@Suite struct RoomStatesTests {
    @Test(arguments: [
        (RoomLoad.loading, false, false, false, RoomViewState.loading),
        (.loading, true, true, true, .loading),
        (.failed, false, false, false, .failed),
        (.failed, true, false, false, .failed),
        (.ready, false, false, false, .empty),
        (.ready, false, true, true, .empty),
        (.ready, true, false, false, .content),
        (.ready, true, true, false, .olderLoading),
        (.ready, true, false, true, .olderFailed),
        (.ready, true, true, true, .olderLoading),
    ])
    func table(load: RoomLoad, content: Bool, loading: Bool, failed: Bool, want: RoomViewState) {
        #expect(RoomStates.decide(load: load, hasContent: content, olderLoading: loading, olderFailed: failed) == want)
    }

    @Test func aFailedEarlierPageIsNotRetriedByScrolling() {
        #expect(RoomStates.autoLoadsOlder(hasMoreBefore: true, olderFailed: false))
        #expect(!RoomStates.autoLoadsOlder(hasMoreBefore: true, olderFailed: true))
        #expect(!RoomStates.autoLoadsOlder(hasMoreBefore: false, olderFailed: false))
    }
}

@Suite struct RoomCopyTests {
    @Test func noSentenceUsesTheBannedWords() {
        let banned = ["pond", "host", "Choose who this goes to", "branch", "git"]
        for s in RoomCopy.all() { for w in banned { #expect(!s.localizedCaseInsensitiveContains(w), "\(s) contains \(w)") } }
    }

    @Test func theEmptyRoomIsTheMocksHeadlineAndTwoLines() {
        #expect(RoomCopy.emptyTitle == "This Room is quiet")
        #expect(RoomCopy.emptyTalk == "Talk to everyone here, or @ a Duck to ask it for something.")
        #expect(RoomCopy.emptyShowsUp == "What you say and what Ducks do will show up here.")
    }

    @Test func theOwnerIsNamedWhenKnown() {
        #expect(RoomCopy.ownerMac("Sibhi") == "Sibhi\u{2019}s Mac")
        #expect(RoomCopy.ownerMac(" ") == "The Owner\u{2019}s Mac")
        #expect(RoomCopy.unavailable(member: true, ownerName: "Sibhi").hasPrefix("Sibhi\u{2019}s Mac"))
        #expect(RoomCopy.messagingOff(ownerName: "Sibhi").hasPrefix("Sibhi has"))
    }
}
