import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct ZoomHeaderPlanTests {
    private func input(
        target: ZoomHeaderPlan.Target = .card, showsCode: Bool = true, streams: [RoomStream] = [], percent: Double? = 40,
        meterOn: Bool = true, squeak: Bool = true, ducksMode: Bool = true, createPR: Bool = true, branch: Bool = true,
        folder: Bool = true, share: Bool = false, openIn: Bool = false, life: Bool = true, open: Bool = true
    ) -> ZoomHeaderPlan.Input {
        .init(
            target: target, showsCode: showsCode, streams: streams, contextPercent: percent, contextMeterOn: meterOn,
            isSqueakChat: squeak, ducksMode: ducksMode, showsCreatePR: createPR, hasBranch: branch, hasFolder: folder,
            canShare: share, offersOpenIn: openIn, hasDuckLife: life, isOpen: open)
    }

    @Test func cardAndSessionZoomsCarryTheSamePieces() {
        let streams = [RoomStream(workspaceId: "w1", branch: "feat/a")]
        let card = ZoomHeaderPlan(input(target: .card, streams: streams))
        let session = ZoomHeaderPlan(input(target: .session, streams: streams))
        #expect(card == session)
        #expect(card.chips.map(\.label) == ["feat/a"])
    }

    @Test func noStreamShowsThePondChip() {
        let plan = ZoomHeaderPlan(input(streams: []))
        #expect(plan.chips.map(\.label) == [DuckStreams.pondLabel])
        #expect(plan.chips.first?.isPond == true)
    }

    @Test func aRemotePondKeepsNoCodeChrome() {
        let plan = ZoomHeaderPlan(input(showsCode: false, streams: [RoomStream(workspaceId: "w1", branch: "b")]))
        #expect(plan.chips.isEmpty)
        #expect(!plan.showsGit)
    }

    @Test func gitShowsForASqueakChatWithCodeAndAPR() {
        #expect(ZoomHeaderPlan(input()).showsGit)
        #expect(!ZoomHeaderPlan(input(createPR: false)).showsGit)  // main: read-only, no PR
        #expect(ZoomHeaderPlan(input(ducksMode: false, createPR: false)).showsGit)
        #expect(!ZoomHeaderPlan(input(squeak: false)).showsGit)
    }

    @Test func theMeterShowsOnlyWhenContextIsKnownAndOn() {
        #expect(ZoomHeaderPlan(input(percent: 72)).meterText == "context 72%")
        #expect(ZoomHeaderPlan(input(percent: nil)).meterText == nil)
        #expect(ZoomHeaderPlan(input(percent: 72, meterOn: false)).meterText == nil)
        #expect(ZoomHeaderPlan(input(percent: 96)).meterLevel == .danger)
        #expect(ZoomHeaderPlan(input(percent: 85)).meterLevel == .warning)
        #expect(ZoomHeaderPlan(input(percent: 10)).meterLevel == .normal)
    }

    @Test func menuItemsFollowTheFlows() {
        #expect(ZoomHeaderPlan(input(life: false)).menu == [.copyBranch(enabled: true), .revealFolder(enabled: true)])
        let full = ZoomHeaderPlan(input(share: true, openIn: true)).menu
        #expect(
            full == [
                .copyBranch(enabled: true), .revealFolder(enabled: true), .divider, .shareDuck, .divider, .openIn, .divider, .close,
                .deleteDuck,
            ])
        #expect(ZoomHeaderPlan(input(open: false)).menu.suffix(2) == [.bringBack, .deleteDuck])
        #expect(
            ZoomHeaderPlan(input(branch: false, folder: false)).menu.prefix(2) == [.copyBranch(enabled: false), .revealFolder(enabled: false)])
    }

    @Test func closeFoldsTheZoomBackThenRestsTheDuck() {
        #expect(ZoomHeaderPlan.closeSteps == [.dismissZoom, .setClosed])
    }
}
