import Foundation
import Testing

@testable import SqueakMacCore

// Lane S2 (popout content): the Canvas thumbnail grid's layout, the Files popout's tree search, the Memory list's hover under a
// scrolling list, and the Terminal cursor's look. All pure; the views only draw what these say.

struct CanvasGridTests {
    @Test func canvasPopoutWidthMakesThreeColumns() {
        // The popout is 460pt: 436pt inside the padding, three 138pt tiles with 10pt gaps.
        #expect(CanvasGrid.columns(width: 460) == 3)
        let tile = CanvasGrid.tileWidth(width: 460, columns: 3)
        #expect(abs(tile * 3 + CanvasGrid.gap * 2 + CanvasGrid.sidePadding * 2 - 460) < 0.001)
        #expect(tile >= CanvasGrid.minTile)
    }

    @Test func narrowListsKeepTwoColumnsAndWideOnesStopAtThree() {
        #expect(CanvasGrid.columns(width: 300) == 2)
        #expect(CanvasGrid.columns(width: 0) == 2)
        #expect(CanvasGrid.columns(width: 420) == 3)
        #expect(CanvasGrid.columns(width: 1200) == 3)
        // Just under three tiles' worth drops to two.
        let threeTiles = 3 * CanvasGrid.minTile + 2 * CanvasGrid.gap + 2 * CanvasGrid.sidePadding
        #expect(CanvasGrid.columns(width: threeTiles) == 3)
        #expect(CanvasGrid.columns(width: threeTiles - 1) == 2)
    }

    @Test func rowsChunkTheItemsAndKeepTheOrder() {
        #expect(CanvasGrid.rows([1, 2, 3, 4, 5, 6, 7], columns: 3) == [[1, 2, 3], [4, 5, 6], [7]])
        #expect(CanvasGrid.rows([Int](), columns: 3).isEmpty)
        #expect(CanvasGrid.rows([1, 2], columns: 0).isEmpty)
    }

    @Test func eachKindSaysWhereItsPictureComesFrom() {
        #expect(CanvasGrid.source(for: .image) == .imageFile)
        #expect(CanvasGrid.source(for: .pdf) == .preview)
        #expect(CanvasGrid.source(for: .slides) == .preview)
        #expect(CanvasGrid.source(for: .canvas) == .icon)
        #expect(CanvasGrid.source(for: .audio) == .icon)
        // Every kind answers (a new one cannot be forgotten).
        for kind in ArtifactKind.allCases { _ = CanvasGrid.source(for: kind) }
    }

    @Test func theLineUnderATileIsItsAge() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        #expect(CanvasGrid.ageLine(now.addingTimeInterval(-10), now: now) == "now")
        #expect(CanvasGrid.ageLine(now.addingTimeInterval(-3 * 3600), now: now) == "3h ago")
        #expect(CanvasGrid.ageLine(now.addingTimeInterval(-2 * 86400), now: now) == "2d ago")
    }

    @Test func aChangedFileNeverReusesItsOldPicture() {
        let a = CanvasGrid.cacheKey(path: "/p/a.png", modifiedAt: Date(timeIntervalSince1970: 100), pixels: 280)
        let b = CanvasGrid.cacheKey(path: "/p/a.png", modifiedAt: Date(timeIntervalSince1970: 101), pixels: 280)
        #expect(a != b)
        #expect(a == CanvasGrid.cacheKey(path: "/p/a.png", modifiedAt: Date(timeIntervalSince1970: 100), pixels: 280))
    }
}

struct FileTreeFilterTests {
    private static let files = [
        "src/App.swift", "src/Views/Footer.swift", "src/Views/Header.swift", "Tests/FooterTests.swift", "README.md",
    ]

    @Test func matchesStayInTheirFoldersAndEveryFolderIsOpen() {
        let matches = FileFilter.match("footer", in: Self.files)
        let r = FileTreeFilter.result(matches: matches)
        // src, src/Views, Footer.swift; Tests, FooterTests.swift: folders first, names in order.
        #expect(r.rows.map(\.entry.path) == ["src", "src/Views", "src/Views/Footer.swift", "Tests", "Tests/FooterTests.swift"])
        #expect(r.rows.map(\.depth) == [0, 1, 2, 0, 1])
        #expect(r.rows.filter { $0.entry.isDirectory }.allSatisfy { $0.expanded })
        #expect(r.total == 2)
    }

    @Test func returnOpensTheBestMatchNotTheFirstRow() {
        let matches = FileFilter.match("footer", in: Self.files)
        let r = FileTreeFilter.result(matches: matches)
        #expect(r.best == matches.first)
        #expect(r.best == "src/Views/Footer.swift")
    }

    @Test func nothingMatchedMeansNoRowsAndNoCountLine() {
        let r = FileTreeFilter.result(matches: [])
        #expect(r.rows.isEmpty && r.best == nil && r.total == 0)
        #expect(FileTreeFilter.countLine(r) == nil)
    }

