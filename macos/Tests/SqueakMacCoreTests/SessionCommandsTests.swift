import Foundation
import Testing
@testable import SqueakMacCore

// docs/specs/12-slash-list-from-daemon.md: the Mac draws the daemon's `/` list and does no scanning of its own.

private struct CommandsStub: HTTPTransport {
    let body: String
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        request.url.path == "/native/sessions/s1/commands"
            ? HTTPResponse(status: 200, body: Data(body.utf8)) : HTTPResponse(status: 404, body: Data(#"{"error":"nope"}"#.utf8))
    }
}

struct SessionCommandsClientTests {
    @Test func decodesTheSessionListInServedOrder() async throws {
        let json = #"{"commands":[{"name":"compact","detail":"Summarise"},{"name":"audit"},{"name":"p:tdd","detail":"T","plugin":"p"}]}"#
        let c = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: CommandsStub(body: json), tokenProvider: { "tok" })
        let list = try await c.commands(sessionId: "s1")
        #expect(list == [SlashCommand(name: "compact", detail: "Summarise"), SlashCommand(name: "audit"),
                         SlashCommand(name: "p:tdd", detail: "T", plugin: "p")])
        #expect(list[1].detail == "" && list[1].plugin == "")
    }
}

struct NoDiskScanTests {
    @Test func sourcesNeverScanDiskOrParseInit() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var scanned = 0
        for case let url as URL in walker where url.pathExtension == "swift" {
            scanned += 1
            let text = try String(contentsOf: url, encoding: .utf8)
            for banned in ["slash_commands", ".claude/commands", ".claude/skills"] {
                #expect(!text.contains(banned), "\(url.lastPathComponent) mentions \(banned)")
            }
        }
        #expect(scanned > 100, "scanned too few files: wrong root?")
    }
}
