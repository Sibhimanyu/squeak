import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the popout content (lane S2): the Canvas thumbnail grid with its Shelf, the Files tree with its search,
/// the Terminal (the real header row over a hand-drawn body, no shell), and Memory. The real `PopoverChrome`,
/// `PopoutHeaderRow`, `CanvasPopoutList`, `FilesList`, `TerminalHeaderRow` and `PondMemoryView` are drawn in an NSWindow that
/// is never ordered front and read back with `cacheDisplay`. Nothing reaches a screen and no live daemon, shell or file of this
/// Mac is read: the Files tree is a temporary folder, Memory a fake host, the Terminal a view with no process.
///
/// Skipped unless SQUEAK_POPOUT_SNAPSHOTS=1. PNGs go to SQUEAK_ZOOM_SHOTS_DIR (default: .context/stage/shots in the worktree).
@MainActor
final class PopoutContentSnapshotTests: XCTestCase {
    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_ZOOM_SHOTS_DIR"]
            ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/lilongwe/.context/stage/shots"
    }

    private func write<V: View>(_ view: V, size: CGSize, as name: String, model: AppModel, prepare: (NSWindow) -> Void = { _ in }) throws {
        let ground = ZStack { Color(white: 0.09); view.padding(16) }.frame(width: size.width + 32, height: size.height + 32)
            .environment(\.colorScheme, .dark)
            .environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(PondRoomStore.shared)
        let host = NSHostingView(rootView: ground)
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = NSRect(origin: .zero, size: CGSize(width: size.width + 32, height: size.height + 32))
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        prepare(window)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        rep.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: "\(outDir())/\(name).png"))
        window.contentView = nil
    }

    private func makeModel() -> AppModel {
        setenv("SQUEAK_MAC_CAPTURE", "1", 1)
        setenv("SQUEAK_HOST_PORT", "1", 1)
        return AppModel()
    }

    private func popout<Content: View>(_ tool: RailTool, status: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        let size = PopoutSize.desired(tool)
        return PopoverChrome(header: {
            PopoutHeaderRow(symbol: tool.symbol, title: tool.title, status: status, canExpand: tool.canExpand, expand: {}, openAsTab: {})
        }, content: { content() })
        .frame(width: size.width, height: size.height)
    }

    private func enabled() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_POPOUT_SNAPSHOTS"] == "1", "set SQUEAK_POPOUT_SNAPSHOTS=1")
    }

    // MARK: Canvas

    private func picture(_ a: NSColor, _ b: NSColor) -> NSImage {
        NSImage(size: NSSize(width: 320, height: 240), flipped: false) { rect in
            NSGradient(starting: a, ending: b)?.draw(in: rect, angle: 35)
            NSColor.white.withAlphaComponent(0.18).setFill()
            NSBezierPath(roundedRect: NSRect(x: 40, y: 60, width: 150, height: 100), xRadius: 10, yRadius: 10).fill()
            return true
        }
    }

    func testCanvasPopout() throws {
        try enabled()
        let now = Date()
        func item(_ name: String, _ duck: String, _ id: String, _ mins: Double) -> ArtifactItem {
            ArtifactItem(path: "/tmp/heresay/\(name)", duckId: id, duckName: duck, modifiedAt: now.addingTimeInterval(-mins * 60))
        }
        let items = [
            item("report-sheet.canvas", "Kiwi", "d1", 12), item("footer-before.png", "Kiwi", "d1", 40), item("footer-after.png", "Kiwi", "d1", 38),
        ]
        let blue = picture(NSColor(red: 0.22, green: 0.4, blue: 0.75, alpha: 1), NSColor(red: 0.08, green: 0.12, blue: 0.25, alpha: 1))
        let warm = picture(NSColor(red: 0.85, green: 0.55, blue: 0.3, alpha: 1), NSColor(red: 0.3, green: 0.15, blue: 0.12, alpha: 1))
        let green = picture(NSColor(red: 0.3, green: 0.65, blue: 0.5, alpha: 1), NSColor(red: 0.08, green: 0.22, blue: 0.2, alpha: 1))
        let presets = [
            "/tmp/heresay/footer-before.png": warm, "/tmp/heresay/footer-after.png": green, "/tmp/heresay/spec-v2.pdf": blue,
            "/tmp/heresay/onboarding.key": warm, "/tmp/heresay/logo-draft.svg": green,
        ]
        let shelf = [
            ShelfItem(id: "s1", kind: .pr, title: "Fix the report sheet footer", url: "https://github.com/x/y/pull/12", cardId: "c1", at: 1),
            ShelfItem(id: "s2", kind: .canvas, title: "Report sheet states", cardId: "c2", at: 2),
        ]
        let groups = RailArtifacts.groups(items, currentDuckId: nil)
        var query = ""
        let view = popout(.artifacts, status: PopoutStatus.line(.artifacts, count: items.count)) {
            VStack(spacing: 0) {
                PopoutSearchField(prompt: "Find an artifact", text: Binding(get: { query }, set: { query = $0 }))
                CanvasPopoutList(groups: groups, shelf: shelf, pick: { _ in }, openAsTab: { _ in }, openCard: { _ in }, presets: presets)
            }
        }
        try write(view, size: PopoutSize.desired(.artifacts), as: "popout-canvas", model: makeModel())
    }

    // MARK: Files

    func testFilesPopout() async throws {
        try enabled()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("squeak-s2-files-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let layout = [
            "Sources/ReportSheet/ReportSheetFooter.swift", "Sources/ReportSheet/ReportSheetView.swift", "Sources/App/main.swift",
            "Tests/ReportSheetTests.swift", "docs/design.md", "Package.swift", "README.md",
        ]
        for rel in layout {
            let url = root.appendingPathComponent(rel)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("// \(rel)\n".utf8).write(to: url)
        }
        let model = makeModel()
        let files = FilesModel(root: root.path)
        await files.warm(maxAge: 0)
        await files.load("Sources")
        await files.load("Sources/ReportSheet")
        files.expanded = ["Sources", "Sources/ReportSheet"]
        let recent = ["Sources/ReportSheet/ReportSheetFooter.swift", "Package.swift"]
        let list = FilesList(files: files, root: root.path, pick: { _ in }, recentOverride: recent)
        try write(popout(.files) { list.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg) },
                  size: PopoutSize.desired(.files), as: "popout-files", model: model)

        // Typing narrows the same tree: the matching files with every folder above them open.
        files.filter = "report"
        try await Task.sleep(for: .milliseconds(400))
        try write(popout(.files) { list.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Theme.bg) },
                  size: PopoutSize.desired(.files), as: "popout-files-search", model: model)
    }

    // MARK: Terminal

    /// A live shell cannot run in a test, and a SwiftTerm view reads back white offscreen (its ground is a layer), so the body is
    /// the terminal's own look drawn by hand: `TerminalStyle`'s font, the `Tokens.Terminal` palette, the 8pt inset and the cursor
    /// (`TerminalCursor`'s block). The header row and the popout chrome are the real views.
    func testTerminalPopout() throws {
        try enabled()
        let palette = Tokens.Terminal.dark
        func c(_ i: Int) -> Color { Color(nsColor: NSColor(hex: palette.ansi[i])) }
        let fg = Color(nsColor: NSColor(hex: palette.foreground))
        let font = Font(TerminalStyle.font)
        let cursor = TerminalCursor.colours(dark: true)
        func line(_ parts: [(String, Color)]) -> some View {
            HStack(spacing: 0) { ForEach(Array(parts.enumerated()), id: \.offset) { Text(verbatim: $0.element.0).foregroundStyle($0.element.1) } }
        }
        let body = VStack(alignment: .leading, spacing: 2) {
            line([("~/heresay", c(2)), (" % ", c(8)), ("swift test --filter ReportSheetTests", fg)])
            line([("Building for debugging...", c(8))])
            line([("Test Suite 'ReportSheetTests' started", fg)])
            line([("  \u{2713} ", c(2)), ("footerWrapsToTwoLines (0.012s)", fg)])
            line([("  \u{2713} ", c(2)), ("footerHonoursBottomInset (0.004s)", fg)])
            line([("  \u{2717} ", c(1)), ("sheetClipsLongTitle ", fg), ("(0.021s)", c(8))])
            line([("Executed 3 tests, with 1 failure", c(3))])
            HStack(spacing: 0) {
                Text(verbatim: "~/heresay").foregroundStyle(c(2))
                Text(verbatim: " % ").foregroundStyle(c(8))
                // The blinking block: `terminal-cursor`, the character under it (none here) in the ground.
                Rectangle().fill(Color(nsColor: NSColor(hex: cursor.block))).frame(width: 7.2, height: 16)
            }
            Spacer(minLength: 0)
        }
        .font(font)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.leading, Space.m).padding(.trailing, Space.s).padding(.vertical, Space.s)
        .background(Color(nsColor: NSColor(hex: palette.background)))
        let id = UUID()
        let view = popout(.terminal) {
            VStack(spacing: 0) {
                TerminalHeaderRow(shell: "zsh", folder: "/Users/demo/heresay", chips: [], tabIds: [id], selected: id, home: "/Users/demo", select: { _ in }, add: {})
                Rectangle().fill(Theme.line).frame(height: 1)
                body
            }
        }
        try write(view, size: PopoutSize.desired(.terminal), as: "terminal", model: makeModel())
    }

    // MARK: Memory

    private struct FakeMemory: MemoryHost {
        let entries: [NativeMemory.Entry]
        func memory(projectId: String) async throws -> NativeMemory { try Self.build(entries) }
        func addMemory(projectId: String, text: String) async throws -> NativeMemory.Entry { entries[0] }
        func editMemory(projectId: String, entryId: String, text: String) async throws -> NativeMemory.Entry { entries[0] }
        func deleteMemory(projectId: String, entryId: String) async throws {}
        func markMemorySeen(projectId: String) async throws {}

        static let topics = [
            NativeMemory.Topic(id: "run", label: "How to run it"), NativeMemory.Topic(id: "preferences", label: "Your preferences"),
            NativeMemory.Topic(id: "watch", label: "Watch out for"), NativeMemory.Topic(id: "people", label: "People and access"),
            NativeMemory.Topic(id: "other", label: "Other"),
        ]

        static func build(_ entries: [NativeMemory.Entry]) throws -> NativeMemory {
            NativeMemory(entries: entries, topics: topics)
        }
    }

    /// The expanded Memory page (780 pt column) with demo data like the approved mock; written to SQUEAK_ZOOM_SHOTS_DIR as `memory.png`.
    func testMemoryPage() async throws {
        try enabled()
        let now = Date()
        func e(_ id: String, _ text: String, _ by: NativeMemory.Author, _ ago: TimeInterval, _ topic: String, new: Bool = false, used: Int = 0) -> NativeMemory.Entry {
            NativeMemory.Entry(id: id, text: text, by: by, createdAt: now.addingTimeInterval(-ago), lastUsedAt: now, pinned: by.kind == .person,
                               useCount: used, topic: topic, isNew: new)
        }
        let kiwi = NativeMemory.Author(kind: .duck, name: "Kiwi", duckId: "d1")
        let roti = NativeMemory.Author(kind: .duck, name: "Roti", duckId: "d2")
        let you = NativeMemory.Author(kind: .person, name: "")
        let kiwiTask = NativeMemory.Author(kind: .duck, name: "Kiwi", taskTitle: "Relay deploy", duckId: "d1")
        let d: TimeInterval = 86_400
        var entries = [
            e("1", "npm run dev starts the web app on :5173; the API needs .env.local from 1Password.", kiwi, 2 * d, "run", used: 4),
            e("2", "Run npm run ci with VITEST_MAX_WORKERS=4 on this Mac or it freezes.", you, 5 * d, "run"),
            e("3", "The iOS app builds only from Xcode 26; swift test misses UIKit code.", roti, 6 * d, "run", used: 2),
            e("4", "Every list is newest first, projects by latest activity.", you, 9 * d, "preferences"),
            e("5", "Short neutral words in the UI (\u{201C}Report\u{201D}, never \u{201C}Bug\u{201D}).", you, 11 * d, "preferences"),
            e("6", "Catalyst dev returns 429 under load; read Get_Logs before redeploying.", kiwiTask, 3 * 3600, "watch", new: true),
            e("7", "Never commit from a sparse clone of the Pages repo.", roti, 5 * 3600, "watch", new: true),
        ]
        for i in 0..<8 { entries.append(e("o\(i)", "Other note number \(i + 1) the Ducks kept.", i.isMultiple(of: 2) ? kiwi : roti, Double(12 + i) * d, "other")) }
        let project = try JSONDecoder().decode(NativeProject.self, from: Data(#"{"id":"proj","name":"heresay","rootPath":"/tmp/heresay","defaultBranch":"main"}"#.utf8))
        let session = MemorySession(host: FakeMemory(entries: entries), projectId: "proj", canEdit: true)
        await session.open()
        let page = PondMemoryView(project: project, canEdit: true, session: session)
            .frame(width: 828, alignment: .topLeading).frame(width: 1100, height: 760, alignment: .top)
            .background(Theme.bg)
        try write(page, size: CGSize(width: 1100, height: 760), as: "memory", model: makeModel())
    }

    func testMemoryPopout() async throws {
        try enabled()
        let now = Date()
        func entry(_ id: String, _ text: String, by: NativeMemory.Author, ago: TimeInterval, branch: String? = nil, used: Int = 0) -> NativeMemory.Entry {
            NativeMemory.Entry(id: id, text: text, by: by, createdAt: now.addingTimeInterval(-ago), lastUsedAt: now, pinned: by.kind == .person,
                               branch: branch, useCount: used)
        }
        let kiwi = NativeMemory.Author(kind: .duck, name: "Kiwi", taskTitle: "Zoom setup", duckId: "d1")
        let bean = NativeMemory.Author(kind: .duck, name: "Bean", duckId: "d2")
        let you = NativeMemory.Author(kind: .person, name: "Sibhi")
        let earlier = NativeMemory.Author(kind: .duck, name: "")
        let entries = [
            entry("1", "The app is run with macos/scripts/run-debug.sh; it never needs a release build to check a layout change.", by: kiwi, ago: 3600 * 2, branch: "owner/heresay-fix", used: 3),
            entry("2", "Always use the one popover style; never the system popover with an arrow.", by: you, ago: 86_400),
            entry("3", "Sibhi prefers short answers and wants every change shown on screen before it is called done.", by: bean, ago: 86_400 * 3, used: 1),
            entry("4", "Tests never touch the live daemon on 8477 or 8479.", by: earlier, ago: 86_400 * 9, branch: "owner/stage"),
            entry("5", "The Room's thumbnails are decoded small, off the main thread, and kept.", by: kiwi, ago: 86_400 * 12, branch: "owner/room-v3", used: 2),
            entry("6", "Release notes live in macos/CHANGELOG.md, newest first.", by: you, ago: 86_400 * 20),
            entry("7", "Swift tests: run the Mac suite once at the end, a filter while iterating.", by: bean, ago: 86_400 * 30, used: 5),
        ]
        let project = try JSONDecoder().decode(NativeProject.self, from: Data(#"{"id":"proj","name":"heresay","rootPath":"/tmp/heresay","defaultBranch":"main"}"#.utf8))
        let session = MemorySession(host: FakeMemory(entries: entries), projectId: "proj", canEdit: true)
        await session.open()
        let view = popout(.notebook) {
            PondMemoryView(project: project, canEdit: true, session: session)
        }
        try write(view, size: PopoutSize.desired(.notebook), as: "memory-popout", model: makeModel())
    }
}
