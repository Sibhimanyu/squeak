import Foundation

/// One request as the pond view lists it (`requests`): all of them on the Owner's Mac, a Member's own (`mine`) on theirs.
public struct AccessRequestRow: Sendable, Equatable, Identifiable, Decodable {
    public var key: String
    public var action: String
    /// `open`, `allowed`, `declined` or `withdrawn`.
    public var state: String
    public var mine: Bool
    /// The asker and what they asked, as the Owner's Mac sends them (a Member's own Mac sends the title only).
    public var memberId: String = ""
    public var name: String = ""
    public var title: String = ""
    public var text: String?
    public var at: Date?
    public var id: String { key }

    enum CodingKeys: String, CodingKey { case key, action, state, mine, memberId, name, title, text, at }

    public init(
        key: String, action: String, state: String = "open", mine: Bool = true, memberId: String = "", name: String = "",
        title: String = "", text: String? = nil, at: Date? = nil
    ) {
        self.key = key; self.action = action; self.state = state; self.mine = mine
        self.memberId = memberId; self.name = name; self.title = title; self.text = text; self.at = at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        action = c.lenient(String.self, .action) ?? ""
        state = c.lenient(String.self, .state) ?? "open"
        mine = c.lenient(Bool.self, .mine) ?? false
        memberId = c.lenient(String.self, .memberId) ?? ""
        name = c.lenient(String.self, .name) ?? ""
        title = c.lenient(String.self, .title) ?? ""
        text = c.lenient(String.self, .text)
        at = PondTime.decode(c, .at)
    }

    public var isMineAndOpen: Bool { mine && state == "open" }
    /// An open request from someone else: only the Owner's Mac carries these, and they wait on this person.
    public var isAskedOfMe: Bool { !mine && state == "open" }
}

/// 13.4b, the Owner side of "Ask <Owner>" (mock frames 3a-3c). An open access request is one Needs-you item and one
/// notification; Allow once and Decline answer from the banner, Always allow only inside the app. Pure: the daemon's
/// `requests` come in, words and the actions' set come out.
/// The three answers the daemon's `requests/<key>/...` routes take.
public enum AccessAnswer: String, Sendable, Equatable { case allowOnce = "allow-once", alwaysAllow = "always-allow", decline }

public struct AccessRequestNotice: Sendable, Equatable {
    public enum Action: String, Sendable, Equatable, CaseIterable { case allowOnce = "allow-once", decline, open }

    public var pondId: String
    public var pondName: String
    public var key: String
    public var name: String
    public var verb: String
    public var asked: String
    public var action: String

    /// "start a Duck" / "message a Duck": what the Member asks to do (mock: "Asha asks to start a Duck").
    public static func verb(_ action: String) -> String {
        switch action {
        case PondAction.startDuck.rawValue: "start a Duck"
        case PondAction.messageDuck.rawValue: "message a Duck"
        default: "do something here"
        }
    }

    public init?(request r: AccessRequestRow, pondId: String, pondName: String) {
        guard r.isAskedOfMe else { return nil }
        self.pondId = pondId; self.pondName = pondName; key = r.key
        name = r.name.isEmpty ? "A Member" : r.name
        verb = Self.verb(r.action); action = r.action
        asked = [r.text, r.title].compactMap { $0 }.first { !$0.isEmpty } ?? ""
    }

    public var title: String { "\(name) asks to \(verb)" }
    /// `greenroom \u{00B7} "Start a Duck to fix the login page"`.
    public var body: String { asked.isEmpty ? pondName : "\(pondName) \u{00B7} \u{201C}\(asked)\u{201D}" }
    /// Under the buttons (mock 3a): what Allow once and Always allow each do, and what stays the Owner's.
    public var note: String {
        let what = action == PondAction.messageDuck.rawValue ? "message Ducks" : "start Ducks"
        let once = action == PondAction.messageDuck.rawValue ? "sends it now" : "starts it now"
        return "Allow once \(once). Always allow also lets \(name) \(what) without asking. Edits, shell and pushes stay yours."
    }
    /// Never `Always allow`: that needs a deliberate trip into the app.
    public var actions: [Action] { [.allowOnce, .decline, .open] }
    public var identifier: String { "pond-access-\(pondId)-\(key)" }
    public var userInfo: [String: String] { ["squeakAccess": pondId, "squeakAccessKey": key] }

    /// The requests that arrived since the last read: one notification each. A pond read for the first time announces none.
    public static func fresh(pond: PondSummary, old: PondDetail?, new: PondDetail) -> [AccessRequestNotice] {
        guard let old, new.can.allows(.approveStart) else { return [] }
        let known = Set(old.requests.map(\.key))
        return new.requests.filter { !known.contains($0.key) }.compactMap { AccessRequestNotice(request: $0, pondId: pond.id, pondName: pond.name) }
    }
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
    /// Owner-only action, an allowed one, a daemon that sent no `askable`).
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
