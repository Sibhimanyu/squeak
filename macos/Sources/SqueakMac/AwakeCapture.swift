import AppKit
import SqueakMacCore
import SwiftUI

extension CaptureRunner {
    /// SQUEAK_MAC_DEMO=1 SQUEAK_MAC_CAPTURE_ONLY=awake: the awake row in each state, on a stand-in panel.
    static func runAwakeOnly(prefix: String, model: AppModel) async {
        try? await Task.sleep(for: .milliseconds(600))
        let soon = Date().addingTimeInterval(130 * 60)
        let states: [(String, DaemonAwake?, Bool)] = [
            ("off", nil, true), ("off-setup", nil, false),
            ("on", DaemonAwake(until: soon), true), ("lid", DaemonAwake(until: soon, lid: true), true),
        ]
        for (name, awake, ready) in states {
            model.installDemoAwake(awake, lidReady: ready)
            let host = NSHostingView(rootView: AwakeRow().environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared).environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice).frame(width: PopoverMetrics.width)
                .background(Color(red: 0.14, green: 0.14, blue: 0.16)).padding(16).background(Color(red: 0.10, green: 0.10, blue: 0.12)))
            host.appearance = NSAppearance(named: .darkAqua)
            let win = NSWindow(contentRect: NSRect(x: 200, y: 200, width: PopoverMetrics.width + 32, height: 300), styleMask: [.borderless], backing: .buffered, defer: false)
            win.contentView = host
            win.makeKeyAndOrderFront(nil)
            for _ in 0..<2 {
                try? await Task.sleep(for: .milliseconds(400))
                win.setContentSize(NSSize(width: PopoverMetrics.width + 32, height: host.fittingSize.height))
            }
            write(host, to: "\(prefix)-row-\(name).png")
            win.orderOut(nil)
        }
        // The Settings page, in a real window, for a few states.
        let sw = NSWindow(
            contentRect: NSRect(x: 80, y: 80, width: 1100, height: 900),
            styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
        sw.titlebarAppearsTransparent = true
        sw.titleVisibility = .hidden
        sw.contentView = NSHostingView(rootView: ConversationView().environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared).environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice))
        sw.setContentSize(NSSize(width: 1100, height: 1500))
        sw.makeKeyAndOrderFront(nil)
        let hotspot = DaemonHotspot(configured: true, ssid: "Sibhi's iPhone", enabled: true, onHotspot: false, lastNote: "Joined Sibhi's iPhone's hotspot at 9:12 AM.", lastOk: true)
        let page: [(String, DaemonAwake?, Bool, DaemonAwakeEnd?, DaemonHotspot?, String?)] = [
            ("off", nil, true, DaemonAwakeEnd(reason: "battery", at: Date(), why: "Battery at 9%"), hotspot, nil),
            ("off-setup", nil, false, nil, nil, nil),
            ("lid", DaemonAwake(until: soon, lid: true, lidStatus: "on", lowPower: true, safety: "Low Power Mode on · Battery at 38%"), true, nil, hotspot, nil),
            ("lid-failed", DaemonAwake(until: soon, lid: true, lidStatus: "failed", lidProblem: "Something on this Mac turned sleep back on, so a closed lid would sleep it now."), true, nil, hotspot, nil),
        ]
        for (name, awake, ready, end, hs, problem) in page {
            model.installDemoAwake(awake, lidReady: ready, end: end, hotspot: hs, sleepProblem: problem,
                                   rules: DaemonAwakeRules(lowPowerPercent: 35, endPercent: 8))
            model.openSettingsInPlace(.awake)
            try? await Task.sleep(for: .milliseconds(1400))
            write(sw.contentView?.superview ?? sw.contentView, to: "\(prefix)-settings-\(name).png")
            // The page is taller than the screen: scroll to the end for the safety rules and the hotspot form.
            if let scroll = Self.scrollViews(in: sw.contentView).max(by: { $0.documentView?.frame.height ?? 0 < $1.documentView?.frame.height ?? 0 }),
               let doc = scroll.documentView {
                scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, doc.frame.height - scroll.contentView.bounds.height)))
                scroll.reflectScrolledClipView(scroll.contentView)
                try? await Task.sleep(for: .milliseconds(500))
                write(sw.contentView?.superview ?? sw.contentView, to: "\(prefix)-settings-\(name)-bottom.png")
            }
        }
        NSApp.terminate(nil)
    }

    private static func scrollViews(in view: NSView?) -> [NSScrollView] {
        guard let view else { return [] }
        return ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap { scrollViews(in: $0) }
    }
}
