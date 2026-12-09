import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct ComposerPickerTests {
    @Test func mentionAtStartAndAfterSpace() {
        #expect(ComposerTrigger.detect(in: "@src/ma", caret: 7) == .mention(query: "src/ma", range: NSRange(location: 0, length: 7)))
        #expect(ComposerTrigger.detect(in: "look at @re", caret: 11) == .mention(query: "re", range: NSRange(location: 8, length: 3)))
        #expect(ComposerTrigger.detect(in: "a\n@x tail", caret: 4) == .mention(query: "x", range: NSRange(location: 2, length: 2)))
    }

    @Test func mentionNeedsABoundaryAndNoSpace() {
        #expect(ComposerTrigger.detect(in: "mail me@x.com", caret: 13) == nil)
        #expect(ComposerTrigger.detect(in: "@a b", caret: 4) == nil)
        #expect(ComposerTrigger.detect(in: "hello", caret: 5) == nil)
        #expect(ComposerTrigger.detect(in: "", caret: 0) == nil)
        #expect(ComposerTrigger.detect(in: "x", caret: 9) == nil)
    }

    @Test func commandOnlyAtTheStart() {
        #expect(ComposerTrigger.detect(in: "/comp", caret: 5) == .command(query: "comp", range: NSRange(location: 0, length: 5)))
        #expect(ComposerTrigger.detect(in: "/", caret: 1) == .command(query: "", range: NSRange(location: 0, length: 1)))
        #expect(ComposerTrigger.detect(in: "/compact now", caret: 12) == nil)
        #expect(ComposerTrigger.detect(in: "run /usr/bin", caret: 12) == nil)
    }

    @Test func fuzzyIsASubsequenceMatch() {
        #expect(FuzzyMatch.score("xyz", in: "src/main.ts") == nil)
        #expect(FuzzyMatch.score("smt", in: "src/main.ts") != nil)
        #expect(FuzzyMatch.score("MAIN", in: "src/main.ts") != nil)
    }

    @Test func fuzzyRanksNamesAndBoundariesFirst() {
        let files = ["docs/readme-notes.md", "src/deep/reader.ts", "README.md", "a/b/c/r_e_a_d.txt"]
        let r = FuzzyMatch.rank("readme", files, limit: 10, key: { $0 })
        #expect(r.first == "README.md")
        #expect(!r.contains("src/deep/reader.ts"))
        #expect(FuzzyMatch.rank("", files, limit: 2, key: { $0 }) == Array(files.prefix(2)))
    }

    @Test func fileListParsesDedupesAndCaps() {
        #expect(WorkspaceFileIndex.parse("a\n\nb\na\n") == ["a", "b"])
        let big = (0..<(WorkspaceFileIndex.cap + 50)).map { "f\($0)" }.joined(separator: "\n")
        #expect(WorkspaceFileIndex.parse(big).count == WorkspaceFileIndex.cap)
    }

    // MARK: Matching plugin skills (`/matt` finds `mattpocock-skills:grilling`)

    private static let plugin: [SlashCommand] = [
        SlashCommand(name: "compact"),
        SlashCommand(name: "mattpocock-skills:grilling", detail: "Grill the user", plugin: "mattpocock-skills"),
        SlashCommand(name: "mattpocock-skills:tdd", detail: "Test first", plugin: "mattpocock-skills"),
        SlashCommand(name: "grill-me"),
        SlashCommand(name: "impeccable:impeccable", plugin: "impeccable"),
        SlashCommand(name: "tdd-lite"),
    ]

    @Test func pluginPrefixMatchesItsSkills() {
        let names = SlashCommands.rank("matt", Self.plugin, limit: 40).map(\.name)
        #expect(names == ["mattpocock-skills:grilling", "mattpocock-skills:tdd"])
        #expect(SlashCommands.rank("MATT", Self.plugin, limit: 40).map(\.name) == names)
    }

    // MARK: The daemon's order is the order (docs/specs/12-slash-list-from-daemon.md)

    private static let served: [SlashCommand] = [
        SlashCommand(name: "compact", detail: "Summarise the chat so far"),
        SlashCommand(name: "audit"),
        SlashCommand(name: "build"),
        SlashCommand(name: "mattpocock-skills:tdd", detail: "Test first", plugin: "mattpocock-skills"),
    ]

    @Test func compactComesFirstEvenThoughOthersSortBeforeIt() {
        #expect(SlashCommands.rank("", Self.served, limit: 40).first?.name == "compact")
        #expect(SlashCommands.rank("", Self.served, limit: 2).map(\.name) == ["compact", "audit"])
    }

}
