import AppKit
import ObjectiveC
import SqueakMacCore

// DESIGN.md 8.12, Esc. macOS exits full screen when an Esc reaches the window's `cancelOperation:`. Popovers, sheets, menus,
// suggestion lists and inline editors take Esc before that. What arrives is ours: step back one level (`EscapeRule`); only
// when nothing is left to close does it leave full screen. Only `cancelOperation:` is replaced; no titlebar view is touched. Ctrl-Cmd-F and the green
// button still toggle full screen.

@MainActor
enum WindowEscape {
    nonisolated(unsafe) private static var original: IMP?
    private static var installed = false

    static func install() {
        guard !installed else { return }
        installed = true
        let sel = #selector(NSResponder.cancelOperation(_:))
        let block: @convention(block) (NSWindow, Any?) -> Void = { window, sender in
            let handled = MainActor.assumeIsolated { WindowEscape.handle(window) }
            if handled { return }
            // Any other window (a popover, a panel, a sheet) keeps what it did before.
            let base = WindowEscape.original ?? class_getMethodImplementation(NSResponder.self, sel)
            if let base { unsafeBitCast(base, to: (@convention(c) (AnyObject, Selector, Any?) -> Void).self)(window, sel, sender) }
        }
        let imp = imp_implementationWithBlock(block)
        original = class_replaceMethod(NSWindow.self, sel, imp, "v@:@")
    }

    /// True when the window is the app's own (and the key is now ours, swallowed).
    private static func handle(_ window: NSWindow) -> Bool {
        let name = String(describing: type(of: window))
        guard window.styleMask.contains(.titled), !(window is NSPanel), window.sheetParent == nil, !name.contains("Popover") else { return false }
        let model = AppModel.shared
        // `Screen` is the one answer to which Pond and page are on screen; Settings and other pages are `.other`.
        let screen = model.screen
        var page = EscapeRule.Page.other
        switch screen.shows {
        case .pondPage(let p) where screen.pagePond != nil: page = p == .room ? .room : .dashboard
        case .item where screen.workspacePond != nil: page = .item
        default: break
        }
        // A card zoomed into its Duck's chat closes before Esc leaves the Room (`RoomZoom.escape` says how).
        let roomZoom = page == .room ? screen.pagePond.flatMap { PondsModel.shared.native(key: $0) }.map { PondRoomStore.shared.model(for: $0.id) } : nil
        if let roomZoom, roomZoom.zoom.isActive { page = .roomZoomed }
        // A Duck thread panel closes before anything else in the Room (`EscapeRule` puts it between the Stage and the page).
        let thread = roomZoom?.duckThread.isOpen ?? false
        // The Stage sits above every page: its drawer closes first, then the Stage, and the origin comes back (`StageState.escape`).
        let stage = model.stageOnScreen
        let step = EscapeRule.step(
            overlayOpen: window.attachedSheet != nil,
            page: page, turnRunning: false, stage: stage?.state.escapeState ?? .closed,
            fullScreen: window.styleMask.contains(.fullScreen), thread: thread)
        switch step {
        case .nothing: break
        // Nothing was left to close: only now does Esc leave full screen.
        case .leaveFullScreen: window.toggleFullScreen(nil)
        case .closeStageDrawer, .closeStage: _ = stage?.escape(app: model)
        case .leaveItem: if let pond = screen.workspacePond { model.escapeCentre(pond: pond) }
        case .toRoom, .toDashboard: if let pond = screen.pond { Navigator.shared.send(.escape, pond: pond) }
        case .unzoom: _ = roomZoom?.handleEscape(app: model)
        case .closeThread: roomZoom?.closeDuckThread()
        }
        return true
    }
}
