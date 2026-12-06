import Foundation

/// Names a Duck click for the log (`"homeCard"`, `"sidebarRow"`). A string literal, so every `from: "homeCard"` call site reads as before.
public struct DuckOpenEntry: Sendable, Equatable, ExpressibleByStringLiteral {
    public let word: String
    public init(stringLiteral value: String) { word = value }
    public init(_ word: String) { self.word = word }
}

/// How one `DuckOpener.open` ended.
public enum DuckOpenResult: Sendable, Equatable {
    /// The Duck's tab is up (a pin in its own Pond), with its full chat.
    case openedTab(pond: String)
    /// A thread with the Duck is up beside its Pond's Room.
    case openedThread(pond: String, quotePostId: String?)
    /// A chat that is not a Duck (an add-on session, Other): its plain chat page is up.
    case openedAsChatPage
    /// The Duck cannot be opened; the reason was said over the centre.
    case refused(DuckOpenRefusal)
    /// A Member's Duck in a remote pond: the caller opens its read-only tab (`MemberDuckTimeline`) for `duckId`.
    case memberReadOnly(pond: String, duckId: String)
}

/// The one port of `DuckOpener`: every fact it reads and every effect it has on the window. The app's `AppModel` is the adapter (it
/// only forwards to live state and decides nothing); tests use a fake that records the calls in order.
@MainActor
public protocol DuckOpenHost: AnyObject {
    /// Everything `DuckOpenRoute.decide` reads, from live state. Nil: the chat is not a Duck.
    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs?
    /// The plain chat page for a chat that is not a Duck.
    func showPlainChat(_ key: SessionKey)
    func rememberWorkspace(_ key: SessionKey)
    /// A Closed Duck is opened by being clicked.
    func markDuckOpen(_ key: SessionKey)
    /// The Duck's tab, in `pond`.
    func openTab(_ key: SessionKey, pond: String)
    /// The thread panel beside the Pond's Room.
    func openThread(_ target: RoomThreadTarget)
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

/// Opens a Duck: the one way a Duck is shown. It decides where the Duck is (`DuckOpenRoute`) and what the click is (`DuckOpenTarget`):
/// a click inside the Room, or Reply, opens a thread; every other click (Dashboard, sidebar, Search, notifications, deep links) opens
/// the Duck's tab. Nothing waits and nothing animates: both are state the window draws.
///
/// Interface: `open(_:from:quotePostId:)`. Invariants: a chat that is not a Duck opens as its plain chat page; a Closed Duck is brought
/// back before it opens; a refusal says why over the centre and opens nothing.
@MainActor
public final class DuckOpener {
    private let host: any DuckOpenHost

    public init(host: any DuckOpenHost) { self.host = host }

    @discardableResult
    public func open(_ key: SessionKey, from entry: DuckOpenEntry, quotePostId: String? = nil) -> DuckOpenResult {
        var origin = DuckOpenOrigin.of(entry)
        if case .reply = origin { origin = .reply(quotePostId: quotePostId) }
        return open(key, origin: origin, entry: entry)
    }

    @discardableResult
    public func open(_ key: SessionKey, origin: DuckOpenOrigin, entry: DuckOpenEntry = "") -> DuckOpenResult {
        guard let inputs = host.duckOpenInputs(for: key) else {
            host.showPlainChat(key)
            return .openedAsChatPage
        }
        let route = DuckOpenRoute.decide(inputs)
        let target = DuckOpenTarget.decide(origin: origin)
        host.log("duck open from=\(entry.word) session=\(String(inputs.sessionId.prefix(8))) route=\(Self.word(route)) target=\(Self.word(target))", error: false)
        switch route {
        case .cannot(let refusal):
            host.log("duck open refused from=\(entry.word) why=\(Self.word(refusal))", error: true)
            host.note(refusal.words)
            return .refused(refusal)
        case .memberReadOnly(let duckId):
            return .memberReadOnly(pond: inputs.duckPond ?? "", duckId: duckId)
        case .open(let pond, let setsOpen):
            host.rememberWorkspace(key)
            if setsOpen { host.markDuckOpen(key) }
            switch target {
            case .tab:
                host.openTab(key, pond: pond)
                return .openedTab(pond: pond)
            case .thread(let quote):
                host.openThread(RoomThreadTarget(pondKey: pond, sessionId: inputs.sessionId, quotePostId: quote))
                return .openedThread(pond: pond, quotePostId: quote)
            }
        }
    }

    // MARK: Log words (never names or titles)

    private static func word(_ r: DuckOpenRoute) -> String {
        switch r {
        case .open(let pond, let setsOpen): "open pond=\(pond.prefix(8)) opens=\(setsOpen)"
        case .cannot(let why): "cannot \(word(why))"
        case .memberReadOnly: "memberReadOnly"
        }
    }

    private static func word(_ t: DuckOpenTarget) -> String {
        switch t {
        case .tab: "tab"
        case .thread: "thread"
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
