import Foundation
import Testing
@testable import SqueakMacCore

struct NewDuckSlashTests {
    @Test func claudeUsesTheHostList() async {
        let out = await NewDuckSlash.list(agent: .claude) { [SlashCommand(name: "plug:grill", detail: "G", plugin: "plug")] }
        #expect(out.map(\.name) == ["plug:grill"])
    }

    @Test func codexNeverAsksTheClaudeHost() async {
        let out = await NewDuckSlash.list(agent: .codex) { Issue.record("asked the host"); return [] }
        #expect(out.isEmpty)
    }

}
