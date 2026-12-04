import AppKit
import ApplicationServices
import SqueakMacCore

/// What the Quick message panel may offer to look at (27.9): the front app's selected text and window, read through the
/// Accessibility API only when this Mac has already allowed it (never prompting), and a screenshot the person frames
/// themselves with the system's own capture. It only reads and offers; `QuickContextOffers` (Core) decides the chips and
/// nothing is attached until the person clicks one.
enum QuickContextProbe {
    /// The app in front when the panel opens, read at once (a moment later it may be Squeak itself).
    struct Front: Sendable {
        var pid: pid_t
        var name: String?
    }

    @MainActor static func front() -> Front? {
        guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
        return Front(pid: app.processIdentifier, name: app.localizedName)
    }

    /// Reads the front app's selection, window title and page address. Without the Accessibility permission only the app's name
    /// is known, and with it a short timeout keeps a hung app from holding the panel back.
    static func seen(_ front: Front?) async -> QuickContextOffers.Seen {
        guard let front else { return QuickContextOffers.Seen() }
        let own = front.pid == ProcessInfo.processInfo.processIdentifier
        if own { return QuickContextOffers.Seen(appName: front.name, isOwnApp: true) }
        return await Task.detached(priority: .userInitiated) { () -> QuickContextOffers.Seen in
            var seen = QuickContextOffers.Seen(appName: front.name)
            guard AXIsProcessTrusted() else { return seen }
            let app = AXUIElementCreateApplication(front.pid)
            AXUIElementSetMessagingTimeout(app, 0.25)
            if let focused = element(app, kAXFocusedUIElementAttribute) {
                seen.selectedText = string(focused, kAXSelectedTextAttribute)
            }
            if let window = element(app, kAXFocusedWindowAttribute) {
                seen.windowTitle = string(window, kAXTitleAttribute)
                // Browsers and document apps name the page or file in the window's document attribute.
                seen.url = string(window, kAXDocumentAttribute)
            }
            return seen
        }.value
    }

    private static func element(_ parent: AXUIElement, _ attribute: String) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(parent, attribute as CFString, &value) == .success, let value,
              CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    private static func string(_ element: AXUIElement, _ attribute: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
        return value as? String
    }

    /// The system's own region capture (`screencapture -i`): the person drags the area, Esc cancels. Nil when cancelled or it
    /// could not be read. The picture goes to a private temporary file that is deleted at once.
    static func screenshot() async -> Data? {
        await Task.detached(priority: .userInitiated) { () -> Data? in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("squeak-quick-\(UUID().uuidString).png")
            defer { try? FileManager.default.removeItem(at: file) }
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            task.arguments = ["-i", "-x", file.path]
            do { try task.run() } catch { return nil }
            task.waitUntilExit()
            return try? Data(contentsOf: file)
        }.value
    }
}
