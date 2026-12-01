import Foundation

/// One request as the pond view lists it (`requests`): all of them on the Owner's Mac, a Member's own (`mine`) on theirs.
public struct AccessRequestRow: Sendable, Equatable, Identifiable, Decodable {
    public var key: String
    public var action: String
    /// `open`, `allowed`, `declined` or `withdrawn`.
    public var state: String
    public var mine: Bool
    public var id: String { key }

    enum CodingKeys: String, CodingKey { case key, action, state, mine }

    public init(key: String, action: String, state: String = "open", mine: Bool = true) {
        self.key = key; self.action = action; self.state = state; self.mine = mine
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        action = c.lenient(String.self, .action) ?? ""
        state = c.lenient(String.self, .state) ?? "open"
        mine = c.lenient(Bool.self, .mine) ?? false
    }

    public var isMineAndOpen: Bool { mine && state == "open" }
}

/// 13.4a, "Ask <Owner>" (docs/mocks/2026-11-30/ask-the-owner). Which refusals offer it, and what an asked one reads. Pure: the
/// daemon's `me.askable` and `requests` come in; the sentence about a waiting ask while the Owner's Mac is away is the daemon's
/// own (`connection.waiting`), never worded here.
public enum AskOwner {
    /// "Sibhi" from "Sibhi Kumar"; "the owner" when the Owner has no name.
    public static func firstName(_ name: String?) -> String {
        let first = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").first.map(String.init) ?? ""
        return first.isEmpty ? "the owner" : first
    }

    /// `.askOwner(label: "Ask Sibhi")` for a refused action the daemon says a grant could lift; nil for anything else (an
    /// Owner-only action, an allowed one, an older daemon that sent no `askable`).
    public static func offer(_ action: PondAction, can: PondCan, ownerName: String?) -> PondChrome.Start? {
        can.askable(action) ? .askOwner(label: "Ask \(firstName(ownerName))") : nil
    }

    /// After asking: "Asked Sibhi · waiting", the key Withdraw settles, and (only while the Owner's Mac is offline) the daemon's sentence.
    public struct Asked: Sendable, Equatable {
        public var line: String
        public var withdrawKey: String
        public var waiting: String?

        public init(line: String, withdrawKey: String, waiting: String?) { self.line = line; self.withdrawKey = withdrawKey; self.waiting = waiting }
    }

    public static func asked(_ action: PondAction, requests: [AccessRequestRow], ownerName: String?, connection: PondConnectionInfo?) -> Asked? {
        guard let r = requests.first(where: { $0.isMineAndOpen && $0.action == action.rawValue }) else { return nil }
        let waiting = connection?.state == .ownerOffline ? connection?.waiting : nil
        return Asked(line: "Asked \(firstName(ownerName)) \u{00B7} waiting", withdrawKey: r.key, waiting: waiting)
    }
}
