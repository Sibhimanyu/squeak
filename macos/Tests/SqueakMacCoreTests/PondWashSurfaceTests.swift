import Foundation
import Testing
@testable import SqueakMacCore

/// Spec 23 item 1: the Pond wash at the top is one eased surface, behind the centre column and the right rail, from the
/// window's very top (under the unified title bar), with no visible end.
@Suite("Pond wash surface")
struct PondWashSurfaceTests {
    private func smoothstep(_ t: Double) -> Double { t * t * (3 - 2 * t) }

    @Test func stopTableStartsAtTheTopOpacityAndEndsAtExactlyZero() {
        let s = PondWash.stops(count: 32)
        #expect(s.count == 33)
        #expect(s.first?.location == 0 && s.last?.location == 1)
        #expect(s.first?.opacity == 1)
        #expect(s.last?.opacity == 0)
        let scaled = PondWash.stops(count: 32, top: 0.5)
        #expect(scaled.first?.opacity == 0.5 && scaled.last?.opacity == 0)
    }

    @Test func stopTableIsMonotonicAndEased() {
        let s = PondWash.stops(count: 32)
        for (a, b) in zip(s, s.dropFirst()) { #expect(b.opacity <= a.opacity); #expect(b.location > a.location) }
        let steps = zip(s, s.dropFirst()).map { $0.opacity - $1.opacity }
        let middle = steps[steps.count / 2]
        // Eased at both ends: the first and last steps are far smaller than the middle ones (no hard edge, no visible end).
        #expect(steps.first! < middle / 4)
        #expect(steps.last! < middle / 4)
        #expect(steps.first! < steps.max()!); #expect(steps.last! < steps.max()!)
    }

    @Test func stopTableMatchesSmoothstepAtSamplePoints() {
        for s in PondWash.stops(count: 16) {
            #expect(abs(s.opacity - (1 - smoothstep(s.location))) < 1e-12)
        }
        for t in [0.0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0] { #expect(abs(PondWash.duckFade(at: t) - (1 - smoothstep(t))) < 1e-12) }
    }

    @Test func theFadeIsAboutTwiceTheBarAndTabStrip() {
        // 2 x (Metrics.header 44 + Metrics.tabStrip 36), the one value the layout reads.
        #expect(PondWash.topFadeHeight == 160)
        #expect(PondWash.duckFadeHeight == PondWash.topFadeHeight)
    }

    // The heuristics below read the Swift sources (like PondPolicyTests): the views are in the app target, which tests cannot link.
    private func source(_ path: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appendingPathComponent("Sources/SqueakMac/" + path), encoding: .utf8)
    }

    @Test func theHeightConstantIsTwiceTheMetricsItClaims() throws {
        let ds = try source("DesignSystem.swift")
        func value(_ name: String) throws -> Double {
            let m = try #require(ds.range(of: "static let \(name): CGFloat = ", options: .regularExpression))
            return Double(ds[m.upperBound...].prefix { $0.isNumber || $0 == "." })!
        }
        #expect(PondWash.topFadeHeight == 2 * (try value("header") + (try value("tabStrip"))))
    }

    @Test func theGradientReadsTheSharedStopTableAndHeight() throws {
        let sub = try source("WorkPane/DuckSubheader.swift")
        #expect(sub.contains("PondWash.stops("))
        #expect(sub.contains("PondWash.topFadeHeight") || sub.contains("PondWash.duckFadeHeight"))
        #expect(!sub.contains("PondWash.duckFade(at:"), "the view must not sample its own curve")
    }

    /// Heuristic: every column draws the same layer from the window top, so it is one surface, and each stays opaque while it
    /// slides. ConversationWindow sets the pond key once on the container holding centre plus rail (an environment value), the
    /// centre column takes `.pondWashGround()`, and the layer is one shared view (`PondWashLayer`, defined once and used only by
    /// the modifier). The sidebar never draws it.
    @Test func everyColumnDrawsTheSharedWashGroundFromTheWindowTop() throws {
        let win = try source("ConversationWindow.swift")
        let centre = try #require(win.range(of: "WorkbenchCentre(")).lowerBound
        let open = try #require(win[..<centre].range(of: "HStack(spacing: 0) {", options: .backwards))
        var depth = 1
        var end: String.Index?
        var i = open.upperBound
        while i < win.endIndex {
            if win[i] == "{" { depth += 1 } else if win[i] == "}" { depth -= 1; if depth == 0 { end = i; break } }
            i = win.index(after: i)
        }
        let close = try #require(end)
        let inside = win[open.upperBound..<close]
        #expect(inside.contains("WorkPaneRail(") && inside.contains(".pondWashGround()"), "centre and rail share the container; centre has the ground")
        let after = win[close...]
        let layerEnd = try #require(after.range(of: ".workbenchLayer(hidden: showingSettings)"))
        #expect(after[..<layerEnd.lowerBound].contains(".environment(\\.pondWashKey"), "the pond key is set once on the container")
        #expect(!win.contains("PondWashLayer("), "the window does not draw a second layer")
        // The sidebar does not draw it.
        #expect(!(try source("WorkbenchSidebar.swift")).contains("pondWashGround"))
        // One shared view, no AppKit titlebar code.
        let layer = try source("WorkPane/DuckSubheader.swift")
        #expect(layer.components(separatedBy: "struct PondWashLayer").count == 2 && layer.contains(".ignoresSafeArea("))
        #expect(!layer.contains("NSTitlebar"))
        for f in try allSources() { #expect(!f.text.contains("PondWashLayer(") || f.name == "DuckSubheader.swift", "\(f.name) draws its own layer") }
    }

    private func allSources() throws -> [(name: String, text: String)] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let files = try #require(FileManager.default.enumerator(at: root.appendingPathComponent("Sources/SqueakMac"), includingPropertiesForKeys: nil))
        var out: [(String, String)] = []
        for case let u as URL in files where u.pathExtension == "swift" { out.append((u.lastPathComponent, try String(contentsOf: u, encoding: .utf8))) }
        return out
    }

    @Test func theCentreColumnNoLongerDrawsItsOwnWash() throws {
        let c = try source("WorkbenchCentre.swift")
        #expect(!c.contains("DuckPondGradient"))
        #expect(!c.contains(".workbenchTop"))
    }

    /// The rail, the Work pane and the right columns are opaque (they slide over the chat, which must never show through) and
    /// carry the same wash ground.
    @Test func slidingPanesAreOpaqueWithTheWashGround() throws {
        for f in ["WorkPane/WorkPaneRail.swift", "WorkPane/WorkPanePane.swift", "InspectorTabsViews.swift", "DockViews.swift"] {
            #expect(try source(f).contains(".pondWashGround()"), "\(f) lost its opaque wash ground")
        }
        #expect(try source("InspectorTabsViews.swift").components(separatedBy: ".pondWashGround()").count == 3, "Pond and Home inspectors")
    }
}
