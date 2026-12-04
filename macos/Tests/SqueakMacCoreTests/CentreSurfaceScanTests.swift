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

    /// Which Pond and page are on screen is `Screen`'s answer (`AppModel.screen`). These surfaces read it and never derive a
    /// Pond from the selected chat, `key(of:` or the location's pond. No allowlist is needed.
    @Test func screenSurfacesDeriveNoPondOfTheirOwn() throws {
        let banned = ["key(of:", "selectedSession", "location.pondKey", "baseLocation", "focus.pond", "focus.composePage"]
        let bodies: [(String, String)] = [
            ("WorkPane/PondWorkspace.swift", "var pondWorkspace: PondWorkspace?"),
            ("WorkPane/WorkPaneActions.swift", "static func pondPageKey("),
            ("WorkbenchCentre.swift", "private func barContext("),
            ("ConversationWindow.swift", "private var roomContext:"),
            ("Ponds/Navigator.swift", "func centre(pond: String)"),
            ("Ponds/PondColour.swift", "static func openPond()"),
            ("Ponds/PondsModel.swift", "var homeProject:"),
            ("WindowEscape.swift", "private static func handle("),
        ]
        for (file, marker) in bodies {
            let text = try String(contentsOf: Self.root.appendingPathComponent(file), encoding: .utf8)
            let lines = Self.code(text)
            let start = try #require(lines.firstIndex { $0.1.contains(marker) }, "\(file): \(marker) moved; update this scan")
            var depth = 0
            var opened = false
            var body: [(Int, String)] = []
            for l in lines[start...] {
                body.append(l)
                depth += l.1.filter { $0 == "{" }.count - l.1.filter { $0 == "}" }.count
                if l.1.contains("{") { opened = true }
                if opened, depth <= 0 { break }
            }
            for (n, line) in body {
                for token in banned where line.contains(token) {
                    Issue.record("\(file):\(n) derives the Pond with `\(token)`; read AppModel.screen instead")
                }
            }
        }
    }

    /// 2026-12-03 (Centre): the remembered page is written only by `Navigator.send`. `RoomViewPref` is gone, nothing
    /// writes a page elsewhere, nothing applies an event outside the store, and the strip's state keeps no copy of the page.
    @Test func thePageIsWrittenOnlyByTheCentreStore() throws {
        let e = FileManager.default.enumerator(at: Self.root, includingPropertiesForKeys: nil)
        let files = (e?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
        for f in files {
            let name = f.lastPathComponent
            let lines = Self.code(try String(contentsOf: f, encoding: .utf8))
            for (n, line) in lines {
                #expect(!line.contains("RoomViewPref"), "\(name):\(n) uses RoomViewPref; read Navigator.page(of:)")
                #expect(!line.contains("applyCentre("), "\(name):\(n) applies a centre change outside the store")
                #expect(!line.contains(".returning"), "\(name):\(n) uses a returning flag; go back is a Centre event")
                if name != "Navigator.swift" {
                    #expect(!line.contains("pages["), "\(name):\(n) writes the page outside the store")
                    #expect(!line.contains(".glide(to:"), "\(name):\(n) moves the strip outside the store's send")
                }
            }
        }
    }

    @Test func theStripStateKeepsNoPageCopy() throws {
        let text = try String(contentsOf: Self.root.appendingPathComponent("Ponds/PondFlowViews.swift"), encoding: .utf8)
        let lines = Self.code(text)
        let start = try #require(lines.firstIndex { $0.1.hasPrefix("final class PondPanState") })
        let end = try #require(lines[start...].firstIndex { $0.1 == "}" })
        for (n, line) in lines[start...end] {
            #expect(!(line.contains("restPage =") || line.contains("var restPage = ") || line.contains("var page = ")), "PondFlowViews.swift:\(n) stores a page")
            #expect(!line.contains("reconcile"), "PondFlowViews.swift:\(n) keeps a reconcile hook")
        }
    }

    @Test func theDuckSubheaderIsDecidedByTheScreen() throws {
        let text = try String(contentsOf: Self.root.appendingPathComponent("WorkbenchCentre.swift"), encoding: .utf8)
        #expect(Self.code(text).contains { $0.1.contains("model.screen.showsDuckSubheader") })
        #expect(!Self.code(text).contains { $0.1.contains("PondCentre(") }, "WorkbenchCentre builds no throwaway PondCentre")
    }

    /// One navigation owner: the old second stores are gone, and the app builds a `PondCentre` only through the Navigator
    /// (Screen builds the one for the pond on screen; Snapshots draws fixtures).
    @Test func thereIsOneNavigationOwner() throws {
        let e = FileManager.default.enumerator(at: Self.root, includingPropertiesForKeys: nil)
        let files = (e?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
        for f in files {
            let name = f.lastPathComponent
            for (n, line) in Self.code(try String(contentsOf: f, encoding: .utf8)) {
                #expect(!line.contains("PondCentreStore") && !line.contains("PondOrigin.shared"), "\(name):\(n) uses a removed navigation store")
                if name != "Snapshots.swift" { #expect(!line.contains("PondCentre("), "\(name):\(n) builds a PondCentre; ask Navigator.centre(pond:)") }
            }
        }
    }

    /// A pond's open item is read from the tab store by the Navigator only (`Navigator.item(of:)`); everything else reads the
    /// centre (`Navigator.centre`, `Screen.centre`) or asks the Navigator.
    @Test func onlyTheNavigatorReadsTheCurrentPondItem() throws {
        let e = FileManager.default.enumerator(at: Self.root, includingPropertiesForKeys: nil)
        let files = (e?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" && $0.lastPathComponent != "Navigator.swift" }
        var found: [String] = []
        for f in files {
            let text = try String(contentsOf: f, encoding: .utf8)
            for (n, line) in Self.code(text) where line.contains("currentPondItem") { found.append("\(f.lastPathComponent):\(n)") }
        }
        #expect(found.isEmpty, "read the open item through Navigator.item(of:): \(found)")
    }
}
