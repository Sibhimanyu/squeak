import Foundation

/// Names a Duck click for the log (`"homeCard"`, `"sidebarRow"`). A string literal, so every `from: "homeCard"` call site reads as before.
public struct DuckOpenEntry: Sendable, Equatable, ExpressibleByStringLiteral {
    public let word: String
    public init(stringLiteral value: String) { word = value }
    public init(_ word: String) { self.word = word }
}

/// How one `DuckOpener.open` ended.
public enum DuckOpenResult: Sendable, Equatable {
    /// The Duck's chat is zoomed in its own Pond's Room (also when it already was).
    case zoomed(pond: String)
    /// A chat that is not a Duck (an add-on session, Other): its plain chat page is up, nothing zoomed.
    case openedAsChatPage
    /// The Duck cannot zoom; the reason was said over the centre.
    case refused(DuckOpenRefusal)
    /// A Member's Duck in a remote pond: nothing zoomed here; the caller opens the read-only zoom (`MemberDuckTimeline`) for `duckId`.
    case memberReadOnly(pond: String, duckId: String)
    /// The Pond's page never mounted in time: a note says so, nothing zoomed.
    case pageNeverMounted
    /// A later click began while this one waited for the page; that click owns the window now.
    case superseded
}

/// What the Room zoom is doing in one Pond, as a value.
public struct DuckZoomState: Sendable, Equatable {
    public var isActive: Bool
    public var sessionKey: SessionKey?
    public var phase: RoomZoom.Phase
    public init(isActive: Bool, sessionKey: SessionKey?, phase: RoomZoom.Phase) {
        self.isActive = isActive; self.sessionKey = sessionKey; self.phase = phase
    }
}

/// The one port of `DuckOpener`: every fact it reads and every effect it has on the window. The app's `AppModel` is the adapter (it
/// only forwards to live state and decides nothing); tests use a fake that records the calls in order.
@MainActor
public protocol DuckOpenHost: AnyObject {
    /// Everything `DuckOpenRoute.decide` reads, from live state (called again after the page mounts, so never cached). Nil: the chat is
    /// not a Duck.
    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs?
    /// The plain chat page for a chat that is not a Duck.
    func showPlainChat(_ key: SessionKey)
    func rememberWorkspace(_ key: SessionKey)
    /// A Closed Duck is opened by being clicked.
    func markDuckOpen(_ key: SessionKey)
    /// Goes to the Pond's page with the Room selected (leaves a tab's item or a Duck chat over it).
    func showRoom(of pond: String)
    /// Nil: the Pond has no native project here.
    func zoomState(pond: String) -> DuckZoomState?
    /// The zoom leaves at once, no animation.
    func dismissZoom(pond: String)
    func zoomIn(pond: String, target: RoomZoom.Target, key: SessionKey, sessionId: String) -> RoomZoom.Outcome
    /// The short line over the centre.
    func note(_ words: String)
    func log(_ line: String, error: Bool)
}

/// Which Ponds' Room pages are on screen. The page feeds it (`markMounted` when it appears, `markUnmounted` when it leaves); a waiter
/// is released the moment its page is up, or after `timeout` through the injected clock. Level-triggered: a page that mounted before
/// anyone waited is already up, so there is no lost wakeup.
@MainActor
public final class MountLatch {
    private struct Waiter { let id: UUID; let cont: CheckedContinuation<Bool, Never>; let timer: Task<Void, Never> }

    private let clock: any BrokerClock
    private var mounted: Set<String> = []
    private var waiters: [String: [Waiter]] = [:]

    public init(clock: any BrokerClock = SystemBrokerClock()) { self.clock = clock }

    public func markMounted(_ pond: String) {
        mounted.insert(pond)
        for w in waiters.removeValue(forKey: pond) ?? [] { w.timer.cancel(); w.cont.resume(returning: true) }
    }

    public func markUnmounted(_ pond: String) { mounted.remove(pond) }

    public func isMounted(_ pond: String) -> Bool { mounted.contains(pond) }

    /// True once the Pond's page is up; false if `timeout` passes first.
    public func mounted(pond: String, timeout: Duration) async -> Bool {
        if mounted.contains(pond) { return true }
        let id = UUID()
        return await withCheckedContinuation { cont in
            let timer = Task { @MainActor [weak self, clock] in
                do { try await clock.sleep(for: timeout) } catch { return }
                self?.expire(id, pond: pond)
            }
            waiters[pond, default: []].append(Waiter(id: id, cont: cont, timer: timer))
        }
    }

    private func expire(_ id: UUID, pond: String) {
        guard var list = waiters[pond], let i = list.firstIndex(where: { $0.id == id }) else { return }
        let w = list.remove(at: i)
        waiters[pond] = list.isEmpty ? nil : list
        w.cont.resume(returning: false)
    }
}

/// Opens a Duck: the one way a Duck is shown, zoomed in its OWN Pond's Room, from any click on any page. Decides (`DuckOpenRoute`),
/// goes to the Pond if it must, waits for the page to mount, decides again from live state (cards may have arrived), and zooms.
///
/// Interface: `open(_:from:)`. Invariants: the route is decided before and after the mount wait; the same Duck already zoomed and staying
/// is a no-op; another Duck zoomed (or this one closing) leaves before the new zoom; a later click supersedes one still waiting (last
/// click wins); a Pond page that never mounts says so and zooms nothing; a chat that is not a Duck opens as its plain chat page.
@MainActor
public final class DuckOpener {
    public static let defaultMountTimeout: Duration = .seconds(2)

    private let host: any DuckOpenHost
    private let mounts: MountLatch
    private let mountTimeout: Duration
    private var generation = 0

