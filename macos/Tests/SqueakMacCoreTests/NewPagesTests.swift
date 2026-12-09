import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct NewPagesTests {

    @Test func noPondSendsThreadsAndStreamsToNewPond() {
        let r = NewPages.resolve(.newThreadShortcut, hasPond: false)
        #expect(r.page == .pond && r.needsPondFirst)
        #expect(NewPages.resolve(.branchPlus(projectId: "p", workspaceId: "w"), hasPond: false).page == .pond)
        #expect(NewPages.resolve(.pondPlus(projectId: "p"), hasPond: false).needsPondFirst)
        #expect(NewPages.resolve(NewPage.thread(projectId: nil, workspaceId: nil), hasPond: false).page == .pond)
        let sidebar = NewPages.resolve(.sidebarCreate, hasPond: false)
        #expect(sidebar.page == .pond && !sidebar.needsPondFirst)
        let ok = NewPages.resolve(.newThreadShortcut, hasPond: true)
        #expect(ok.page == .thread(projectId: nil, workspaceId: nil) && !ok.needsPondFirst)
        #expect(NewPages.makePondFirst == "Make a pond first: ducks live in a pond.")
    }

    @Test func pondFolderNameRules() {
        #expect(PondFolder.sanitized("  Orchard  ") == "Orchard")
        #expect(PondFolder.sanitized("a/b\\c:d") == "a-b-c-d")
        #expect(PondFolder.sanitized("   ") == nil && PondFolder.sanitized("..") == nil)
        #expect(PondFolder.sanitized(String(repeating: "x", count: 60)) != nil)
        #expect(PondFolder.sanitized(String(repeating: "x", count: 61)) == nil)
        #expect(PondFolder.nameProblem("") == nil && PondFolder.nameProblem(String(repeating: "x", count: 61)) != nil)
    }

    @Test func anOlderHostStillTakesTheTypedNameAsABranch() {
        var f = NewBranchForm(defaultBranch: "trunk")
        f.setName("feat/x")
        #expect(f.branchToSend == "feat/x" && f.nameToSend == nil)
    }

    @Test func startNeedsPlaceModelWordsAndNothingStarting() {
        #expect(NewThreadRules.canStart(text: "go", hasPlace: true, hasModel: true, starting: false))
        #expect(!NewThreadRules.canStart(text: "  ", hasPlace: true, hasModel: true, starting: false))
        #expect(!NewThreadRules.canStart(text: "go", hasPlace: false, hasModel: true, starting: false))
        #expect(!NewThreadRules.canStart(text: "go", hasPlace: true, hasModel: false, starting: false))
        #expect(!NewThreadRules.canStart(text: "go", hasPlace: true, hasModel: true, starting: true))
        #expect(!NewThreadRules.canStart(text: "go", hasPlace: true, hasModel: true, starting: false, connected: false))
        #expect(!NewThreadRules.canStart(text: String(repeating: "x", count: NewChatForm.maxLength + 1), hasPlace: true, hasModel: true, starting: false))
    }

}

@Suite struct NewPondShortcutTests {
}

@Suite struct NewThreadTargetTests {
    let global = NewPage.thread(projectId: nil, workspaceId: nil)

    /// Spec 22 / ADR 0003: a plain folder is a Pond like any other. It opens its own New duck page, never a stream rule or
    /// another Pond's page.
    @Test func plainFolderIsNeverRedirected() {
        #expect(NewThreadTarget.resolve(global, projectIds: ["f"]) == .thread(projectId: "f", workspaceId: nil))
        #expect(NewThreadTarget.resolve(.thread(projectId: "f", workspaceId: nil), projectIds: ["f", "g"]) == .thread(projectId: "f", workspaceId: nil))
    }
}
