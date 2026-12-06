import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct ZoomHeaderPlanTests {
    private func input(
        target: ZoomHeaderPlan.Target = .card, showsCode: Bool = true, streams: [RoomStream] = [], percent: Double? = 40,
        meterOn: Bool = true, squeak: Bool = true, ducksMode: Bool = true, createPR: Bool = true, branch: Bool = true,
        folder: Bool = true, share: Bool = false, openIn: Bool = false, life: Bool = true, open: Bool = true,
        duck: String = "Roti", asker: String = "Sibhi", cardTitle: String = "Fix the footer", chat: String = "Footer chat", steps: Int = 7,
        pond: String = "heresay", status: ZoomHeaderPlan.Status = .working, setup: Bool = false
    ) -> ZoomHeaderPlan.Input {
        .init(
            target: target, duckName: duck, askerName: asker, cardTitle: cardTitle, sessionTitle: chat, stepCount: steps, pondName: pond,
            status: status, showsCode: showsCode, streams: streams, contextPercent: percent, contextMeterOn: meterOn,
            isSqueakChat: squeak, offersSetup: setup, ducksMode: ducksMode, showsCreatePR: createPR, hasBranch: branch, hasFolder: folder,
            canShare: share, offersOpenIn: openIn, hasDuckLife: life, isOpen: open)
    }

    @Test func cardZoomIsTitledByTheTaskWithTheAskerLine() {
        let plan = ZoomHeaderPlan(input(target: .card))
        #expect(plan.title == "Fix the footer")
        #expect(plan.subline == "Sibhi asked Roti \u{00B7} 7 steps \u{00B7} anyone in heresay can steer")
        #expect(plan.showsTimer)
    }

    @Test func bareSessionZoomIsTitledByTheChatAndStillNamesTheDuck() {
        let plan = ZoomHeaderPlan(input(target: .session, steps: 0, status: .idle))
        #expect(plan.title == "Footer chat")
        #expect(plan.subline == "Roti \u{00B7} anyone in heresay can steer")
        #expect(!plan.showsTimer)
    }

    @Test func unknownPartsAreDroppedAndTheDuckStaysNamed() {
        let plan = ZoomHeaderPlan(input(asker: "", steps: 0, pond: ""))
        #expect(plan.subline == "Roti")
        #expect(ZoomHeaderPlan(input(asker: "roti")).subline.hasPrefix("Roti"))  // never "Roti asked Roti"
        #expect(!ZoomHeaderPlan(input(asker: "roti")).subline.contains("asked"))
        #expect(ZoomHeaderPlan(input(steps: 1)).subline.contains("1 step "))
        #expect(ZoomHeaderPlan(input(cardTitle: "", chat: "")).title == "Roti")
    }

    @Test func noPondWordNoBackButtonText() {
        let plan = ZoomHeaderPlan(input(pond: ""))
        #expect(!plan.subline.contains("Pond"))
        #expect(!plan.title.contains("Room"))
    }

    @Test func theGlyphAnimatesOnlyWhileWorking() {
        #expect(ZoomHeaderPlan(input(status: .working)).status.animatesGlyph)
        for s in [ZoomHeaderPlan.Status.idle, .waiting, .asking, .failed, .done] { #expect(!ZoomHeaderPlan(input(status: s)).status.animatesGlyph) }
        #expect(ZoomHeaderPlan(input(status: .working)).status.word == "Working")
        #expect(ZoomHeaderPlan(input(status: .asking)).status.word == "Needs you")
    }

    @Test func theMeterIsInlineOnlyAsAWarningElseALineInTheMenu() {
        let calm = ZoomHeaderPlan(input(percent: 26))
        #expect(!calm.meterInline)
        #expect(calm.menu.first == .context("Context 26% used"))
        let hot = ZoomHeaderPlan(input(percent: 85))
        #expect(hot.meterInline)
        #expect(!hot.menu.contains { if case .context = $0 { true } else { false } })
    }

    @Test func modelAndApprovalsLiveInTheMenuOnlyWhenSetupIsOffered() {
        #expect(!ZoomHeaderPlan(input()).menu.contains(.model))
        let plan = ZoomHeaderPlan(input(setup: true))
        #expect(plan.menu.contains(.model) && plan.menu.contains(.approvals))
    }

    @Test func streamsBecomeMenuRows() {
        let plan = ZoomHeaderPlan(input(streams: [RoomStream(workspaceId: "w1", branch: "feat/a")]))
        #expect(plan.menu.contains(.stream(plan.chips[0])))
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
        // No code chrome and no context: the menu is only the flows below.
        #expect(
            ZoomHeaderPlan(input(showsCode: false, percent: nil, life: false)).menu == [.copyBranch(enabled: true), .revealFolder(enabled: true)])
        let full = ZoomHeaderPlan(input(showsCode: false, percent: nil, share: true, openIn: true)).menu
        #expect(
            full == [
                .copyBranch(enabled: true), .revealFolder(enabled: true), .divider, .shareDuck, .divider, .openIn, .divider, .close,
                .deleteDuck,
            ])
        #expect(ZoomHeaderPlan(input(open: false)).menu.suffix(2) == [.bringBack, .deleteDuck])
        #expect(
            ZoomHeaderPlan(input(showsCode: false, percent: nil, branch: false, folder: false)).menu.prefix(2)
                == [.copyBranch(enabled: false), .revealFolder(enabled: false)])
    }

    @Test func collapseShowsOnlyOverTheRoom() {
        var over = input()
        #expect(ZoomHeaderPlan(over).showsCollapse)
        over.presentation = .fullHeight
        #expect(!ZoomHeaderPlan(over).showsCollapse)
    }

    @Test func openAsTabIsOfferedOnlyWithAnAction() {
        var i = input(showsCode: false, percent: nil)
        #expect(!ZoomHeaderPlan(i).menu.contains(.openAsTab))
        i.offersOpenAsTab = true
        #expect(ZoomHeaderPlan(i).menu.contains(.openAsTab))
    }

    @Test func closeFoldsTheZoomBackThenRestsTheDuck() {
        #expect(ZoomHeaderPlan.closeSteps == [.dismissZoom, .setClosed])
    }
}
