import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct ActivationRulesTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func anOpenWindowIsAlwaysRegular() {
        #expect(ActivationRules.wantsRegular(hasWindow: true, showRequestedAt: nil, lastCloseAt: now, now: now))
    }

    @Test func aWindowQueuedBehindThePostUpdateDockDelayOutlivesTheVisibilityGrace() {
        let asked = now.addingTimeInterval(-ActivationRules.windowGrace - 0.1)
        #expect(ActivationRules.wantsRegular(hasWindow: false, showRequestedAt: asked, lastCloseAt: nil,
            now: now, pendingWindow: true))
        #expect(!ActivationRules.wantsRegular(hasWindow: false, showRequestedAt: asked, lastCloseAt: nil,
            now: now, pendingWindow: false))
    }

    /// The bug: opened from the popover and closed within three seconds, a late check still saw the request,
    /// turned regular again, opened Squeak through Launch Services, and that reopen brought the window back.
    @Test func aCloseAfterTheRequestEndsTheWait() {
        let asked = now.addingTimeInterval(-1.5)
        let closed = now.addingTimeInterval(-0.5)
        #expect(!ActivationRules.wantsRegular(hasWindow: false, showRequestedAt: asked, lastCloseAt: closed, now: now))
    }

    @Test func noSelfOpenWithoutAWindow() {
        #expect(ActivationRules.shouldReopenSelf(menuBarIsOurs: false, windowShownOrPending: true))
        #expect(!ActivationRules.shouldReopenSelf(menuBarIsOurs: false, windowShownOrPending: false))
        #expect(!ActivationRules.shouldReopenSelf(menuBarIsOurs: true, windowShownOrPending: true))
    }

}
