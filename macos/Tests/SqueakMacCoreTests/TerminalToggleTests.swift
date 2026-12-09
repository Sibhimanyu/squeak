import Foundation
import Testing
@testable import SqueakMacCore

/// ⌘J, the rail's Terminal icon and the palette's "Toggle terminal" all answer through `TerminalToggle`.
@Suite struct TerminalToggleTests {
    let disk: (String) -> Bool = { ["/p/repo", "/p/repo/duck1"].contains($0) }

    // The Pond's Dashboard and Room (no Duck open): the Pond's own folder.
    @Test func pondPageOpensInThePondFolder() {
        let page = TerminalToggle.Page.pond(paneKey: "pond:a", folder: "/p/repo/")
        #expect(TerminalToggle.decide(page: page, shownFor: nil, isDirectory: disk) == .open(paneKey: "pond:a", folder: "/p/repo"))
    }

    @Test func pondPageClosesWhenItsTerminalIsShowing() {
        let page = TerminalToggle.Page.pond(paneKey: "pond:a", folder: "/p/repo")
        #expect(TerminalToggle.decide(page: page, shownFor: "pond:a", isDirectory: disk) == .close)
    }

    // An open Duck chat: the Duck's folder.
    @Test func duckOpensInItsOwnFolder() {
        let page = TerminalToggle.Page.duck(paneKey: "duck:d", cwd: "/p/repo/duck1", pondFolder: "/p/repo")
        #expect(TerminalToggle.decide(page: page, shownFor: nil, isDirectory: disk) == .open(paneKey: "duck:d", folder: "/p/repo/duck1"))
    }

    // A Pond-wide Duck (no folder of its own), or one whose folder is gone, runs in the Pond's folder.
    @Test func duckWithoutAFolderUsesThePondFolder() {
        let page = TerminalToggle.Page.duck(paneKey: "duck:d", cwd: nil, pondFolder: "/p/repo")
        #expect(TerminalToggle.decide(page: page, shownFor: nil, isDirectory: disk) == .open(paneKey: "duck:d", folder: "/p/repo"))
    }

    @Test func duckWhoseFolderIsGoneUsesThePondFolder() {
        let page = TerminalToggle.Page.duck(paneKey: "duck:d", cwd: "/gone", pondFolder: "/p/repo")
        #expect(TerminalToggle.folder(page: page, isDirectory: disk) == "/p/repo")
    }

}
