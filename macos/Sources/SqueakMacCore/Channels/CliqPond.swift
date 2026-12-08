import Foundation
import Observation

/// `GET /control/cliq/pond?pondId=` and every action under `/control/cliq/pond/`: one Pond's Cliq controls as the daemon sees
/// them, for the rail's Cliq popout (and its expanded tab). Decoding is lenient like the other Cliq views. The Mac draws
/// these fields; every row, tick and sentence is the daemon's.
public struct CliqPondView: Decodable, Sendable, Equatable {
    public struct Person: Decodable, Sendable, Equatable, Identifiable {
        public var name: String
        /// "linked" (a Squeak account linked to this Cliq user) or "cliq" (only seen in Cliq).
        public var via: String
        public var id: String { name + "\u{1F}" + via }
        public init(name: String, via: String) { self.name = name; self.via = via }
        enum CodingKeys: String, CodingKey { case name, via }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(String.self, .name) ?? ""
            via = c.lenient(String.self, .via) ?? "cliq"
        }
    }

    public struct Row: Decodable, Sendable, Equatable, Identifiable {
        public var id: String
        public var label: String
        public var ok: Bool
        public var fix: String?
        /// The daemon can fix this row itself (`POST /control/cliq/pond/repair`): the screen shows a Fix button.
        public var repair: Bool
        public init(id: String, label: String, ok: Bool, fix: String? = nil, repair: Bool = false) {
            self.id = id; self.label = label; self.ok = ok; self.fix = fix; self.repair = repair
        }
        enum CodingKeys: String, CodingKey { case id, label, ok, fix, repair }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            label = c.lenient(String.self, .label) ?? ""
            ok = c.lenient(Bool.self, .ok) ?? false
            fix = c.lenient(String.self, .fix)
            repair = c.lenient(Bool.self, .repair) ?? false
        }
    }

    public var pondId: String
    public var setupDone: Bool
    public var linked: Bool
    public var paused: Bool
    public var channelName: String?
    /// The channel as people read it in Cliq ("Squeak StuTalk"); `channelName` is Cliq's unique name, which may carry a letter Cliq added.
    public var channelTitle: String?
    public var openUrl: String?
    public var botInChannel: Bool
    public var threadsOn: Bool?
    public var lastSyncAt: Date?
    public var waitingToSend: Int
    public var people: [Person]
    public var status: [Row]
    public var error: String?

    public init(
        pondId: String = "", setupDone: Bool = false, linked: Bool = false, paused: Bool = false, channelName: String? = nil,
        channelTitle: String? = nil, openUrl: String? = nil, botInChannel: Bool = false, threadsOn: Bool? = nil, lastSyncAt: Date? = nil, waitingToSend: Int = 0,
        people: [Person] = [], status: [Row] = [], error: String? = nil
    ) {
        self.pondId = pondId; self.setupDone = setupDone; self.linked = linked; self.paused = paused; self.channelName = channelName; self.channelTitle = channelTitle
        self.openUrl = openUrl; self.botInChannel = botInChannel; self.threadsOn = threadsOn; self.lastSyncAt = lastSyncAt
        self.waitingToSend = waitingToSend; self.people = people; self.status = status; self.error = error
    }

    enum CodingKeys: String, CodingKey {
        case pondId, setupDone, linked, paused, channelName, channelTitle, openUrl, botInChannel, threadsOn, lastSyncAt, waitingToSend, people, status, error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pondId = c.lenient(String.self, .pondId) ?? ""
        setupDone = c.lenient(Bool.self, .setupDone) ?? false
        linked = c.lenient(Bool.self, .linked) ?? false
        paused = c.lenient(Bool.self, .paused) ?? false
        channelName = c.lenient(String.self, .channelName)
        channelTitle = c.lenient(String.self, .channelTitle)
        openUrl = c.lenient(String.self, .openUrl)
        botInChannel = c.lenient(Bool.self, .botInChannel) ?? false
        threadsOn = c.lenient(Bool.self, .threadsOn)
        lastSyncAt = c.lenient(String.self, .lastSyncAt).flatMap(DaemonDate.parse)
        waitingToSend = c.lenient(Int.self, .waitingToSend) ?? 0
        people = (c.lenient([Failable<Person>].self, .people) ?? []).compactMap(\.value)
        status = (c.lenient([Failable<Row>].self, .status) ?? []).compactMap(\.value)
        error = c.lenient(String.self, .error)
    }
}

