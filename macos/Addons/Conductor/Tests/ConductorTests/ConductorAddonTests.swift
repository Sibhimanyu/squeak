import Foundation
import Testing
@testable import Conductor
@testable import SqueakMacCore

@Suite("Conductor add-on")
@MainActor
struct ConductorAddonTests {
    private func client(_ t: FakeTransport) -> DaemonClient {
        DaemonClient(baseURL: URL(string: "http://127.0.0.1:9")!, transport: t, tokenProvider: { "tok" })
    }

    private func addon(_ t: FakeTransport, dbPath: String = "/nonexistent/c.db") -> ConductorAddon {
        ConductorAddon(client: client(t), database: ConductorDatabase(path: dbPath))
    }

    private let workspaces = #"{"linked":true,"workspaces":[{"id":"w1","repo":"squeak","name":"ushuaia","branch":"main","chats":2,"picked":true},{"id":"w2","repo":"squeak","name":"oslo","state":"archived","chats":0,"picked":false}]}"#


    @Test func pageListsWorkspacesGroupedByRepoAndTogglesThroughTheDaemon() async throws {
        let t = FakeTransport()
        await t.json("GET", "/control/conductor/workspaces", workspaces)
        let a = addon(t)
        #expect(a.page?.choices.isEmpty == true && a.page?.headline == nil)  // before the first reading
        await a.refreshPage()
        let page = try #require(a.page)
        #expect(page.choicesTitle == "Workspaces" && page.choices.map(\.id) == ["w1", "w2"])
        #expect(page.choices.allSatisfy { $0.group == "squeak" })
        #expect(page.choices[0].isOn && page.choices[0].subtitle == "main · 2 chats" && !page.choices[1].isOn && page.choices[1].archived)

        await t.json("POST", "/control/conductor/workspaces", workspaces.replacingOccurrences(of: #""id":"w2","repo":"squeak","name":"oslo","state":"archived","chats":0,"picked":false"#, with: #""id":"w2","repo":"squeak","name":"oslo","state":"archived","chats":0,"picked":true"#))
        await page.choices[1].toggle(true)
        #expect(a.page?.choices[1].isOn == true)
        let post = try #require(await t.requests.first { $0.method == "POST" })
        let body = try #require(try JSONSerialization.jsonObject(with: post.body ?? Data()) as? [String: Any])
        #expect(body["id"] as? String == "w2" && body["picked"] as? Bool == true && body.count == 2)
    }

    @Test func aDaemonThatCannotListSaysSoInsteadOfShowingNothing() async {
        let t = FakeTransport()
        await t.json("GET", "/control/conductor/workspaces", status: 404, "{}")
        let a = addon(t)
        await a.refreshPage()
        #expect(a.page?.problem?.contains("needs updating") == true)
    }



    @Test func aDatabaseMeansTheLocalReaderTakesOverConductorChats() throws {
        let f = try ConductorFixture()
        let s = addon(FakeTransport(), dbPath: f.database.path).sources(client: client(FakeTransport()))
        #expect(s.adapters.map(\.id) == ["conductor-local"] && s.takesOver == ["conductor"])
    }
}
