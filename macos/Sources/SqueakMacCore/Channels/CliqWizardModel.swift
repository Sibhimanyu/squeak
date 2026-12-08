import Foundation
import Observation

/// What the Cliq setup wizard asks of the daemon. `DaemonClient` is the real one; tests give a fake. nil means the
/// daemon predates the routes (404 or 503).
public protocol CliqWizardAPI: Sendable {
    func cliqWizard() async throws -> CliqWizardView?
    func cliqWizardHost(_ host: String) async throws -> CliqWizardView?
    func cliqWizardBot(uniqueName: String) async throws -> CliqWizardView?
    func cliqWizardToken(_ token: String) async throws -> CliqWizardView?
    func cliqWizardOwner(confirm: Bool) async throws -> CliqWizardView?
    func cliqWizardStart() async throws -> CliqWizardView?
    func cliqWizardBotSettings(done: Bool) async throws -> CliqWizardView?
    func cliqWizardConnectionLater() async throws -> CliqWizardView?
    func cliqWizardDisconnect() async throws -> CliqWizardView?
    func cliqWizardCheck() async throws -> CliqWizardView?
}

extension DaemonClient: CliqWizardAPI {}

/// The state behind Settings › Extensions › Zoho Cliq. It decides nothing: the current step, every tick and every
/// sentence come from the daemon; this holds the last answer, where the person is looking, and whether an action is
/// in flight. Back and Continue move the person here; the daemon's step is the furthest they may go.
@MainActor @Observable
public final class CliqWizardModel {
    @ObservationIgnored private let api: CliqWizardAPI
    public private(set) var view: CliqWizardView?
    public private(set) var outdated = false
    /// Set when Squeak could not be reached for an action (the daemon's own errors arrive in `view.error`).
    public private(set) var notice: String?
    public private(set) var working = false
    /// Where the person went; nil follows the daemon's step (until they press Continue or Back).
    public private(set) var local: CliqWizardPosition?

    public var position: CliqWizardPosition {
        guard let view else { return CliqWizardPosition(step: "welcome") }
        return local.map { CliqWizardPage.clamped($0, in: view) } ?? CliqWizardPage.start(view)
    }

    public init(api: CliqWizardAPI) { self.api = api }

    static let unreachable = "Squeak couldn't be reached. Try again in a moment."

    /// Poll tick. Skipped while an action is in flight so a stale answer never overwrites its result.
    public func load() async {
        guard !working else { return }
        do {
            guard let fresh = try await api.cliqWizard() else { outdated = true; return }
            outdated = false
            view = fresh
            // The first answer opens the page where the daemon says; after that the person's own place holds.
            if local == nil { local = CliqWizardPage.start(fresh) }
        } catch {
            // The daemon is restarting or away; the next poll tries again.
        }
    }

    public func advance() {
        guard let view, let next = CliqWizardPage.next(position, in: view) else { return }
        local = next
    }

    public func back() {
        guard let view, let previous = CliqWizardPage.previous(position, in: view) else { return }
        local = previous
    }

    /// Back to the first step the daemon has not done (the setup run again starts at Welcome).
    public func restart() { local = CliqWizardPosition(step: "welcome") }

    // Each action answers the new view; `then` runs only when it went through with no error to show.
    public func start() async -> Bool { await act { try await $0.cliqWizardStart() } }
    public func setHost(_ host: String) async -> Bool { await act { try await $0.cliqWizardHost(host) } }
    public func makeBot(uniqueName: String) async -> Bool { await act { try await $0.cliqWizardBot(uniqueName: uniqueName) } }
    public func botSettingsDone() async -> Bool { await act { try await $0.cliqWizardBotSettings(done: true) } }
    public func saveToken(_ token: String) async -> Bool { await act { try await $0.cliqWizardToken(token) } }
    public func connectionLater() async -> Bool { await act { try await $0.cliqWizardConnectionLater() } }
    public func confirmOwner(_ yes: Bool) async -> Bool { await act { try await $0.cliqWizardOwner(confirm: yes) } }
    public func check() async { _ = await act { try await $0.cliqWizardCheck() } }

    /// The action, then one Continue forward when it went through.
    public func proceed(_ action: () async -> Bool) async {
        if await action() { advance() }
    }

    public func disconnect() async {
        _ = await act { try await $0.cliqWizardDisconnect() }
        local = nil
    }

    /// True when the daemon answered with no error and Squeak was reachable.
    private func act(_ call: @Sendable (CliqWizardAPI) async throws -> CliqWizardView?) async -> Bool {
        guard !working else { return false }
        working = true
        notice = nil
        defer { working = false }
        do {
            guard let fresh = try await call(api) else { outdated = true; return false }
            outdated = false
            view = fresh
            if local == nil { local = CliqWizardPage.start(fresh) }
            return fresh.error == nil
        } catch {
            notice = Self.unreachable
            return false
        }
    }
}
