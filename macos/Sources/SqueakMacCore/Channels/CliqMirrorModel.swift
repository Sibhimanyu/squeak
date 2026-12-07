import Foundation
import Observation

/// What Room in Cliq asks of the daemon. `DaemonClient` is the real one; tests give a fake. nil means the daemon
/// predates the routes.
public protocol CliqMirrorAPI: Sendable {
    func cliqMirror() async throws -> CliqMirrorView?
    func cliqMirrorCheck() async throws -> CliqMirrorView.Check?
    func cliqMirrorBind(pondId: String) async throws -> CliqMirrorOutcome?
    func cliqMirrorUnbind(pondId: String) async throws -> CliqMirrorOutcome?
}

extension DaemonClient: CliqMirrorAPI {}

/// The state behind Settings › Extensions › Zoho Cliq › Room in Cliq. It decides nothing: the view, the steps' ticks
/// and every sentence come from the daemon; this holds the last answer and which button is busy.
@MainActor @Observable
public final class CliqMirrorModel {
    @ObservationIgnored private let api: CliqMirrorAPI
    public private(set) var view: CliqMirrorView?
    public private(set) var outdated = false
    /// The last thing a button did, in the daemon's words (or ours when Squeak could not be reached).
    public private(set) var notice: String?
    public private(set) var checking = false
    /// The Pond being linked or unlinked: its row shows progress.
    public private(set) var working: String?

    public var page: CliqMirrorPage { CliqMirrorPage.page(view, outdated: outdated) }

    public init(api: CliqMirrorAPI) { self.api = api }

    static let unreachable = "Squeak couldn't be reached. Try again in a moment."

    public func load() async {
        do {
            guard let fresh = try await api.cliqMirror() else { outdated = true; return }
            outdated = false
            view = fresh
        } catch {
            // The daemon is restarting or away; the next poll tries again.
        }
    }

    public func check() async {
        guard !checking else { return }
        checking = true
        notice = nil
        defer { checking = false }
        do {
            guard try await api.cliqMirrorCheck() != nil else { outdated = true; return }
            await load()
        } catch {
            notice = Self.unreachable
        }
    }

    public func link(_ pondId: String) async {
        guard working == nil else { return }
        working = pondId
        notice = nil
        defer { working = nil }
        do {
            guard let outcome = try await api.cliqMirrorBind(pondId: pondId) else { outdated = true; return }
            notice = outcome.text
            await load()
        } catch {
            notice = Self.unreachable
        }
    }

    public func unlink(_ pondId: String) async {
        guard working == nil else { return }
        working = pondId
        notice = nil
        defer { working = nil }
        do {
            guard let outcome = try await api.cliqMirrorUnbind(pondId: pondId) else { outdated = true; return }
            notice = outcome.text
            await load()
        } catch {
            notice = Self.unreachable
        }
    }
}
