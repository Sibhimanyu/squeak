import Foundation
import Observation
import Testing
@testable import SqueakMacCore

/// `ChatFollowers`: one follow per chat however many places show it, and one `ChatView` for what they all read. The places
/// are the workbench under a page, the Room's zoom layer and a docked panel; the host is the scripted fake, the follow the
/// real `ChatLive` + `ChatSync`. Everything is read through the claim and its `ChatView`.
@MainActor @Suite struct ChatFollowersTests {
    typealias Rig = FollowersRig
    final class Flag: @unchecked Sendable { var value = false }

    @Test func threeMountsShareOneFollowAndOneLeavingEndsNothing() async {
        let r = Rig(); r.seed()
        let workbench = r.claim(), zoom = r.claim(), dock = r.claim()
        #expect(r.made == 1 && workbench.fresh && !zoom.fresh && !dock.fresh)
        #expect(workbench.chat === zoom.chat && zoom.chat === dock.chat && r.followers[r.key()] === workbench.chat)
        await r.settled(workbench.chat)
        #expect(r.texts(workbench.chat) == ["hello", "hi there"])

        zoom.release()
        #expect(workbench.chat.live?.isClosed == false)
        zoom.release()  // twice: ignored
        #expect(r.followers.claimCount(for: r.key()) == 2)
        dock.release()
        #expect(workbench.chat.live?.isClosed == false)
        let live = workbench.chat.live
        workbench.release()
        #expect(live?.isClosed == true && r.followers[r.key()] == nil && r.followers.followedCount == 0)
    }

    @Test func aMountThatLeavesDoesNotStopAnotherMountsUpdates() async {
        let r = Rig(); r.seed()
        let a = r.claim(), b = r.claim()
        await r.settled(a.chat)
        b.release()
        #expect(a.chat.live?.isClosed == false)
        // A reader of A's chat is told when the host writes after B has gone.
        let told = Flag()
        withObservationTracking { _ = a.chat.timeline } onChange: { told.value = true }
        await r.exchange("c1", "again", "done")
        #expect(await waitUntil { r.texts(a.chat) == ["hello", "hi there", "again", "done"] })
        #expect(told.value)
        a.release()
    }

    @Test func openingXWhileYIsClaimedKeepsBothCorrectAndIndependent() async {
        let r = Rig(chats: ["y", "x"]); r.seed("y"); r.seed("x")
        let y = r.claim("y")
        await r.settled(y.chat)
        let x = r.claim("x")
        await r.settled(x.chat)
        #expect(x.chat !== y.chat)
        // Each chat hears only its own host; a card on X never shows on Y.
        await r.exchange("y", "why", "because")
        r.host.askQuestion("x", rid: "r1", question: "Which?", options: ["Red", "Blue"])
        await r.deliver("x")
        #expect(await waitUntil { r.texts(y.chat) == ["hello", "hi there", "why", "because"] && x.chat.card != nil })
        #expect(r.texts(x.chat) == ["hello", "hi there"])
        #expect(y.chat.card == nil)
        #expect(x.chat.info?.id != nil && x.chat.info?.id != y.chat.info?.id)
        // X leaving ends X only.
        let xLive = x.chat.live
        x.release()
        #expect(xLive?.isClosed == true && y.chat.live?.isClosed == false && r.followers[r.key("x")] == nil)
        await r.exchange("y", "more", "yes")
        #expect(await waitUntil { r.texts(y.chat).count == 6 })
        y.release()
    }

    @Test func aRestartKeepsTheSameChatViewAndDropsAStaleRunsWrites() async {
        let r = Rig(); r.seed()
        let mount = r.claim()
        let chat = mount.chat
        await r.settled(chat)
        let oldLive = chat.live!, oldRun = chat.run
        #expect(r.texts(chat) == ["hello", "hi there"])
        oldLive.close()  // something ended it: the owner makes another after its pause
        #expect(await waitUntil { r.made == 2 && chat.live !== oldLive && chat.live?.isClosed == false })
        #expect(r.followers[r.key()] === chat && chat.run == oldRun + 1)
        // Nothing went blank while the new run read: the chat held what it had.
        #expect(!chat.timeline.turns.isEmpty)
        await r.settled(chat)
        await r.exchange("c1", "again", "done")
        #expect(await waitUntil { r.texts(chat) == ["hello", "hi there", "again", "done"] })
        // A write from the old run is refused: the chat keeps the newer words.
        #expect(chat.apply(.timeline(.event), of: oldLive, run: oldRun) == false)
        #expect(chat.apply(.card, of: oldLive, run: oldRun) == false)
        #expect(r.texts(chat) == ["hello", "hi there", "again", "done"])
        // A claim made after the restart is handed the same view.
        let late = r.claim()
        #expect(late.chat === chat && !late.fresh && r.made == 2)
        late.release(); mount.release()
        #expect(chat.live?.isClosed == true)
    }

