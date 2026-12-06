import Testing

@testable import SqueakMacCore

@Suite struct TerminalHeaderPlanTests {
    @Test func theFolderReadsFromHome() {
        #expect(TerminalHeaderPlan.cwdLabel("/Users/a/conductor/squeak", home: "/Users/a") == "~/conductor/squeak")
        #expect(TerminalHeaderPlan.cwdLabel("/Users/a", home: "/Users/a/") == "~")
        #expect(TerminalHeaderPlan.cwdLabel("/Users/ab/x", home: "/Users/a") == "/Users/ab/x")
        #expect(TerminalHeaderPlan.cwdLabel("/tmp/x", home: "/Users/a") == "/tmp/x")
    }

    @Test func chipsAppearOnlyWithASecondShellAndNeverSayTerminal() {
        #expect(TerminalHeaderPlan.chips(shellName: "zsh", count: 1).isEmpty)
        #expect(TerminalHeaderPlan.chips(shellName: "zsh", count: 3) == ["zsh", "zsh 2", "zsh 3"])
    }
}
