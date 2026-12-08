import Foundation
import Observation

/// `GET /control/cliq/links`: Settings › Account › Linked accounts. The Cliq users linked to the signed-in person's Squeak
/// account, how each was verified and what happened to them. Every sentence is the daemon's; this only decodes and draws.
public struct CliqLinkedAccounts: Decodable, Sendable, Equatable {
    public struct Row: Decodable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        /// "Zoho organisation 60001, in".
        public var `where`: String
        /// How it was verified, in words.
        public var how: String
        /// ISO time it was linked.
        public var at: String
        public init(id: String, name: String, where place: String, how: String, at: String) {
            self.id = id; self.name = name; self.where = place; self.how = how; self.at = at
        }
        enum CodingKeys: String, CodingKey { case id, name, `where`, how, at }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            name = c.lenient(String.self, .name) ?? ""
            `where` = c.lenient(String.self, .where) ?? ""
            how = c.lenient(String.self, .how) ?? ""
            at = c.lenient(String.self, .at) ?? ""
        }
    }

    public struct Event: Decodable, Sendable, Equatable, Identifiable {
        public var at: String
        public var text: String
        public var id: String { "\(at)\(text)" }
        public init(at: String, text: String) { self.at = at; self.text = text }
        enum CodingKeys: String, CodingKey { case at, text }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            at = c.lenient(String.self, .at) ?? ""
            text = c.lenient(String.self, .text) ?? ""
        }
    }

    /// An ISO time the daemon sent (with or without fractional seconds) as "Dec 8, 2026 at 3:40 PM"; the words as they came when unreadable.
    public static func when(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        guard let date = f.date(from: iso) ?? plain.date(from: iso) else { return iso }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    /// False when Cliq is not set up two-way on this Mac: nothing to show.
    public var enabled: Bool
    /// Newest first, as the daemon sent them.
    public var links: [Row]
    public var history: [Event]
    public var note: String?

    public init(enabled: Bool = false, links: [Row] = [], history: [Event] = [], note: String? = nil) {
        self.enabled = enabled; self.links = links; self.history = history; self.note = note
    }

    enum CodingKeys: String, CodingKey { case enabled, links, history, note }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = c.lenient(Bool.self, .enabled) ?? false
        links = c.lenient([Row].self, .links) ?? []
        history = c.lenient([Event].self, .history) ?? []
        note = c.lenient(String.self, .note)
    }
}

/// What Linked accounts asks of the daemon. nil means the daemon predates the routes.
public protocol CliqLinksAPI: Sendable {
    func cliqLinkedAccounts() async throws -> CliqLinkedAccounts?
    func cliqUnlink(id: String) async throws -> CliqMirrorOutcome?
}

extension DaemonClient: CliqLinksAPI {}

/// The state behind Linked accounts. It decides nothing: it holds the daemon's last answer and which row is being unlinked.
@MainActor @Observable
public final class CliqLinkedAccountsModel {
    @ObservationIgnored private let api: CliqLinksAPI
    public private(set) var view: CliqLinkedAccounts?
    public private(set) var notice: String?
    public private(set) var working: String?

    /// True when there is something to draw: Cliq is two-way here, and the daemon knows the routes.
    public var visible: Bool { view?.enabled == true }

    public init(api: CliqLinksAPI) { self.api = api }

    static let unreachable = "Squeak couldn't be reached. Try again in a moment."

    public func load() async {
        do { view = try await api.cliqLinkedAccounts() } catch { /* the next visit asks again */ }
    }

    public func unlink(_ id: String) async {
        guard working == nil else { return }
        working = id
        notice = nil
        defer { working = nil }
        do {
            guard let outcome = try await api.cliqUnlink(id: id) else { return }
            if !outcome.ok { notice = outcome.text }
            await load()
        } catch {
            notice = Self.unreachable
        }
    }
}
