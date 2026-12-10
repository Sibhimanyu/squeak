import Foundation
import Testing
@testable import SqueakMacCore

/// `Screen.resolve`: one row per place the centre can be, including the 2026-12-03 bugs (the New duck page took its Pond from
/// the chat selected before it) and the `pondWorkspace` gap (no workspace on the New duck page or under an artifact).
@Suite struct ScreenTests {
    private let a = "pond-a"
    private let b = "pond-b"
    private func chatKey(_ id: String) -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + id) }
    private func chat(_ id: String, pond: String?) -> ScreenInputs.Chat {
        ScreenInputs.Chat(key: chatKey(id), pond: pond)
    }
    private func facts(page: PondPage = .dashboard, item: TabItem? = nil, workspace: Bool = true) -> ScreenInputs.PondFacts {
        ScreenInputs.PondFacts(hasWorkspace: workspace, hasDuckRow: workspace, page: page, item: item)
    }

    @Test func dashboardHasNoPondAndNoBar() {
        let s = Screen.resolve(ScreenInputs(base: .home))
        #expect(s.pond == nil && s.workspacePond == nil && s.washPond == nil)
        #expect(s.bar == .none && s.shows == .other && s.switchSelection == nil)
    }

    @Test func aPondsRoomShowsThePageWithTheSwitchOnIt() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a, facts: facts(page: .room)))
        #expect(s.shows == .pondPage(.room) && s.switchSelection == .room)
        #expect(s.bar == .pond && s.workspacePond == a && s.pagePond == a && s.washPond == a)
    }

    /// A Duck's chat is never a page of its own (it zooms in its Pond's Room): a chat page has no Pond bar, no Duck shown by the centre.
    @Test func aChatPageHasNoPondBarAndNoDuck() {
        let s = Screen.resolve(ScreenInputs(base: .chat(chatKey("d1")), focusPond: a, chat: chat("d1", pond: a), facts: facts(page: .room)))
        #expect(s.shows == .chat && s.bar == .none && s.workspacePond == nil && s.pagePond == nil && s.switchSelection == nil)
        #expect(s.centre == nil)
    }

    /// An item shows over the Pond's own page, with the Pond bar (and its strip), whether or not a Duck was the chat selected before.
    @Test func anItemOverThePondPageKeepsThePondBar() {
        let item = TabItem.notebook
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a, chat: chat("d1", pond: a), facts: facts(page: .room, item: item)))
        #expect(s.shows == .item(item) && s.bar == .pond && s.workspacePond == a && s.pagePond == a && s.switchSelection == nil)
        #expect(s.centre?.page == .room && s.centre?.selectedTab == item)
    }

    /// The `pondWorkspace` gap: it was nil on the New duck page, so tab steps, item opens and Esc did nothing there.
    @Test func theNewDuckPageHasAWorkspaceSoItemsAndTabStepsWork() {
        let s = Screen.resolve(ScreenInputs(base: .compose(.newThread, pond: a, workspace: nil), focusPond: a, facts: facts(item: .notebook)))
        #expect(s.workspacePond == a)
        #expect(s.shows == .newDuck, "the New duck page covers a selected item")
    }

    @Test func aPondPageWithoutFactsRestsOnTheDashboard() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a))
        #expect(s.shows == .pondPage(.dashboard) && s.workspacePond == nil && s.bar == .none)
    }

}

@Suite struct ScreenLoadTests {
    @Test func skeletonOnlyUntilTheFirstReadAnswers() {
        #expect(ScreenLoad.phase(hasContent: false, firstReadDone: false) == .loading)
        #expect(ScreenLoad.phase(hasContent: false, firstReadDone: true) == .empty)
    }

}