    @Test func aCardAnsweredInOnePlaceLeavesInEveryPlace() async {
        let r = Rig(); r.seed()
        let workbench = r.claim(), zoom = r.claim()
        await r.settled(workbench.chat)
        r.host.askQuestion("c1", rid: "r1", question: "Which?", options: ["Red", "Blue"])
        await r.deliver()
        #expect(await waitUntil { workbench.chat.card != nil })
        #expect(zoom.chat.card?.id == workbench.chat.card?.id && zoom.chat.flow != nil)
        // The zoom answers it: the workbench under it sees the card leave at once.
        zoom.chat.clearCard()
        #expect(workbench.chat.card == nil && zoom.chat.card == nil)
        workbench.release(); zoom.release()
    }

    @Test func aLateClaimSeesWhatTheChatAlreadyHoldsAndTheCacheWhenNobodyDoes() async {
        let r = Rig(); r.seed()
        let first = r.claim()
        await r.settled(first.chat)
        r.host.askQuestion("c1", rid: "r1", question: "Which?", options: ["Red", "Blue"])
        await r.deliver()
        #expect(await waitUntil { first.chat.card != nil })
        // A claim made now has the timeline and the card on its first read: no wait, no copy.
        let late = r.claim()
        #expect(r.texts(late.chat) == ["hello", "hi there"] && late.chat.card != nil && late.chat.info != nil)
        late.release()
        first.release()
        // Nobody holds it: a reader asks the followers and gets what this Mac last held.
        #expect(r.followers[r.key()] == nil)
        #expect(r.followers.timeline(for: r.key()).turns.count == 1)
        // A claim after that paints the cache before anything is read.
        let again = r.claim()
        #expect(again.chat !== first.chat && again.chat.timeline.turns.count == 1)
        again.release()
    }

    @Test func theLastReleaseClosesTheFollow() async {
        let r = Rig(); r.seed()
        let a = r.claim(), b = r.claim()
        await r.settled(a.chat)
        let live = a.chat.live!
        a.release()
        #expect(!live.isClosed)
        b.release()
        #expect(live.isClosed && r.followers.followedCount == 0)
    }

    @Test func aClaimOnAClosedFollowMakesANewOneAtOnceAndKeepsTheView() async {
        let r = Rig(); r.seed()
        let a = r.claim()
        await r.settled(a.chat)
        let old = a.chat.live!
        old.close()
        let b = r.claim()
        #expect(b.fresh && b.chat === a.chat && b.chat.live !== old && b.chat.live?.isClosed == false)
        a.release(); b.release()
        #expect(r.followers.followedCount == 0)
    }

    @Test func followingAnotherChatNeverEndsThisOne() async {
        let r = Rig(chats: ["c1", "c2"]); r.seed("c1"); r.seed("c2")
        // A sidebar Duck click from the Room page while c1 is mounted hidden under it: c2 opens, c1 stays followed.
        let hidden = r.claim("c1")
        await r.settled(hidden.chat)
        let opened = r.claim("c2")
        await r.settled(opened.chat)
        let openedLive = opened.chat.live
        #expect(hidden.chat.live?.isClosed == false)
        #expect(r.texts(hidden.chat).count == 2)
        opened.release()
        #expect(hidden.chat.live?.isClosed == false && openedLive?.isClosed == true)
        // Coming back to c1 shares what is already followed: no new read of the log.
        let reads = r.host.log.filter { $0 == "GET /native/sessions/c1/timeline" }.count
        let back = r.claim("c1")
        #expect(!back.fresh && back.chat === hidden.chat)
        #expect(r.host.log.filter { $0 == "GET /native/sessions/c1/timeline" }.count == reads)
        back.release(); hidden.release()
    }

    @Test func aSidebarClickWhileTheChatIsMountedHiddenKeepsItsFeedLive() async {
        let r = Rig(); r.seed()
        let hidden = r.claim()
        await r.settled(hidden.chat)
        // The click mounts the chat's tab (a second mount) and the hidden one unmounts in the same beat.
        let tab = r.claim()
        hidden.release()
        #expect(tab.chat.live?.isClosed == false && r.made == 1)
        // Something the host writes after that still reaches the chat.
        r.host.user("c1", "next")
        await r.deliver()
        #expect(await waitUntil { tab.chat.timeline.turns.count == 2 })
        tab.release()
    }
}
