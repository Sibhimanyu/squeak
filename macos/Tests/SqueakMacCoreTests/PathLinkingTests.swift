import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Path linking")
struct PathLinkingTests {
    @Test func readsAPathWithAndWithoutALine() {
        #expect(PathLinking.parse("src/a.ts") == PathRef(path: "src/a.ts"))
        #expect(PathLinking.parse("src/a.ts:12") == PathRef(path: "src/a.ts", line: 12))
        #expect(PathLinking.parse("src/a.ts:12:3") == PathRef(path: "src/a.ts", line: 12))
        #expect(PathLinking.parse("~/notes.md") == PathRef(path: "~/notes.md"))
        #expect(PathLinking.parse("/tmp/shot.png") == PathRef(path: "/tmp/shot.png"))
        #expect(PathLinking.parse("README.md") == PathRef(path: "README.md"))
        for no in ["hello", "two words.md", "https://x.dev/a.png", "", "/", "a:b"] { #expect(PathLinking.parse(no) == nil, "\(no)") }
    }

    @Test func resolvesAgainstTheChatFolderAndHome() {
        let cwd = "/Users/me/work/app"
        #expect(PathLinking.resolve(PathRef(path: "src/a.ts"), cwd: cwd).path == "/Users/me/work/app/src/a.ts")
        #expect(PathLinking.resolve(PathRef(path: "../b/c.png"), cwd: cwd).path == "/Users/me/work/b/c.png")
        #expect(PathLinking.resolve(PathRef(path: "~/x.md"), cwd: cwd, home: "/Users/me").path == "/Users/me/x.md")
        #expect(PathLinking.resolve(PathRef(path: "/etc/hosts"), cwd: cwd).path == "/etc/hosts")
        #expect(PathLinking.relative(URL(fileURLWithPath: "/Users/me/work/app/src/a.ts"), to: cwd) == "src/a.ts")
        #expect(PathLinking.relative(URL(fileURLWithPath: "/tmp/x.png"), to: cwd) == nil)
    }

    @Test func aMissingPathStaysPlainAndAnExistingOneLinksOnceChecked() {
        let dir = NSTemporaryDirectory() + "pl-\(UUID().uuidString)"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: dir + "/a.txt", contents: Data("x".utf8))
        let cache = PathExistenceCache()
        let here = URL(fileURLWithPath: dir + "/a.txt"), gone = URL(fileURLWithPath: dir + "/nope.txt")
        #expect(cache.state(for: here) == .unknown)  // never reads the disk on the asking thread
        cache.drain()
        #expect(cache.state(for: here) == .exists(isDirectory: false))
        #expect(cache.state(for: URL(fileURLWithPath: dir)) == .unknown)
        _ = cache.state(for: gone); cache.drain()
        #expect(cache.state(for: gone) == .missing)
    }

    @Test func commandPathsAreTheOnesWithASlash() {
        #expect(PathLinking.paths(inCommand: "cp ./a.png /tmp/b.png && echo \"hi\" > out.txt") == ["./a.png", "/tmp/b.png"])
    }

    @Test func copyingAMessageGivesThePlainPath() {
        // A link is a URL attribute on the same characters: nothing is inserted into the text.
        let raw = "src/a.ts:12"
        #expect(PathLinking.parse(raw)?.path == "src/a.ts")
        #expect(!raw.contains("\u{200B}") && PathLinking.parse("src/\u{200B}a.ts") == nil)
    }
}
