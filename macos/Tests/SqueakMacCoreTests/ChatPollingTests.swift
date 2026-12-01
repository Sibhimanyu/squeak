import Testing
@testable import SqueakMacCore

@Suite("Chat polling")
struct ChatPollingTests {
    @Test func aSqueakChatPollsNoExtras() {
        #expect(!ChatPolling.pollsExtras(isNative: true, hasHostId: false))
        #expect(!ChatPolling.pollsExtras(isNative: true, hasHostId: true))
    }

    @Test func otherChatsKeepThePollOnlyWithAConductorId() {
        #expect(ChatPolling.pollsExtras(isNative: false, hasHostId: true))
        #expect(!ChatPolling.pollsExtras(isNative: false, hasHostId: false))
    }

    @Test func activityPollsOnlyWithoutATimelineWhileAWorkingChatShows() {
        #expect(ChatPolling.pollsActivity(usesTimeline: false, active: true, working: true))
        #expect(!ChatPolling.pollsActivity(usesTimeline: true, active: true, working: true))
        #expect(!ChatPolling.pollsActivity(usesTimeline: false, active: false, working: true))
        #expect(!ChatPolling.pollsActivity(usesTimeline: false, active: true, working: false))
    }
}
