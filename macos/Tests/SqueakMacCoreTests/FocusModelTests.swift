import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct FocusModelTests {
    @Test func cmdTIsAlwaysAChatTabAndTerminalTabsHaveTheirOwnChord() {
        for r in [FocusRegion.composer, .transcript, .terminal, .fileViewer, .review, .sidebar] {
            #expect(ShortcutFocus.action(.newTab, in: r) == .newThread)
            #expect(ShortcutFocus.action(.newTerminalTab, in: r) == .newTerminal)
        }
        #expect(ShortcutFocus.action(.newTab, in: .quickComposer) == .passThrough)
        #expect(ShortcutFocus.action(.newTerminalTab, in: .quickComposer) == .passThrough)
        #expect(ShortcutFocus.newTerminalChord == "⌃⇧`")
    }

    @Test func collapsingTheTerminalMovesKeysToTheComposer() {
        #expect(ShortcutFocus.focusAfterCollapse(from: .terminal) == .composer)
        for r in [FocusRegion.composer, .transcript, .fileViewer, .review, .sidebar] {
            #expect(ShortcutFocus.focusAfterCollapse(from: r) == .keep)
        }
    }

    @Test func collapsedTerminalNeverHoldsFocus() {
        #expect(FocusRegion.terminal.effective(terminalOpen: false) == .composer)
        #expect(ShortcutFocus.action(.newTab, in: .terminal, terminalOpen: false) == .newThread)
        #expect(ShortcutFocus.action(.close, in: .terminal, terminalOpen: false) == .closeChatTab)
        #expect(ShortcutFocus.terminalTitleHint(in: .terminal, terminalOpen: false) == nil)
    }

    @Test func registryStaysSound() { #expect(ShortcutRegistry.duplicates().isEmpty) }
}
