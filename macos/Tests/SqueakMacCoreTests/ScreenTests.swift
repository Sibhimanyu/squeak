import Foundation
import Testing
@testable import SqueakMacCore

/// `Screen.resolve`: one row per place the centre can be, including the 2026-12-03 bugs (the New duck page took its Pond from
/// the chat selected before it) and the `pondWorkspace` gap (no workspace on the New duck page or under an artifact).
@Suite struct ScreenTests {
    private let a = "pond-a"
    private let b = "pond-b"
    private func chatKey(_ id: String) -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + id) }
    private func chat(_ id: String, pond: String?, duck: Bool = true) -> ScreenInputs.Chat {
        ScreenInputs.Chat(key: chatKey(id), duck: id, pond: pond, isDuckView: duck)
    }
    private func facts(page: PondPage = .dashboard, item: TabItem? = nil, workspace: Bool = true) -> ScreenInputs.PondFacts {
        ScreenInputs.PondFacts(hasWorkspace: workspace, hasDuckRow: workspace, page: page, item: item)
    }

    @Test func dashboardHasNoPondAndNoBar() {
        let s = Screen.resolve(ScreenInputs(base: .home))
        #expect(s.pond == nil && s.workspacePond == nil && s.washPond == nil)
        #expect(s.bar == .none && s.shows == .other && s.switchSelection == nil && !s.showsDuckSubheader)
    }

    @Test func aPondsRoomShowsThePageWithTheSwitchOnIt() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a, facts: facts(page: .room)))
        #expect(s.shows == .pondPage(.room) && s.switchSelection == .room)
        #expect(s.bar == .pond && s.workspacePond == a && s.pagePond == a && s.washPond == a && !s.showsDuckSubheader)
    }

    @Test func aDuckShowsItsChatWithTheSubheader() {
        let s = Screen.resolve(ScreenInputs(base: .chat(chatKey("d1")), focusPond: a, chat: chat("d1", pond: a), facts: facts(page: .room)))
        #expect(s.shows == .duck("d1") && s.bar == .duck && s.showsDuckSubheader)
        #expect(s.workspacePond == a && s.pagePond == nil && s.switchSelection == nil && s.shellChat == chatKey("d1"))
    }

    @Test func anItemOverADuckKeepsTheDuckBarAndSubheader() {
        let item = TabItem.notebook
        let s = Screen.resolve(ScreenInputs(base: .chat(chatKey("d1")), focusPond: a, chat: chat("d1", pond: a), facts: facts(item: item)))
        #expect(s.shows == .item(item) && s.bar == .duck && s.showsDuckSubheader && s.switchSelection == nil)
    }

    @Test func aChatThatIsNotADuckHasNoPondBar() {
        let s = Screen.resolve(ScreenInputs(base: .chat(chatKey("c")), focusPond: a, chat: chat("c", pond: a, duck: false), facts: facts(workspace: false)))
        #expect(s.shows == .chat && s.bar == .none && s.workspacePond == nil && s.washPond == a)
    }

    /// Today's bug: a chat in Pond B was selected, then the New duck page opened from Pond A. The bar and the switch are A's.
    @Test func theNewDuckPageFromPondAWhileAChatInPondBWasSelected() {
        let s = Screen.resolve(ScreenInputs(
            base: .compose(.newThread, pond: a, workspace: nil), focusPond: a, chat: chat("in-b", pond: b), facts: facts(page: .room)))
        #expect(s.pond == a && s.workspacePond == a && s.pagePond == a && s.washPond == a)
        #expect(s.bar == .newDuck && s.shows == .newDuck && s.switchSelection == nil && !s.showsDuckSubheader)
        #expect(s.centre?.newDuck == true)
        #expect(s.shellChat == nil, "the chat in Pond B is not Pond A's shell")
    }

    /// The `pondWorkspace` gap: it was nil on the New duck page, so tab steps, item opens and Esc did nothing there.
    @Test func theNewDuckPageHasAWorkspaceSoItemsAndTabStepsWork() {
        let s = Screen.resolve(ScreenInputs(base: .compose(.newThread, pond: a, workspace: nil), focusPond: a, facts: facts(item: .notebook)))
        #expect(s.workspacePond == a)
        #expect(s.shows == .newDuck, "the New duck page covers a selected item")
    }

    @Test func theNewDuckPageOfAnOwnerRunPondHasNoLocalWorkspaceOrBar() {
        let s = Screen.resolve(ScreenInputs(
            base: .compose(.newThread, pond: a, workspace: nil), focusPond: a, chat: chat("in-b", pond: b), facts: facts(workspace: false)))
        #expect(s.pond == a && s.washPond == a && s.shows == .newDuck)
        #expect(s.workspacePond == nil && s.bar == .none)
    }

    @Test func theNewDuckBarNeedsTheNewLayout() {
        let s = Screen.resolve(ScreenInputs(base: .compose(.newThread, pond: a, workspace: nil), focusPond: a, newLayout: false, facts: facts()))
        #expect(s.bar == .none)
    }

    @Test func anOtherCreationPageIsNotTheNewDuckPage() {
        let s = Screen.resolve(ScreenInputs(base: .compose(.newPond, pond: nil, workspace: nil)))
        #expect(s.shows == .other && s.bar == .none && s.workspacePond == nil)
    }

    @Test func anArtifactLayerKeepsThePageUnderIt() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), artifactLayer: true, focusPond: a, facts: facts(page: .room)))
        #expect(s.artifactLayer && s.workspacePond == a && s.bar == .pond && s.shows == .pondPage(.room))
        let over = Screen.resolve(ScreenInputs(base: .chat(chatKey("d1")), artifactLayer: true, focusPond: a, chat: chat("d1", pond: a), facts: facts()))
        #expect(over.workspacePond == a && over.bar == .duck)
    }

    @Test func settingsOverAChatKeepsTheChatsWashButNoBar() {
        let s = Screen.resolve(ScreenInputs(base: .settings(.general), chat: chat("d1", pond: a)))
        #expect(s.washPond == a, "the wash keeps the chat's Pond")
        #expect(s.pond == nil && s.bar == .none && s.workspacePond == nil && s.shows == .other)
    }

    @Test func aPondsSettingsPageIsAPondPageButNotAWorkspace() {
        let s = Screen.resolve(ScreenInputs(base: .pondSettings(pond: a), focusPond: a, facts: facts()))
        #expect(s.pond == a && s.washPond == a && s.workspacePond == nil && s.pagePond == nil && s.bar == .none)
    }

    @Test func aPondPageWithoutFactsRestsOnTheDashboard() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a))
        #expect(s.shows == .pondPage(.dashboard) && s.workspacePond == nil && s.bar == .none)
    }

    @Test func aStaleSelectedDuckIsNotShownUnderAPondPage() {
        let s = Screen.resolve(ScreenInputs(base: .pondHome(pond: a), focusPond: a, chat: chat("d1", pond: a), facts: facts()))
        #expect(s.shows == .pondPage(.dashboard) && !s.showsDuckSubheader)
    }
}
