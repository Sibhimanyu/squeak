import AppKit
import CoreGraphics
import SqueakMacCore

/// The quick-send popup's "Attach screen": nothing is taken until the button is pressed. Without Shift it captures the window behind the popup
/// (the front app's biggest on-screen window, or the whole display when that app has none or is Squeak itself); with Shift the person
/// drags an area with the system's own region capture (Esc cancels). The picture goes to a private temporary file that is deleted at once.
/// Everything that decides what happened is `QuickSendCaptureResult` (Core, tested); this only asks macOS.
enum QuickScreenCapture {
    /// The app in front when the popup opens, read at once (a moment later it may be Squeak itself).
    struct Front: Sendable {
        var pid: pid_t
        var name: String?
    }

    @MainActor static func front() -> Front? {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
        return Front(pid: app.processIdentifier, name: app.localizedName)
    }

    /// Screen Recording: asked once (the system sheet), then only read. Never prompts again when it was refused.
    static func allowed() -> Bool {
        if CGPreflightScreenCaptureAccess() { return true }
        _ = CGRequestScreenCaptureAccess()
        return CGPreflightScreenCaptureAccess()
    }

    /// The window to take: the front app's largest normal window that is on screen.
    private static func windowID(of front: Front?) -> CGWindowID? {
        guard let front, let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        var best: (id: CGWindowID, area: CGFloat)?
        for w in list {
            guard (w[kCGWindowOwnerPID as String] as? Int32) == front.pid, (w[kCGWindowLayer as String] as? Int) == 0,
                  let id = w[kCGWindowNumber as String] as? CGWindowID,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat], let width = b["Width"], let height = b["Height"], width > 40, height > 40 else { continue }
            if best == nil || width * height > best!.area { best = (id, width * height) }
        }
        return best?.id
    }

    /// Takes the picture. `region`: the person drags the area (Shift held). Run with the popup hidden for a region or a whole-display grab.
    static func capture(front: Front?, region: Bool) async -> QuickSendCaptureResult {
        let ok = allowed()
        guard ok else { return QuickSendCaptureResult.from(allowed: false, png: nil, region: region, sourceApp: nil) }
        let window = region ? nil : windowID(of: front)
        let data = await Task.detached(priority: .userInitiated) { () -> Data? in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("squeak-quick-\(UUID().uuidString).png")
            defer { try? FileManager.default.removeItem(at: file) }
            var args = ["-x", "-t", "png"]
            if region { args.append("-i") } else if let window { args += ["-l", String(window)] }
            args.append(file.path)
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            task.arguments = args
            do { try task.run() } catch { return nil }
            task.waitUntilExit()
            return try? Data(contentsOf: file)
        }.value
        return QuickSendCaptureResult.from(allowed: true, png: data, region: region, sourceApp: front?.name)
    }
}
