import Foundation
import Testing
@testable import SqueakMacCore

struct NewDuckSlashTests {
    @Test func claudeUsesTheHostList() async {
        let out = await NewDuckSlash.list(agent: .claude) { [SlashCommand(name: "plug:grill", detail: "G", plugin: "plug")] }
        #expect(out.map(\.name) == ["plug:grill"])
    }

    @Test func claudeWithASilentHostGetsNothing() async {
        #expect(await NewDuckSlash.list(agent: .claude) { [] }.isEmpty)
    }

    @Test func codexNeverAsksTheClaudeHost() async {
        let out = await NewDuckSlash.list(agent: .codex) { Issue.record("asked the host"); return [] }
        #expect(out.isEmpty)
    }

    @Test func identityChangesWithAgentAndFolder() {
        #expect(NewDuckSlash.identity(agent: .claude, folder: "/a") != NewDuckSlash.identity(agent: .codex, folder: "/a"))
        #expect(NewDuckSlash.identity(agent: .claude, folder: "/a") != NewDuckSlash.identity(agent: .claude, folder: "/b"))
    }

    @Test func blockSitsAboveTrueCentre() {
        // 800 free of 1000 with a 200 block: 800 * 0.42 above, the rest below.
        #expect(abs(NewDuckLayout.top(viewport: 1000, content: 200) - 336) < 0.0001)
        #expect(NewDuckLayout.top(viewport: 1000, content: 200) < (1000 - 200) / 2)
    }

    @Test func aTallBlockStartsAtTheTopAndScrolls() {
        #expect(NewDuckLayout.top(viewport: 500, content: 500) == 0)
        #expect(NewDuckLayout.top(viewport: 500, content: 900) == 0)
        #expect(NewDuckLayout.height(viewport: 500, content: 900) == 900)
        #expect(NewDuckLayout.height(viewport: 500, content: 200) == 500)
    }
}
