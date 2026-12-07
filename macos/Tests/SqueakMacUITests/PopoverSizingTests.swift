import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// `squeakPopover` sizes its panel from what `SizedPopoverContent` reports. The reported size must be the content's full ideal
/// size (title row to Compact button), also when the panel it is drawn in is smaller. Offscreen: nothing is shown.
@MainActor
final class PopoverSizingTests: XCTestCase {
    private func popover(working: Bool = false) -> ContextFormat.Popover {
        .make(tokens: 142_000, limit: 1_000_000, percent: nil, canCompact: true, working: working)
    }

    private func reported<V: View>(_ content: V, panel: CGSize) -> (CGSize, NSHostingView<AnyView>) {
        var sizes: [CGSize] = []
        let root = AnyView(SizedPopoverContent(report: { sizes.append($0) }, content: { content }).environment(\.colorScheme, .dark))
        let host = NSHostingView(rootView: root)
        host.sizingOptions = []
        host.frame = NSRect(origin: .zero, size: panel)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.contentView = host
        for _ in 0..<3 {
            host.layoutSubtreeIfNeeded()
            if let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) { host.cacheDisplay(in: host.bounds, to: rep) }
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        window.contentView = nil
        return (sizes.last ?? .zero, host)
    }

    func testReportFollowsTheContentWhenItGrows() throws {
        // The Compact row's reason line appears (the chat starts working): the panel must grow with it.
        let idle = reported(ContextPopoverView(content: popover(working: false), compact: {}), panel: CGSize(width: 284, height: 600)).0
        let working = reported(ContextPopoverView(content: popover(working: true), compact: {}), panel: CGSize(width: 284, height: 600)).0
        XCTAssertGreaterThan(working.height, idle.height)
    }

    func testReportedSizeIsTheFullIdealHeightOfTheContextPopover() throws {
        let content = ContextPopoverView(content: popover(), compact: {})
        let ideal = NSHostingView(rootView: content.fixedSize()).fittingSize
        for panel in [CGSize(width: 284, height: 104), CGSize(width: 284, height: 600)] {
            let (size, _) = reported(content, panel: panel)
            let inset = 2 * SqueakPanelStyle.inset
            XCTAssertGreaterThanOrEqual(size.height, ideal.height + inset - 0.5, "panel \(panel)")
            XCTAssertGreaterThanOrEqual(size.width, ideal.width + inset - 0.5, "panel \(panel)")
            print("POPOVER-SIZE panel=\(panel) reported=\(size) ideal=\(ideal)")
        }
    }
}

/// The panel look is one value set shared by menus and popovers: a menu's and a popover's panel come out of the same factory.
@MainActor
final class SqueakPanelStyleTests: XCTestCase {
    private func panel() -> NSPanel {
        NSPanel(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    }

    func testEveryPanelGetsTheSameClearShadowedConfiguration() {
        let menu = panel(), popover = panel()
        SqueakPanelStyle.configure(menu, appearance: NSAppearance(named: .darkAqua)!)
        SqueakPanelStyle.configure(popover, appearance: NSAppearance(named: .darkAqua)!)
        for p in [menu, popover] {
            XCTAssertEqual(p.backgroundColor, .clear)
            XCTAssertFalse(p.isOpaque)
            XCTAssertTrue(p.hasShadow)
            XCTAssertEqual(p.level, SqueakPanelStyle.level)
            XCTAssertEqual(p.styleMask.contains(.titled), false)
        }
        XCTAssertEqual(menu.level, popover.level)
    }

    func testTheHostingViewPaintsNoRectangle() {
        let host = NSHostingView(rootView: Color.clear)
        SqueakPanelStyle.configure(host)
        XCTAssertNotNil(host.layer)
        XCTAssertEqual(host.layer?.backgroundColor, NSColor.clear.cgColor)
    }

    func testSurfaceRadiusIsTheMenusAndThePanelKeepsATransparentMargin() {
        XCTAssertEqual(PopoverStyle.radius, SqueakPanelStyle.radius)
        XCTAssertEqual(SqueakPanelStyle.radius, Radius.control)
        XCTAssertGreaterThan(SqueakPanelStyle.inset, 0)
        XCTAssertEqual(SqueakPanelStyle.padded(CGSize(width: 260, height: 180)),
                       CGSize(width: 260 + 2 * SqueakPanelStyle.inset, height: 180 + 2 * SqueakPanelStyle.inset))
    }
}
