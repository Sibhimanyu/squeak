import Foundation
import Testing
@testable import SqueakMacCore

/// Slice 22.6 (docs/specs/22-start-a-duck.md): Swift reads what the daemon really sent. Each `Fixtures/ponds/start-list-*.json` is
/// the real `GET /native/ponds` row for one case of `src/native/fixtures/start-answers.json`, written by the daemon test
/// "22.6: the Mac decodes the daemon's real ponds list for every start case" (`src/flotilla/mount.test.ts`), not by hand. They
/// are decoded here through `PondsClient`, and the Mac's front door must open or refuse as that real answer says.
private final class ListReplay: HTTPTransport, @unchecked Sendable {
    let body: String
    init(_ body: String) { self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { HTTPResponse(status: 200, body: Data(body.utf8)) }
}

private func listClient(_ body: String) -> PondsClient {
    PondsClient(host: NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: ListReplay(body), tokenProvider: { "tok" },
                                       lineSource: { _ in AsyncThrowingStream { $0.finish() } }))
}

private struct RealList {
    var name: String
    var json: String
}

private func realLists() throws -> [RealList] {
    let dir = try #require(Bundle.module.url(forResource: "ponds", withExtension: nil))
    let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        .filter { $0.lastPathComponent.hasPrefix("start-list-") }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    return try files.map { url in
        let json = try String(contentsOf: url, encoding: .utf8)
        let root = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        return RealList(name: try #require(root["case"] as? String), json: json)
    }
}

@Suite("Start answers, real daemon lists")
struct StartListFixtureTests {
    @Test func everyCaseOfTheSharedFixtureHasARealList() throws {
        let cases = try StartAnswerTests.load()
        let lists = try realLists()
        #expect(lists.map(\.name) == cases.map(\.name))
    }

    @Test func theRealRowDecodesToTheFixturesAnswerAndTheDoorFollowsIt() async throws {
        let cases = try StartAnswerTests.load()
        for list in try realLists() {
            let c = try #require(cases.first { $0.name == list.name })
            let pond = try #require(try await listClient(list.json).ponds()?.first, Comment(rawValue: c.name))
            let start = try #require(pond.start, Comment(rawValue: c.name))
            #expect(start.may == c.answer.may && start.runsOn == c.answer.runsOn && start.scope == c.answer.scope, Comment(rawValue: c.name))
            #expect(start.refusal == c.answer.refusal, Comment(rawValue: c.name))
            #expect((start.defaults != nil) == c.answer.may, Comment(rawValue: c.name))
            for ducks in [false, true] {
                var subject = StartAnswerTests.subject(c, pond: pond)
                subject.ducksMode = ducks
                let opening = PondStartDoor.open(subject)
                #expect(opening.may == c.answer.may, Comment(rawValue: c.name))
                #expect(opening.refusal == c.answer.refusal?.sentence, Comment(rawValue: c.name))
            }
        }
    }

    /// StuTalk (an empty plain-folder local Pond, Owner), end to end in Core: the daemon's real list row decodes to `may`, and
    /// the front door gives that Pond's New duck page, Pond-wide, with no refusal and no redirect, with the flag on or off.
    @Test func stuTalkRealListThenTheFrontDoorOpensItsOwnNewDuckPageForThatPond() async throws {
        let list = try #require(try realLists().first { $0.name.contains("StuTalk") })
        let pond = try #require(try await listClient(list.json).ponds()?.first)
        #expect(pond.local == true && pond.start?.may == true && pond.start?.runsOn == .here && pond.start?.scope == "pond")
        #expect(pond.canStartHere == true)
        for ducks in [true, false] {
            let subject = PondStartDoor.Subject(pond: pond, projectId: pond.projectId, name: pond.name, isPlainFolder: true, hasMain: false, ducksMode: ducks)
            let opening = PondStartDoor.open(subject)
            #expect(opening.refusal == nil)
            #expect(opening.page == .thread(projectId: pond.projectId, workspaceId: nil))
            #expect(opening.context.pondId == pond.id && opening.context.projectId == pond.projectId)
            #expect(opening.context.choice == .new && !opening.context.showsPicker && !opening.context.runsOnOwner)
            #expect(opening.context.pondWide == ducks)
            #expect(NewThreadTarget.resolve(opening.page, projectIds: [pond.projectId ?? "", "other"]) == opening.page)
        }
    }

    /// Ducks mode: a Pond starts Pond-wide whatever its kind (no Main, no picker), and a Stream only when the caller names one.
    @Test func ducksModeIsPondWideUnlessAStreamIsNamed() throws {
        let pond = PondSummary(id: "p", name: "Site", projectId: "proj", start: PondStartAnswer(may: true, runsOn: .here, scope: "pond"))
        for hasMain in [true, false] {
            let subject = PondStartDoor.Subject(pond: pond, projectId: "proj", name: "Site", isPlainFolder: !hasMain, hasMain: hasMain, ducksMode: true)
            let wide = PondStartDoor.open(subject)
            #expect(wide.page == .thread(projectId: "proj", workspaceId: nil))
            #expect(wide.context.pondWide && wide.context.choice == .new && !wide.context.showsPicker)
            let named = PondStartDoor.open(subject, stream: "w1")
            #expect(named.page == .thread(projectId: "proj", workspaceId: "w1"))
            #expect(!named.context.pondWide && named.context.choice == .existing("w1") && !named.context.showsPicker)
        }
    }
}
