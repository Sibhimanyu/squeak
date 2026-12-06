import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct FigcraftStateTests {
    private func decode(_ json: String) throws -> FigcraftState {
        try JSONDecoder().decode(FigcraftState.self, from: Data(json.utf8))
    }

    private let state = """
    {"installed":true,"enabled":true,"openApp":"Figcraft","renders":[
      {"file":"/p/report-sheet.fig","renderPath":"/s/renders/a.png","renderedAt":"2026-12-06T09:00:00.000Z","sessionId":"s1","projectId":"pr","openPath":"/p/report-sheet.fig"},
      {"file":"/p/other.fig","renderPath":"/s/renders/b.png","renderedAt":"2026-12-06T08:00:00.000Z","sessionId":"s1","projectId":null,"openPath":"/p/other.fig"},
      {"nonsense":true}
    ]}
    """

    @Test func decodesTheAddOnsKeyAndDropsAnUnreadableRender() throws {
        let f = try decode(state)
        #expect(f.installed && f.enabled && f.openApp == "Figcraft")
        #expect(f.renders.map(\.file) == ["/p/report-sheet.fig", "/p/other.fig"])
        #expect(f.renders[0].projectId == "pr" && f.renders[1].projectId == nil)
        #expect(f.renders[0].renderedAt != nil)
    }

    @Test func aMissingOrEmptyKeyReadsAsOffAndNothingMatches() throws {
        let f = try decode("{}")
        #expect(!f.installed && !f.enabled && f.renders.isEmpty)
        #expect(f.render(forArtifact: "/p/report-sheet.fig") == nil)
    }

    @Test func daemonStateCarriesItAsAnOptionalKey() throws {
        let with = try JSONDecoder().decode(DaemonState.self, from: Data(("{\"active\":[],\"figcraft\":" + state + "}").utf8))
        #expect(with.figcraft?.renders.count == 2)
        let without = try JSONDecoder().decode(DaemonState.self, from: Data("{\"active\":[]}".utf8))
        #expect(without.figcraft == nil)
        // A shape this build does not understand never breaks the state.
        let odd = try JSONDecoder().decode(DaemonState.self, from: Data("{\"active\":[],\"figcraft\":[1,2]}".utf8))
        #expect(odd.figcraft == nil)
    }

    @Test func theOpenArtifactMatchesItsRenderByFilePathAfterCleaning() throws {
        let f = try decode(state)
        #expect(f.render(forArtifact: "/p/report-sheet.fig")?.renderPath == "/s/renders/a.png")
        #expect(f.render(forArtifact: "/p//./sub/../report-sheet.fig")?.renderPath == "/s/renders/a.png")
        #expect(f.render(forArtifact: "/p/missing.fig") == nil)
        // A remote Pond's wire id or a relative path is never a local design file.
        #expect(f.render(forArtifact: "report-sheet.fig") == nil)
        #expect(f.render(forArtifact: "remote:abc") == nil)
    }

    @Test func noRenderIsShownWhenTheAddOnIsOffOrNotInstalled() throws {
        var f = try decode(state)
        f.enabled = false
        #expect(f.render(forArtifact: "/p/report-sheet.fig") == nil)
        f.enabled = true; f.installed = false
        #expect(f.render(forArtifact: "/p/report-sheet.fig") == nil)
    }

    @Test func theNewestRenderOfAFileWins() {
        let older = FigcraftState.Render(file: "/p/a.fig", renderPath: "/old.png", renderedAt: Date(timeIntervalSince1970: 100))
        let newer = FigcraftState.Render(file: "/p/a.fig", renderPath: "/new.png", renderedAt: Date(timeIntervalSince1970: 200))
        #expect(FigcraftState(renders: [newer, older]).render(forArtifact: "/p/a.fig")?.renderPath == "/new.png")
        #expect(FigcraftState(renders: [older, newer]).render(forArtifact: "/p/a.fig")?.renderPath == "/new.png")
    }
}
