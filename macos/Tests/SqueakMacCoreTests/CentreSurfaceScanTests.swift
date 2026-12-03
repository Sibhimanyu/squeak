import Foundation
import Testing

/// 2026-12-03: the centre's surfaces disagreed about what was on screen. The top bar took the New duck page's Pond from the
/// last selected chat while the switch's handler took it from the location, so Dashboard and Room did nothing there; and
/// the Dashboard and Room each painted an opaque ground under the bar, cutting the Pond's wash off in a hard edge.
/// The rules: a New duck page's Pond comes from the focus (`WorkbenchFocus.pond`, which its location always names), never
/// from the selected chat; the pages under the shared top bar draw no ground of their own (the column's `pondWashGround` is
/// the one ground).
@Suite struct CentreSurfaceScanTests {
    static var root: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
    }

    static func code(_ text: String) -> [(Int, String)] {
        text.components(separatedBy: "\n").enumerated()
            .map { ($0.offset + 1, $0.element.trimmingCharacters(in: .whitespaces)) }
            .filter { !$0.1.hasPrefix("//") && !$0.1.hasPrefix("///") }
    }

    @Test func pagesUnderTheTopBarDrawNoGroundOfTheirOwn() throws {
        for file in ["Ponds/PondDashboard.swift", "PondRoomView.swift"] {
            let text = try String(contentsOf: Self.root.appendingPathComponent(file), encoding: .utf8)
            let grounds = Self.code(text).filter { $0.1 == ".background(Theme.bg)" }
            #expect(grounds.isEmpty, "\(file) paints its own ground at line(s) \(grounds.map(\.0)); the column's pondWashGround is the one ground")
        }
    }

    /// The chat body draws no row above its transcript on a Duck page: the context meter is in the Duck's subheader, so the
    /// transcript reaches the top and fades in under the top area rather than being cut at a row's edge.
    @Test func theContextMeterIsInTheSubheaderNotAboveTheTranscript() throws {
        let detail = try String(contentsOf: Self.root.appendingPathComponent("SessionDetailView.swift"), encoding: .utf8)
        #expect(!Self.code(detail).contains { $0.1.contains("ContextMeter.") })
        let sub = try String(contentsOf: Self.root.appendingPathComponent("WorkPane/DuckSubheader.swift"), encoding: .utf8)
        #expect(Self.code(sub).contains { $0.1.contains("ContextMeter.text") })
    }

    @Test func aNewDuckPagesPondNeverComesFromTheSelectedChat() throws {
        let e = FileManager.default.enumerator(at: Self.root, includingPropertiesForKeys: nil)
        let files = (e?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
        var found: [String] = []
        for f in files {
            let text = try String(contentsOf: f, encoding: .utf8)
            for (n, line) in Self.code(text) where line.contains(".compose(") && line.contains("selectedSession") {
                found.append("\(f.lastPathComponent):\(n)")
            }
            for (n, line) in Self.code(text) where line.contains("composePage == .newThread") && line.contains("location.pondKey") {
                found.append("\(f.lastPathComponent):\(n)")
            }
        }
        #expect(found.isEmpty, "New duck page's Pond derived outside the focus: \(found)")
    }
}
