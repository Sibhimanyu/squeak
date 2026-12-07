import Foundation

/// Where a screen report goes. `NativeHostClient` is the production adapter; a fake is the test one.
public protocol AttentionScreenPort: Sendable {
    /// Replaces what this connection shows (the full list; empty = nothing on screen) and answers the views of the scopes named.
    func putScreen(conn: String, shown: [AttentionShown]) async throws -> [AttentionScope: AttentionView]
}

extension NativeHostClient: AttentionScreenPort {
    public func putScreen(conn: String, shown: [AttentionShown]) async throws -> [AttentionScope: AttentionView] {
        let body: NativeJSON = .object(["shown": .array(shown.map(\.wire))])
        let data = try await call("PUT", "/native/attention/screen", body: body, timeout: 10, headers: [AttentionConnection.header: conn])
        return AttentionScreenReply.decode(data)
    }

    /// `POST /native/attention/unread {scope}`: the daemon moves `readUpTo` back before the newest counted item and answers the view.
    public func markUnread(scope: AttentionScope) async throws -> [AttentionScope: AttentionView] {
        let data = try await call("POST", "/native/attention/unread", body: .object(["scope": .string(scope.description)]), timeout: 10)
        return AttentionScreenReply.decode(data)
    }
}

/// Tells the daemon what is on screen: the one place the Mac reports reading. A scope appears (`appear`), its scroll settles
/// (`settle`) or it leaves (`disappear`); each change replaces the shown list and is sent once, 100 ms after the last change, so a
/// scroll sends once when it stops, not on every row. Nothing here decides what is read: the daemon moves `readUpTo` and answers
/// with the views, which go to `onViews` (the `AttentionStore`).
///
/// A report that could not be sent stays pending and goes with the next change (the daemon forgets this connection when its stream
/// closes, and the next report re-states what is shown).
@MainActor
public final class ScreenReporter {
    public static let debounce: Duration = .milliseconds(100)

    private let port: any AttentionScreenPort
    private let clock: any BrokerClock
    private let conn: String
    private let delay: Duration
    private let onViews: @MainActor ([AttentionScope: AttentionView]) -> Void

    private var shown: [AttentionScope: AttentionShown] = [:]
    /// The order scopes appeared in, so the list sent is stable.
    private var order: [AttentionScope] = []
    private var lastSent: [AttentionShown]?
    private var pending: Task<Void, Never>?
    private var sending = false
    private var dirty = false

    /// How many reports have been sent (tests read it).
    public private(set) var sentCount = 0

    public init(
        port: any AttentionScreenPort, clock: any BrokerClock = SystemBrokerClock(), conn: String = AttentionConnection.id,
        debounce: Duration = ScreenReporter.debounce, onViews: @escaping @MainActor ([AttentionScope: AttentionView]) -> Void = { _ in }
    ) {
        self.port = port; self.clock = clock; self.conn = conn; self.delay = debounce; self.onViews = onViews
    }

    /// The scopes on screen now, in the order they appeared.
    public var current: [AttentionShown] { order.compactMap { shown[$0] } }

    /// A scope came on screen.
    public func appear(_ scope: AttentionScope, through: Int, atBottom: Bool) { set(scope, through: through, atBottom: atBottom) }

    /// A scope's scroll settled (or its newest seq grew): the same entry again, with the new position.
    public func settle(_ scope: AttentionScope, through: Int, atBottom: Bool) { set(scope, through: through, atBottom: atBottom) }

    /// A scope left the screen.
    public func disappear(_ scope: AttentionScope) {
        guard shown.removeValue(forKey: scope) != nil else { return }
        order.removeAll { $0 == scope }
        schedule()
    }

    /// Nothing is on screen (the window closed or the app went to the background).
    public func clear() {
        guard !shown.isEmpty else { return }
        shown = [:]; order = []
        schedule()
    }

    /// Sends what is pending now instead of after the wait (the app is about to quit or sleep).
    public func flush() async {
        pending?.cancel(); pending = nil
        await send()
    }

    private func set(_ scope: AttentionScope, through: Int, atBottom: Bool) {
        let entry = AttentionShown(scope: scope, through: max(0, through), atBottom: atBottom)
        if shown[scope] == entry { return }
        if shown[scope] == nil { order.append(scope) }
        shown[scope] = entry
        schedule()
    }

    private func schedule() {
        dirty = true
        pending?.cancel()
        let clock = self.clock, delay = self.delay
        pending = Task { [weak self] in
            do { try await clock.sleep(for: delay) } catch { return }
            await self?.send()
        }
    }

    private func send() async {
        guard dirty else { return }
        if sending { return }
        sending = true
        defer { sending = false }
        while dirty {
            dirty = false
            let list = current
            if list == lastSent { continue }
            do {
                let views = try await port.putScreen(conn: conn, shown: list)
                lastSent = list
                sentCount += 1
                onViews(views)
            } catch {
                // Keep it pending: the next change sends the whole list again.
                dirty = false
                lastSent = nil
                return
            }
        }
    }
}