    public init(host: any DuckOpenHost, mounts: MountLatch, mountTimeout: Duration = DuckOpener.defaultMountTimeout) {
        self.host = host; self.mounts = mounts; self.mountTimeout = mountTimeout
    }

    private enum Step { case done(DuckOpenResult), waitForPage(pond: String, name: String) }

    /// The click. Everything that needs no wait happens before this returns (a refusal, a Room already on screen); the Task finishes when
    /// the sequence does. Callers ignore it; tests await it.
    @discardableResult
    public func open(_ key: SessionKey, from entry: DuckOpenEntry) -> Task<DuckOpenResult, Never> {
        generation += 1
        let mine = generation
        PerfSignpost.begin(.duckOpen)
        switch begin(key, entry: entry) {
        case .done(let result):
            // Only a zoom paints a chat afterwards (its first row ends the interval); every other result ends it here.
            if case .zoomed = result {} else { PerfSignpost.end(.duckOpen) }
            return Task { result }
        case .waitForPage(let pond, let name):
            return Task { @MainActor [self] in await finish(key, pond: pond, name: name, entry: entry, generation: mine) }
        }
    }

    private func begin(_ key: SessionKey, entry: DuckOpenEntry) -> Step {
        guard let inputs = host.duckOpenInputs(for: key) else {
            host.showPlainChat(key)
            return .done(.openedAsChatPage)
        }
        let route = DuckOpenRoute.decide(inputs)
        host.log("duck open from=\(entry.word) session=\(Self.short(inputs)) route=\(Self.word(route))", error: false)
        switch route {
        case .cannot(let refusal):
            host.log("duck open refused from=\(entry.word) session=\(Self.short(inputs)) why=\(Self.word(refusal))", error: true)
            host.note(refusal.words)
            return .done(.refused(refusal))
        case .memberReadOnly(let duckId):
            return .done(.memberReadOnly(pond: inputs.duckPond ?? "", duckId: duckId))
        case .zoom(let pond, _, let navigate, let setsOpen):
            host.rememberWorkspace(key)
            if setsOpen { host.markDuckOpen(key) }
            guard navigate else { return .done(zoomNow(key, pond: pond, entry: entry)) }
            // The zoom of the Room that was on screen belongs to that page: it leaves at once.
            if let shown = inputs.shownPond, shown != pond { host.dismissZoom(pond: shown) }
            host.showRoom(of: pond)
            return .waitForPage(pond: pond, name: inputs.duckName)
        }
    }

    private func finish(_ key: SessionKey, pond: String, name: String, entry: DuckOpenEntry, generation mine: Int) async -> DuckOpenResult {
        let up = await mounts.mounted(pond: pond, timeout: mountTimeout)
        guard mine == generation else { return .superseded }
        guard up else {
            PerfSignpost.end(.duckOpen)
            host.log("duck open page never mounted from=\(entry.word) pond=\(pond.prefix(8))", error: true)
            host.note("\(name) couldn\u{2019}t be opened.")
            return .pageNeverMounted
        }
        return zoomNow(key, pond: pond, entry: entry)
    }

    /// The zoom itself, decided again from live state: the cards may have arrived while the page mounted.
    private func zoomNow(_ key: SessionKey, pond: String, entry: DuckOpenEntry) -> DuckOpenResult {
        guard let inputs = host.duckOpenInputs(for: key) else {
            host.log("duck open lost its route from=\(entry.word)", error: true)
            host.note("This chat couldn\u{2019}t be opened.")
            return .refused(.notOnThisMac(name: ""))
        }
        guard case .zoom(_, let target, _, _) = DuckOpenRoute.decide(inputs), let state = host.zoomState(pond: pond) else {
            host.log("duck open lost its route from=\(entry.word) session=\(Self.short(inputs))", error: true)
            if case .cannot(let refusal) = DuckOpenRoute.decide(inputs) {
                host.note(refusal.words)
                return .refused(refusal)
            }
            host.note("\(inputs.duckName) couldn\u{2019}t be opened.")
            return .refused(.notOnThisMac(name: inputs.duckName))
        }
        if state.isActive {
            // Already zoomed on this Duck and staying: nothing to do. Another Duck, or this one closing: it leaves at once and this opens.
            if state.sessionKey == key, state.phase != .zoomingOut { PerfSignpost.end(.duckOpen); return .zoomed(pond: pond) }
            host.dismissZoom(pond: pond)
        }
        switch host.zoomIn(pond: pond, target: target, key: key, sessionId: inputs.sessionId) {
        case .openChat:
            PerfSignpost.end(.duckOpen)
            host.log("duck open could not zoom from=\(entry.word) session=\(Self.short(inputs))", error: true)
            let refusal = DuckOpenRefusal.notOnThisMac(name: inputs.duckName)
            host.note(refusal.words)
            return .refused(refusal)
        default:
            PerfSignpost.lap(.duckOpen, "zoomStarted")
            return .zoomed(pond: pond)
        }
    }

    // MARK: Log words (never names or titles)

    private static func short(_ i: DuckOpenInputs) -> String { String(i.sessionId.prefix(8)) }

    private static func word(_ r: DuckOpenRoute) -> String {
        switch r {
        case .zoom(let pond, let target, let navigate, let setsOpen):
            let t: String
            switch target { case .card: t = "card"; case .session: t = "session" }
            return "zoom pond=\(pond.prefix(8)) target=\(t) navigate=\(navigate) opens=\(setsOpen)"
        case .cannot(let why): return "cannot \(word(why))"
        case .memberReadOnly: return "memberReadOnly"
        }
    }

    private static func word(_ r: DuckOpenRefusal) -> String {
        switch r {
        case .notOnThisMac: "notOnThisMac"
        case .ownerMacOnly: "ownerMacOnly"
        case .noPond: "noPond"
        }
    }
}
