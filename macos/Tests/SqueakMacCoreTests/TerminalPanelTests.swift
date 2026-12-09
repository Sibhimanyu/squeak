import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct TerminalPanelTests {
    // MARK: sizing
    // MARK: workspace folder
    @Test func availabilityNeedsAFolderOnDisk() {
        let dirs: Set<String> = ["/work/mallard"]
        let isDir: (String) -> Bool = { dirs.contains($0) }
        #expect(TerminalWorkspace.availability(cwd: "/work/mallard/", isDirectory: isDir) == .available(folder: "/work/mallard"))
        #expect(TerminalWorkspace.availability(cwd: nil, isDirectory: isDir) == .unavailable(reason: TerminalWorkspace.noFolder))
        #expect(TerminalWorkspace.availability(cwd: "  ", isDirectory: isDir) == .unavailable(reason: TerminalWorkspace.noFolder))
        #expect(TerminalWorkspace.availability(cwd: "relative/dir", isDirectory: isDir) == .unavailable(reason: TerminalWorkspace.noFolder))
        #expect(TerminalWorkspace.availability(cwd: "/work/gone", isDirectory: isDir) == .unavailable(reason: TerminalWorkspace.missingFolder))
        #expect(TerminalWorkspace.key("/a/b/../c/") == "/a/c")
    }

    // MARK: registry
    @Test func oneTerminalPerWorkspaceKeptAcrossChats() {
        var r = TerminalRegistry()
        let a = r.ensure("/w/a")
        let again = r.ensure("/w/a")
        #expect(again == a)  // another chat in the same workspace: same shell
        let b = r.ensure("/w/b")
        #expect(b.id != a.id)
        #expect(r.tabs("/w/a") == [a])
        #expect(r.allTabs.count == 2)
    }

    // MARK: shell
    @Test func launchUsesLoginShellWithTermSet() {
        let l = TerminalShell.launch(environment: ["SHELL": "/opt/homebrew/bin/fish", "TERM": "dumb"], loginShell: nil, isExecutable: { $0 == "/opt/homebrew/bin/fish" })
        #expect(l.executable == "/opt/homebrew/bin/fish" && l.args == ["-l"] && l.name == "fish")
        #expect(l.environment.contains("TERM=xterm-256color") && !l.environment.contains("TERM=dumb"))
        #expect(l.environment.contains("LANG=en_US.UTF-8"))
    }

    @Test func theAccountsLoginShellBeatsAStaleShellVariable() {
        // The Dock handed the app SHELL=/bin/bash; the account is zsh: zsh starts, bash never does, no notice either way.
        let l = TerminalShell.launch(environment: ["SHELL": "/bin/bash"], loginShell: "/bin/zsh", isExecutable: { _ in true })
        #expect(l.executable == "/bin/zsh" && l.name == "zsh")
        #expect(l.environment.contains("SHELL=/bin/zsh"))
        #expect(!l.environment.contains { $0.hasPrefix("BASH_SILENCE") })
    }

    @Test func closeAsksOnlyForAForegroundProcessOtherThanTheShell() {
        #expect(TerminalShell.closeDecision(shellPid: 100, foregroundGroup: 100) == .closeNow)
        #expect(TerminalShell.closeDecision(shellPid: 100, foregroundGroup: 250) == .confirm)
        #expect(TerminalShell.closeDecision(shellPid: 100, foregroundGroup: nil) == .closeNow)
        #expect(TerminalShell.closeDecision(shellPid: 100, foregroundGroup: -1) == .closeNow)
        #expect(TerminalShell.closeDecision(shellPid: 0, foregroundGroup: 5) == .closeNow)
    }

    // MARK: palette
    private func luminance(_ hex: UInt32) -> Double {
        func c(_ v: UInt32) -> Double { let x = Double(v) / 255; return x <= 0.03928 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4) }
        return 0.2126 * c((hex >> 16) & 255) + 0.7152 * c((hex >> 8) & 255) + 0.0722 * c(hex & 255)
    }
    private func contrast(_ a: UInt32, _ b: UInt32) -> Double {
        let (x, y) = (luminance(a), luminance(b)); return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

}

@Suite struct TerminalPlanTests {
    @Test func lastTabClosedMakesANewOne() {
        var r = TerminalRegistry()
        let t = r.show("a").tab
        let repl = r.end("a", t.id)
        #expect(repl != nil)
        #expect(repl?.id != t.id)
        #expect(r.tabs("a") == [repl!])
        #expect(r.selected("a") == repl)
    }

    @Test func shellExitRemovesTabAndOnlyReplacesTheLast() {
        var r = TerminalRegistry()
        let one = r.show("a").tab
        let two = r.add("a")
        #expect(r.end("a", two.id) == nil)
        #expect(r.selected("a") == one)
        #expect(r.end("a", one.id) != nil)
        #expect(r.end("a", UUID()) == nil)
    }

}
