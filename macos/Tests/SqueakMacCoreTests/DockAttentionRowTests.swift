import Testing
@testable import SqueakMacCore

@Suite struct DockAttentionRowTests {
    @Test func atMostOnePillInEveryState() {
        for live in [false, true] {
            for jump in [false, true] {
                let l = DockAttentionRow.layout(showsLiveRow: live, hasAttentionJump: jump)
                #expect(l.pillCount <= 1)
                #expect(l.showsPill == jump)
                #expect(l.showsLive == live)
                #expect(l.showsRow == (live || jump))
            }
        }
    }

    @Test func workingWithLiveRowAndUpdateElsewhere() {
        let l = DockAttentionRow.layout(showsLiveRow: true, hasAttentionJump: true)
        #expect(l.showsLive && l.pillCount == 1)
    }

    @Test func pillHasOneOwnerAndJumpNeverSharesItsSlot() {
        for live in [false, true] {
            for jump in [false, true] {
                for button in [false, true] {
                    let l = DockAttentionRow.layout(showsLiveRow: live, hasAttentionJump: jump, showsJumpButton: button)
                    #expect(l.pillCount <= 1)
                    #expect(l.pillSlot == .trailing)
                    #expect(l.jumpSlot != l.pillSlot)
                    #expect(l.showsJump == button)
                }
            }
        }
    }
}
