import AppKit
import SwiftUI
import XCTest

@testable import SqueakMac
@testable import SqueakMacCore

/// Offscreen stills of the one popover style (DESIGN.md "Toolbar popouts", "The one popover style"): the real `PopoverChrome`,
/// `PopoutHeaderRow`, `PopoverRow` and `StreamDucksPopover`, at `PopoutSize.desired`, drawn in an NSWindow that is never ordered
/// front and read back with `cacheDisplay`. The content is sample rows (the live lists need a daemon). Nothing reaches a screen.
///
/// Skipped unless SQUEAK_POPOUT_SNAPSHOTS=1. PNGs go to SQUEAK_ZOOM_SHOTS_DIR (default: .context/stage/shots in the worktree).
@MainActor
final class PopoutSnapshotTests: XCTestCase {
    private func outDir() -> String {
        ProcessInfo.processInfo.environment["SQUEAK_ZOOM_SHOTS_DIR"]
            ?? "/Users/sibhi-zstch1643/conductor/workspaces/squeak/lilongwe/.context/stage/shots"
    }

    private func write<V: View>(_ view: V, size: CGSize, as name: String) throws {
        let ground = ZStack { Color(white: 0.09); view.padding(16) }.frame(width: size.width + 32, height: size.height + 32)
        let host = NSHostingView(rootView: ground)
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = NSRect(origin: .zero, size: CGSize(width: size.width + 32, height: size.height + 32))
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        rep.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: outDir(), withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: "\(outDir())/\(name).png"))
        window.contentView = nil
    }

    private func popout<Content: View>(_ tool: RailTool, status: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        let size = PopoutSize.desired(tool)
        return PopoverChrome(header: {
            PopoutHeaderRow(symbol: tool.symbol, title: tool.title, status: status, canExpand: tool.canExpand, expand: {}, openAsTab: {})
        }, content: { content() })
        .frame(width: size.width, height: size.height)
    }

    private func fileRow(_ name: String, _ plus: Int, _ minus: Int) -> some View {
        PopoverRow(action: {}) {
            HStack(spacing: 8) {
                Image(systemName: "doc.text").font(.system(size: 12)).foregroundStyle(Theme.muted)
                Text(verbatim: name)
                Spacer(minLength: 8)
                Text(verbatim: "+\(plus)").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.success)
                Text(verbatim: "\u{2212}\(minus)").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.negative)
            }
        }
    }

    func testPopoutStills() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SQUEAK_POPOUT_SNAPSHOTS"] == "1", "set SQUEAK_POPOUT_SNAPSHOTS=1")
        let names = ["ReportSheetFooter.swift", "ReportSheetView.swift", "ReportSheetTests.swift", "Package.swift", "README.md"]
        try write(popout(.changes, status: "42 files") {
            VStack(spacing: 2) { ForEach(Array(names.enumerated()), id: \.offset) { self.fileRow($0.element, 12 + $0.offset * 3, $0.offset) } }.padding(6)
        }, size: PopoutSize.desired(.changes), as: "popout-changes")
        try write(popout(.files) {
            VStack(spacing: 2) { ForEach(names, id: \.self) { n in PopoverRow(action: {}) { Text(verbatim: n) } } }.padding(6)
        }, size: PopoutSize.desired(.files), as: "popout-files")
        try write(popout(.terminal) {
            Text(verbatim: "~/heresay %").font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink).padding(12).frame(maxWidth: .infinity, alignment: .leading)
        }, size: PopoutSize.desired(.terminal), as: "popout-terminal")
        try write(popout(.tasks) {
            VStack(spacing: 2) {
                PopoverRow(checked: true, action: {}) { Text(verbatim: "Fix the footer cutoff") }
                PopoverRow(checked: false, action: {}) { Text(verbatim: "Check the two-line case") }
            }.padding(6)
        }, size: PopoutSize.desired(.tasks), as: "popout-tasks")
        try write(popout(.people) {
            VStack(spacing: 2) {
                PopoverRow(detail: "Owner", action: {}) { Text(verbatim: "Sibhi") }
                PopoverRow(action: {}) { Text(verbatim: "Invite") }
            }.padding(6)
        }, size: PopoutSize.desired(.people), as: "popout-people")
        let ducks: [StreamDuckRow] = []
        try write(StreamDucksPopover(ducks: ducks, title: "Main", onOpen: { _ in }, onNewDuck: {}).modifier(PopoverSurface()),
                  size: CGSize(width: 300, height: 80), as: "popout-streams-menu")
    }
}