/// What the Cliq popout asks of the daemon. nil means the daemon predates the routes (404 or 503).
public protocol CliqPondAPI: Sendable {
    func cliqPond(pondId: String) async throws -> CliqPondView?
    func cliqPondLink(pondId: String) async throws -> CliqPondView?
    func cliqPondPause(pondId: String, paused: Bool) async throws -> CliqPondView?
    func cliqPondUnlink(pondId: String) async throws -> CliqPondView?
    func cliqPondRepair(pondId: String) async throws -> CliqPondView?
}

extension DaemonClient: CliqPondAPI {}

/// Which of the popout's three screens the view calls for. The daemon's `setupDone` and `linked` decide; nothing is guessed here.
public enum CliqPondScreen: Equatable, Sendable {
    case setupNeeded, notLinked, linked

    public init(_ view: CliqPondView) {
        self = !view.setupDone ? .setupNeeded : (view.linked ? .linked : .notLinked)
    }
}

/// The popout's fixed words (DESIGN.md tone: plain and short). Every changing sentence comes from the daemon.
public enum CliqPondWords {
    public static let setupNeeded = "Cliq isn't set up yet"
    public static let finishSetup = "Finish setup"
    public static let notLinkedTitle = "Bring this Pond's Room into Cliq"
    public static func notLinkedBody(pond: String) -> String {
        let name = pond.isEmpty ? "this Pond" : pond
        return "Squeak makes a private channel named \u{201C}Squeak \(name)\u{201D} in Cliq and the bot joins it, with threads on. The Room shows up there, Ducks and people both."
    }
    public static let bringIn = "Bring into Cliq"
    public static let working = "Bringing it in\u{2026}"
    public static let openInCliq = "Open in Cliq"
    public static let pause = "Pause mirroring"
    public static let pausedNote = "Paused. Nothing new goes to Cliq until you turn this back on."
    public static let remove = "Remove from Cliq"
    public static let removeTitle = "Stop mirroring this Pond?"
    public static let removeBody = "The channel stays in Cliq; delete it there if you no longer want it. You can bring the Pond back any time."
    public static let removeConfirm = "Stop mirroring"
    public static let fix = "Fix"
    public static let fixing = "Fixing\u{2026}"
    public static let unreachable = "Squeak couldn't be reached. Try again in a moment."
    public static let outdated = "Squeak needs updating before Cliq can be set up here."
}

/// The state behind one Pond's Cliq popout or tab. It decides nothing: the screen, the rows and the sentences are the daemon's.
/// `run()` polls every 3 s and stops when its task is cancelled, which SwiftUI does when the popout or tab leaves the screen.
@MainActor @Observable
public final class CliqPondModel {
    @ObservationIgnored private let api: CliqPondAPI
    public let pondId: String
    public private(set) var view: CliqPondView?
    public private(set) var outdated = false
    /// Set when Squeak could not be reached for an action (the daemon's own errors arrive in `view.error`).
    public private(set) var notice: String?
    public private(set) var working = false

    public static let pollSeconds: Double = 3

    public init(api: CliqPondAPI, pondId: String) { self.api = api; self.pondId = pondId }

    /// Polls while the screen is up. A poll that lands while an action is in flight is skipped, so a stale answer never overwrites its result.
    public func run() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(Self.pollSeconds))
        }
    }

    public func load() async {
        guard !working else { return }
        do {
            guard let fresh = try await api.cliqPond(pondId: pondId) else { outdated = true; return }
            outdated = false
            if fresh != view { view = fresh }
        } catch {
            // The daemon is restarting or away; the next poll tries again.
        }
    }

    public func link() async { await act { try await $0.cliqPondLink(pondId: $1) } }
    public func setPaused(_ paused: Bool) async { await act { try await $0.cliqPondPause(pondId: $1, paused: paused) } }
    public func unlink() async { await act { try await $0.cliqPondUnlink(pondId: $1) } }
    public func repair() async { await act { try await $0.cliqPondRepair(pondId: $1) } }

    private func act(_ call: @Sendable (CliqPondAPI, String) async throws -> CliqPondView?) async {
        guard !working else { return }
        working = true
        notice = nil
        defer { working = false }
        do {
            guard let fresh = try await call(api, pondId) else { outdated = true; return }
            outdated = false
            view = fresh
        } catch {
            notice = CliqPondWords.unreachable
        }
    }
}