    @Test func aFolderIsListedOnceHoweverManyFilesMatchInIt() {
        let r = FileTreeFilter.result(matches: ["a/b/x.txt", "a/b/y.txt", "a/z.txt"])
        #expect(r.rows.map(\.entry.path) == ["a", "a/b", "a/b/x.txt", "a/b/y.txt", "a/z.txt"])
        #expect(FileTreeFilter.countLine(r) == "3 files")
        #expect(FileTreeFilter.countLine(FileTreeFilter.result(matches: ["a.txt"])) == "1 file")
    }

    @Test func closingAFolderHidesItsMatchesAndSaysItIsClosed() {
        let r = FileTreeFilter.result(matches: ["a/b/x.txt", "a/b/y.txt", "a/z.txt", "c.txt"])
        let closed = FileTreeFilter.collapsing(r.rows, collapsed: ["a/b"])
        #expect(closed.map(\.entry.path) == ["a", "a/b", "a/z.txt", "c.txt"])
        #expect(closed.first { $0.entry.path == "a/b" }?.expanded == false)
        #expect(closed.first { $0.entry.path == "a" }?.expanded == true)
        // A folder whose name is only a prefix of another's stays.
        let near = FileTreeFilter.collapsing(FileTreeFilter.result(matches: ["a/x.txt", "ab/y.txt"]).rows, collapsed: ["a"])
        #expect(near.map(\.entry.path) == ["a", "ab", "ab/y.txt"])
        #expect(FileTreeFilter.collapsing(r.rows, collapsed: []) == r.rows)
    }

    @Test func theFileListOfAFolderUnderASymlinkedPathIsNotCut() throws {
        // NSTemporaryDirectory lives under /var, a symlink to /private/var: the walk's paths must still start at the root.
        let root = NSTemporaryDirectory() + "squeak-alllist-\(UUID().uuidString)"
        defer { try? FileManager.default.removeItem(atPath: root) }
        try FileManager.default.createDirectory(atPath: root + "/sub/deep", withIntermediateDirectories: true)
        try "x".write(toFile: root + "/sub/deep/a.txt", atomically: true, encoding: .utf8)
        try "x".write(toFile: root + "/b.txt", atomically: true, encoding: .utf8)
        #expect(FileDisk.allFiles(root: root).sorted() == ["b.txt", "sub/deep/a.txt"])
    }

    @Test func aFullAnswerSaysThereMayBeMore() {
        let many = (0..<FileTreeFilter.cap).map { "d/f\($0).txt" }
        let r = FileTreeFilter.result(matches: many)
        #expect(r.truncated)
        #expect(FileTreeFilter.countLine(r) == "\(FileTreeFilter.cap)+ files")
    }
}

struct MemoryHoverScrollTests {
    private static let spans = [
        "a": MemoryHover.Span(top: 0, bottom: 60), "b": MemoryHover.Span(top: 62, bottom: 140), "c": MemoryHover.Span(top: 142, bottom: 200),
    ]

    @Test func aStillPointerFollowsTheContentAsItScrolls() {
        // The pointer sits at y = 30 in the viewport the whole time.
        #expect(MemoryHover.row(atViewportY: 30, scrollOffset: 0, in: Self.spans) == "a")
        #expect(MemoryHover.row(atViewportY: 30, scrollOffset: 50, in: Self.spans) == "b")
        #expect(MemoryHover.row(atViewportY: 30, scrollOffset: 120, in: Self.spans) == "c")
    }

    @Test func scrollingBackRestoresTheRowAndTheGapBetweenRowsIsNoRow() {
        #expect(MemoryHover.row(atViewportY: 30, scrollOffset: 0, in: Self.spans) == "a")
        #expect(MemoryHover.row(atViewportY: 30, scrollOffset: 31, in: Self.spans) == nil)
    }

    @Test func noPointerMeansNoHoverWhateverTheScroll() {
        #expect(MemoryHover.row(atViewportY: nil, scrollOffset: 80, in: Self.spans) == nil)
    }

    @Test func zeroOffsetIsTheOldRule() {
        for y in stride(from: 0.0, to: 210.0, by: 7.0) {
            #expect(MemoryHover.row(atViewportY: y, scrollOffset: 0, in: Self.spans) == MemoryHover.row(at: y, in: Self.spans))
        }
    }
}

struct TerminalCursorTests {
    @Test func theCursorIsABlinkingBlock() {
        #expect(TerminalCursor.shape == .blinkingBlock)
    }

    @Test func theBlockIsTheCursorTokenAndTheGlyphUnderItIsTheGround() {
        let dark = TerminalCursor.colours(dark: true)
        #expect(dark.block == Tokens.Terminal.dark.cursor && dark.glyph == Tokens.Terminal.dark.background)
        let light = TerminalCursor.colours(dark: false)
        #expect(light.block == Tokens.Terminal.light.cursor && light.glyph == Tokens.Terminal.light.background)
        // The glyph must read against the block, in both themes.
        #expect(dark.block != dark.glyph && light.block != light.glyph)
    }
}
