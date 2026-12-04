import XCTest
@testable import SqueakMacCore

final class PondChromeTests: XCTestCase {
    func testMembershipDefaultsFromJoined() {
        XCTAssertEqual(PondMembership.resolve(nil, isJoined: false), .owner)
        XCTAssertEqual(PondMembership.resolve(nil, isJoined: true), .remote)
        XCTAssertEqual(PondMembership.resolve("git", isJoined: true), .git)
        XCTAssertEqual(PondMembership.resolve("nonsense", isJoined: true), .remote)
    }

    func testDirectoryDecodesAccess() throws {
        let json = #"{"ponds":[{"id":"a","name":"A","access":"git"},{"id":"b","name":"B","kind":"joined"},{"id":"c","name":"C","kind":"joined","access":"remote"},{"id":"d","name":"D"}]}"#
        let d = try JSONDecoder().decode(PondDirectory.self, from: Data(json.utf8))
        XCTAssertEqual(d.ponds.map(\.membership), [.git, .remote, .remote, .owner])
        XCTAssertNil(d.ponds[1].access)
    }

    func testFocusCarriesAccess() {
        let f = WorkbenchFocus.resolve(.pondHome(pond: "p"), place: { _ in nil }, access: { $0 == "p" ? .remote : .owner })
        XCTAssertEqual(f.access, .remote)
        XCTAssertEqual(WorkbenchFocus.resolve(.home, place: { _ in nil }, access: { _ in .remote }).access, .owner)
    }

    func testRemoteHidesCode() {
        let c = PondChrome(access: .remote, ownerName: "Asha", startAnswer: PondStartAnswer(may: true, runsOn: .owner, scope: "pond"))
        XCTAssertFalse(c.showsCode); XCTAssertFalse(c.showsBranchAndPR); XCTAssertFalse(c.showsAgentModelPickers)
        XCTAssertTrue(c.inspectorPeopleRecentOnly); XCTAssertTrue(c.showsLeave)
        XCTAssertEqual(c.badge, "Remote")
        XCTAssertEqual(c.composer, .runsOnOwner(line: "Runs on Asha\u{2019}s Mac"))
        XCTAssertEqual(c.start, .askOwner(label: "Ask Asha\u{2019}s Mac to start"))
    }

    func testStartIsDrawnFromTheDaemonsAnswerAlone() {
        let owner = PondStartAnswer(may: true, runsOn: .owner, scope: "pond")
        let here = PondStartAnswer(may: true, runsOn: .here, scope: "pond")
        let no = PondStartAnswer(may: false, refusal: .init(reason: "viewer", sentence: "Viewers can\u{2019}t start Ducks."))
        XCTAssertEqual(PondChrome(access: .remote, ownerName: "Asha", startAnswer: owner).start, .askOwner(label: "Ask Asha\u{2019}s Mac to start"))
        XCTAssertEqual(PondChrome(access: .remote, startAnswer: owner).start, .askOwner(label: "Ask the owner\u{2019}s Mac to start"))
        XCTAssertEqual(PondChrome(access: .remote, startAnswer: here).start, .own)
        XCTAssertEqual(PondChrome(access: .owner, startAnswer: no).start, .refused(sentence: "Viewers can\u{2019}t start Ducks."))
        XCTAssertEqual(PondChrome(access: .remote).start, .hidden)
    }

    func testDisabledComposerCarriesReason() {
        let c = PondChrome(access: .remote, canMessage: false, reason: "The owner has turned off messaging for you in this pond.")
        XCTAssertEqual(c.composer, .disabled(reason: "The owner has turned off messaging for you in this pond."))
    }

    func testOwnerAndGitKeepEverythingAndOwnerNeverLeaves() {
        for a in [PondMembership.owner, .git] {
            let c = PondChrome(access: a)
            XCTAssertTrue(c.showsCode && c.showsBranchAndPR && c.showsAgentModelPickers)
            XCTAssertEqual(c.composer, .full); XCTAssertNil(c.badge)
        }
        XCTAssertFalse(PondChrome(access: .owner).showsLeave)
        XCTAssertTrue(PondChrome(access: .git).showsLeave)
    }

    func testPeopleOnlyStripAndPlus() {
        let rec = InspectorTabsRecord(open: [.code, .files], selected: .code)
        let s = InspectorStrip.make(context: .pond, record: rec, terminals: [UUID()], peopleOnly: true)
        XCTAssertEqual(s.tabs, [.pond, .artifacts]); XCTAssertEqual(s.selected, .pond); XCTAssertEqual(s.pinned, .pond)
        XCTAssertEqual(InspectorStrip.make(context: .pond, record: InspectorTabsRecord(open: [], selected: .artifacts), peopleOnly: true).selected, .artifacts)
        XCTAssertTrue(InspectorStrip.plusItems(context: .pond, peopleOnly: true).isEmpty)
        XCTAssertEqual(InspectorStrip.make(context: .pond, record: rec).tabs, [.pond, .artifacts, .code, .files])
        // Beside a chat a remote pond has the pinned Artifacts tab too.
        XCTAssertEqual(InspectorStrip.make(context: .stream(panels: [.code]), peopleOnly: true).tabs, [.panel(.code), .artifacts])
        XCTAssertEqual(InspectorStrip.make(context: .stream(panels: [.code])).tabs, [.panel(.code), .artifacts])
    }

    func testTabCapMemoSurvivesInfiniteWidth() {
        XCTAssertEqual(TabCapMemo.Key(titles: ["a"], width: .infinity).widthBucket, -1)
    }

    /// 02.6b: a chrome built from a Pond page whose role the app does not know draws as a Viewer: no verdicts, no owner controls.
    func testUnknownRoleDrawsAsViewer() throws {
        let json = #"{"pond":{"id":"p","name":"P","role":"emperor","memberCount":1,"threadCount":0,"needsYou":0,"status":"active","statusLine":"x","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}}},"me":{"id":"m","name":"M","role":"emperor","can":{}}}"#
        let detail = try JSONDecoder().decode(PondDetail.self, from: Data(json.utf8))
        let c = PondChrome(access: .remote, ownerName: "Asha", pond: detail.pond, detail: detail)
        XCTAssertEqual(c.role, .viewer)
        for a in PondAction.allCases { XCTAssertFalse(c.can.allows(a)) }
    }

    /// Before the Pond page is read the chrome comes from the summary alone: its fields show, verdicts wait (disabled, not Owner).
    func testChromeFromSummaryAloneHasNoVerdicts() {
        let pond = PondSummary(id: "p", name: "P", role: .owner, canStartHere: true)
        let c = PondChrome(access: .owner, ownerName: nil, pond: pond, detail: nil)
        XCTAssertEqual(c.role, .owner)
        XCTAssertNil(c.startAnswer)
        XCTAssertFalse(c.can.allows(.invite))
        XCTAssertNil(c.reason)
    }
}
