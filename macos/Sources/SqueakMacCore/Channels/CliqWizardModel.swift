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
    func cliqWizardLink(pondId: String) async throws -> CliqWizardView?
    func cliqWizardUnlink(pondId: String) async throws -> CliqWizardView?
    func cliqWizardSkipPonds() async throws -> CliqWizardView?
    func cliqWizardDisconnect() async throws -> CliqWizardView?
    func cliqWizardCheck() async throws -> CliqWizardView?
}

extension DaemonClient: CliqWizardAPI {}

/// The state behind Settings › Extensions › Zoho Cliq. It decides nothing: the current step, every tick and every
/// sentence come from the daemon; this holds the last answer, which step the person is looking at, and whether an
/// action is in flight.
@MainActor @Observable
public final class CliqWizardModel {
    @ObservationIgnored private let api: CliqWizardAPI
    public private(set) var view: CliqWizardView?
    public private(set) var outdated = false
    /// Set when Squeak could not be reached for an action (the daemon's own errors arrive in `view.error`).
    public private(set) var notice: String?
    public private(set) var working = false
    /// The step the person clicked; nil follows the daemon's.
    public private(set) var picked: String?

    public var current: String { view.map { CliqWizardPage.current($0, picked: picked) } ?? "start" }

    public init(api: CliqWizardAPI) { self.api = api }

    static let unreachable = "Squeak couldn't be reached. Try again in a moment."

    public func show(_ id: String) { picked = id }

    /// Poll tick. Skipped while an action is in flight so a stale answer never overwrites its result.
    public func load() async {
        guard !working else { return }
        do {
            guard let fresh = try await api.cliqWizard() else { outdated = true; return }
            outdated = false
            adopt(fresh)
        } catch {
            // The daemon is restarting or away; the next poll tries again.
        }
    }

    public func setHost(_ host: String) async { await act { try await $0.cliqWizardHost(host) } }
    public func makeBot(uniqueName: String) async { await act { try await $0.cliqWizardBot(uniqueName: uniqueName) } }
    public func saveToken(_ token: String) async { await act { try await $0.cliqWizardToken(token) } }
    public func confirmOwner(_ yes: Bool) async { await act { try await $0.cliqWizardOwner(confirm: yes) } }
    public func link(_ pondId: String) async { await act { try await $0.cliqWizardLink(pondId: pondId) } }
    public func unlink(_ pondId: String) async { await act { try await $0.cliqWizardUnlink(pondId: pondId) } }
    public func skipPonds() async { await act { try await $0.cliqWizardSkipPonds() } }
    public func check() async { await act { try await $0.cliqWizardCheck() } }

    public func disconnect() async {
        await act { try await $0.cliqWizardDisconnect() }
        picked = nil
    }

    private func adopt(_ fresh: CliqWizardView) {
        // When the daemon moves on, follow it: a click on the rail holds only until the daemon's step changes.
        if let old = view, old.step != fresh.step { picked = nil }
        view = fresh
    }

    private func act(_ call: @Sendable (CliqWizardAPI) async throws -> CliqWizardView?) async {
        guard !working else { return }
        working = true
        notice = nil
        defer { working = false }
        do {
            guard let fresh = try await call(api) else { outdated = true; return }
            outdated = false
            adopt(fresh)
        } catch {
            notice = Self.unreachable
        }
    }
}
