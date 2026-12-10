import Foundation

// DESIGN.md 8.12, the Pond's Dashboard (docs/spec.md "Pond journey and Dashboard"). Everything the page decides lives here,
// where CI can test it: the one state line, which buttons a role may press (and why a closed one is closed), what the
// ⋯ menu holds, which blocks draw, and the order of the Ducks. The view only draws what comes back.

/// The Pond's connection, the last word of the state line.
public enum PondConnection: Sendable, Equatable {
    case live
    case reconnecting
    case ownerOffline
    /// The relay refused this app as too old for shared Ponds; the daemon words it (it is the daemon's sentence that is drawn).
    case updateRequired

    /// The daemon's word for it (`live`, `reconnecting`, `owner-offline`); nil for a word this app does not know.
    public init?(daemon raw: String) {
        switch raw {
        case "live": self = .live
        case "reconnecting": self = .reconnecting
        case "owner-offline": self = .ownerOffline
        case "update-required": self = .updateRequired
        default: return nil
        }
    }

    /// What the page draws. The daemon's connection is the word whenever it sent one (it alone knows the live stream and the
    /// Owner's presence); only this app's own trouble reaching the daemon overrides it, and a Pond with no connection (only on this Mac, or
    /// not read yet) falls back to the freshness reading below.
    public static func resolve(_ daemon: PondConnectionInfo?, freshness: PondFreshness, owner: Bool) -> PondConnection {
        // Too old for shared Ponds beats every other word: the reads fail for that reason, and Reconnecting would be a lie.
        if daemon?.state == .updateRequired { return .updateRequired }
        switch freshness {
        case .couldntRead, .stale, .engineUpdating: return .reconnecting
        default: break
        }
        return daemon?.state ?? of(freshness, owner: owner)
    }

    /// From the one freshness value the page already holds (a Pond only on this Mac has no connection word). The Owner's own Mac is never "offline" to the Owner.
    public static func of(_ freshness: PondFreshness, owner: Bool) -> PondConnection {
        switch freshness {
        case .live, .reading, .refreshing: .live
        case .offline: owner ? .reconnecting : .ownerOffline
        case .couldntRead, .stale, .engineUpdating: .reconnecting
        }
    }
}

/// What the Dashboard header says and offers, for one person in one Pond.
public struct PondDashboardHeader: Sendable, Equatable {
    public struct Facts: Sendable, Equatable {
        /// Drawn in the state line only ("Member"); no decision reads it.
        public var role: PondRole
        /// The daemon's end offer says this is the person's own Pond (`PondChrome.ownsPond`); with `isRemote` it decides the line and the menu.
        public var owns: Bool
        /// What the daemon says this person may do; `PondCan` has no verdicts until the Pond page is read.
        public var can: PondCan
        /// The daemon's sentence for why a Duck cannot be started here.
        public var startReason: String?
        /// The directory knows the Pond (an invite, a rename and a delete need it).
        public var hasPond: Bool
        /// Only on this Mac: never shared yet.
        public var isLocal: Bool
        /// A folder Pond (no Git remote) on this Mac.
        public var plainFolder: Bool
        /// Someone else's Pond, run on their Mac.
        public var isRemote: Bool
        public var ownerName: String?
        /// People in the Pond, the Owner included.
        public var people: Int
        public var connection: PondConnection
        /// The daemon's own sentence for the connection (the Owner's name is in it); nil: this app words it.
        public var connectionLine: String?
        /// The chrome's word on starting a Duck here.
        public var start: PondChrome.Start
        /// Writes (Invite, rename, delete) wait while the Pond is unreachable.
        public var canWrite: Bool
        /// The daemon's sentence on whether a Duck can check its work in this Pond; nil: draw nothing.
        public var checkWorkLine: String?
        /// The Pond's requests (`requests`): a Member's own open ask turns the Ask button into "Asked <Owner> · waiting".
        public var requests: [AccessRequestRow]
        /// The daemon's connection, whose `waiting` sentence says what a waiting ask is doing while the Owner's Mac is away.
        public var connectionInfo: PondConnectionInfo?
        /// The daemon's end offer for this Pond (its words and `blockedBy`); nil before the directory has the Pond.
        public var endOffer: PondEndOffer?
        /// The directory's hidden flag; nil when the directory has no entry for the Pond (Hide is then not offered).
        public var hidden: Bool?
        /// The Pond's name, for the confirmation words.
        public var name: String
        /// The daemon's word on where the Pond lives; nil when the daemon sent none (the chip then reads as it always did).
        public var audience: PondAudience?
        /// This Mac is signed in to Squeak: "On my devices" needs the account.
        public var signedIn: Bool
        /// The daemon's hosted cloud is on (`/state.cloud`). Off, a Pond cannot be shared, so there is no Invite and no sharing menu.
        public var cloud: Bool

        public init(
            role: PondRole, owns: Bool = false, hasPond: Bool = true, isLocal: Bool = false, plainFolder: Bool = false, isRemote: Bool = false,
            ownerName: String? = nil, people: Int = 1, connection: PondConnection = .live, connectionLine: String? = nil, start: PondChrome.Start = .own,
            canWrite: Bool = true, can: PondCan? = nil, startReason: String? = nil, checkWorkLine: String? = nil,
            requests: [AccessRequestRow] = [], connectionInfo: PondConnectionInfo? = nil, endOffer: PondEndOffer? = nil, hidden: Bool? = nil,
            audience: PondAudience? = nil, signedIn: Bool = true, name: String = "this Pond", cloud: Bool = true
        ) {
            self.cloud = cloud
            self.audience = audience; self.signedIn = signedIn; self.name = name
            self.endOffer = endOffer; self.hidden = hidden
            self.requests = requests; self.connectionInfo = connectionInfo
            self.checkWorkLine = checkWorkLine
            self.can = can ?? PondCan(); self.startReason = startReason
            self.role = role; self.owns = owns; self.hasPond = hasPond; self.isLocal = isLocal; self.plainFolder = plainFolder; self.isRemote = isRemote
            self.ownerName = ownerName; self.people = people; self.connection = connection; self.connectionLine = connectionLine; self.start = start
            self.canWrite = canWrite
        }
    }

    /// The primary button: pressed, or drawn closed with its reason (never silently missing while a role could ask).
    public enum Start: Sendable, Equatable {
        case open(label: String, help: String)
        case closed(reason: String)
        /// A refused start the daemon says an Owner's grant could lift: "Ask Sibhi", with the daemon's reason beside it (13.4a).
        case ask(label: String, reason: String)
        /// After asking: "Asked Sibhi · waiting" and Withdraw; `waiting` is the daemon's sentence while the Owner's Mac is offline.
        case asked(line: String, withdrawKey: String, waiting: String?)
        case hidden
    }

    public enum MenuItem: String, Sendable, Equatable {
        case rename, changeIcon, invite, putOnGitHub, settings, notebook, hide, unhide
        /// The daemon's end offer: Delete Pond…, Remove from Squeak… or Leave Pond…, whichever it words.
        case leave, delete, forget
    }

    /// One row of the ⋯ menu: what it is, the words, why it is closed (nil: open) and whether it is the red end item.
    public struct MenuEntry: Sendable, Equatable {
        public var item: MenuItem
        public var title: String
        /// Drawn disabled with this as its help text; only the daemon's own sentence closes an item (never a guess at `canWrite`).
        public var disabledReason: String?
        public var destructive: Bool
        /// A divider is drawn above this row.
        public var dividerBefore: Bool
    }

    /// The chip under the Pond's name: where it lives, in one phrase.
    public var chip: String
    /// The Owner's three steps behind the chip (a menu); nil when the chip is only words (a Member, or no word from the daemon).
    public var placement: PondPlacement?
    /// "Live" only while a shared Pond is connected; any other connection word is `connectionNote`. A Pond only on this Mac has neither.
    public var showsLive: Bool
    public var connectionNote: String?
    public var stateLine: String
    public var start: Start
    public var showsInvite: Bool
    public var inviteDisabledReason: String?
    public var showsPutOnGitHub: Bool
    /// One quiet line under the header when a control is closed ("You can view this Pond. Ask Sibhi to make you a Member.").
    public var closedLine: String?
    /// The daemon's check-work sentence, verbatim, drawn as a property of the Pond under the state line; nil when it said none.
    public var checkWorkLine: String?
    public var menu: [MenuEntry]

    public static let startLabel = "Start a duck"

    public static func make(_ f: Facts) -> PondDashboardHeader {
        let owner = ownerWord(f.ownerName)
        let words: String = switch f.connection {
        case .live: "Live"
        case .reconnecting: "Reconnecting\u{2026}"
        case .ownerOffline: "\(owner)\u{2019}s Mac offline"
        case .updateRequired: "Update Squeak to keep using shared Ponds"
        }
        let connection = f.connectionLine.flatMap { $0.isEmpty ? nil : $0 } ?? words

        let owns = f.owns && !f.isRemote
        let line: String
        if owns {
            switch f.audience {
            case .mac: line = PondPlacement.macChip
            case .devices: line = "\(PondPlacement.devicesChip) \u{00B7} \(connection)"
            case .people, nil:
                if f.audience == nil, f.isLocal { line = "Only on this Mac" }
                else { line = "Shared with \(people(f.people)) \u{00B7} \(connection)" }
            }
        } else {
            line = "\(owner)\u{2019}s Pond \u{00B7} \(f.role.word) \u{00B7} \(connection)"
        }

        var start: Start
        var closedLine: String?
        switch f.start {
        case .own:
            start = .open(label: startLabel, help: "Start a duck in this Pond")
        case .askOwner:
            start = .open(label: startLabel, help: "Asks \(owner) to start it on their Mac")
        case .refused(let sentence):
            start = .closed(reason: sentence)
        case .hidden:
            start = .closed(reason: closedStartReason(f))
        }
        if !f.can.allows(.startDuck) {
            start = .closed(reason: closedStartReason(f))
            if let asked = AskOwner.asked(.startDuck, requests: f.requests, ownerName: f.ownerName, connection: f.connectionInfo) {
                start = .asked(line: asked.line, withdrawKey: asked.withdrawKey, waiting: asked.waiting)
            } else if case .askOwner(let label)? = AskOwner.offer(.startDuck, can: f.can, ownerName: f.ownerName) {
                start = .ask(label: label, reason: closedStartReason(f))
            }
        }
        if case .closed(let reason) = start { closedLine = reason }

        // The daemon's word decides where an owned Pond lives; without it (no word from the daemon) the sharing state does, as before.
        let onMacOnly = owns && (f.audience.map { $0 == .mac } ?? f.isLocal)
        let shared = !onMacOnly
        let chip: String
        if owns {
            switch f.audience {
            case .mac: chip = PondPlacement.macChip
            case .devices: chip = PondPlacement.devicesChip
            case .people, nil: chip = f.audience == nil && f.isLocal ? "Only on this Mac" : "Shared with \(people(f.people))"
            }
        } else {
            chip = f.can.allows(.postRoom) ? "Member of \(owner)\u{2019}s Pond" : "Viewing \(owner)\u{2019}s Pond"
        }
        let mayInvite = f.cloud && f.can.allows(.invite)
        let placement = f.cloud ? PondPlacement.make(audience: f.audience, owns: owns, hasPond: f.hasPond, signedIn: f.signedIn, canWrite: f.canWrite,
                                           canInvite: mayInvite, name: f.name) : nil

        return PondDashboardHeader(
            chip: chip, placement: placement, showsLive: shared && f.connection == .live, connectionNote: shared && f.connection != .live ? connection : nil,
            stateLine: line, start: start,
            showsInvite: owns && f.hasPond && mayInvite,
            inviteDisabledReason: f.canWrite ? nil : "Squeak can\u{2019}t reach the Pond right now. Invite works again when it\u{2019}s back.",
            showsPutOnGitHub: owns && f.plainFolder,
            closedLine: closedLine,
            checkWorkLine: f.checkWorkLine.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }, menu: menuEntries(f, owns: owns))
    }

    /// The ⋯ menu by role. The Owner: Rename, Change icon, Invite, Put on GitHub (only off GitHub), Pond settings, Memory, Hide, then the
    /// daemon's end offer in red. A Member or Viewer: Pond settings, Memory, Hide, then Leave Pond in red. The end item is closed only when
    /// the daemon's `blockedBy` says so, with that sentence as its help text.
    static func menuEntries(_ f: Facts, owns: Bool) -> [MenuEntry] {
        func entry(_ item: MenuItem, _ title: String, closed: String? = nil) -> MenuEntry {
            MenuEntry(item: item, title: title, disabledReason: closed, destructive: false, dividerBefore: false)
        }
        var out: [MenuEntry] = []
        if owns, f.hasPond {
            if f.can.allows(.renamePond) { out.append(entry(.rename, "Rename\u{2026}")) }
            out.append(entry(.changeIcon, "Change icon\u{2026}"))
            if f.cloud, f.can.allows(.invite) { out.append(entry(.invite, FirstPondJourney.inviteItem, closed: f.canWrite ? nil : inviteClosed)) }
            if f.plainFolder { out.append(entry(.putOnGitHub, FirstPondJourney.putOnGitHubItem)) }
        }
        out.append(entry(.settings, "Pond settings\u{2026}"))
        out.append(entry(.notebook, "Memory"))
        if let hidden = f.hidden { out.append(entry(hidden ? .unhide : .hide, hidden ? "Unhide pond" : "Hide pond")) }
        if owns, !f.hasPond { return out }
        let kind = f.endOffer?.primary ?? (owns ? .delete : .leave)
        let words = f.endOffer?.words.menu ?? ""
        let fallback = kind == .delete ? "Delete Pond\u{2026}" : kind == .forget ? "Remove from Squeak\u{2026}" : "Leave Pond\u{2026}"
        let item: MenuItem = kind == .delete ? .delete : kind == .forget ? .forget : .leave
        out.append(MenuEntry(item: item, title: words.isEmpty ? fallback : words, disabledReason: f.endOffer?.blockedBy, destructive: true, dividerBefore: true))
        return out
    }

    static let inviteClosed = "Squeak can\u{2019}t reach the Pond right now. Invite works again when it\u{2019}s back."
    /// What the Shared-with-people row says when Invite is closed (the daemon's own verdict is not worded here).
    public static let inviteClosedWords = "You can\u{2019}t invite people to this Pond."

    /// Why Start a Duck is closed: the daemon's sentence, else the viewer's line (a person who cannot post at all) or the old ask.
    static func closedStartReason(_ f: Facts) -> String {
        if let why = f.startReason ?? f.can.reason(.startDuck) { return why }
        return f.can.allows(.postRoom) ? "Ask \(ownerWord(f.ownerName)) to let you start Ducks." : viewerLine(f.ownerName)
    }

    public static func viewerLine(_ ownerName: String?) -> String {
        "You can view this Pond. Ask \(ownerWord(ownerName)) to make you a Member."
    }

    static func ownerWord(_ name: String?) -> String {
        let n = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return n.isEmpty ? "The owner" : n
    }

    private static func people(_ n: Int) -> String { "\(max(n, 2)) people" }
}

// MARK: Avatars

/// The header's small avatars, drawn from the People route: members (you first), then one outlined avatar per pending invite
/// (the initial of the address), capped with "+N". Finished invites never show here.
public struct PondAvatarRow: Sendable, Equatable {
    public enum Item: Sendable, Equatable, Identifiable {
        case person(id: String, name: String, you: Bool)
        case pending(id: String, initial: String)
        public var id: String {
            switch self {
            case .person(let id, _, _): "p:" + id
            case .pending(let id, _): "i:" + id
            }
        }
    }

    public var items: [Item]
    /// People and invites beyond the cap, drawn "+N".
    public var more: Int
    public static let cap = 5

    public static func build(_ people: PondPeople, cap: Int = PondAvatarRow.cap) -> PondAvatarRow {
        let ordered = people.members.filter(\.you) + people.members.filter { !$0.you }
        var all: [Item] = ordered.map { .person(id: $0.id, name: $0.name, you: $0.you) }
        all += people.pending.map { .pending(id: $0.id, initial: String($0.email.first.map { String($0).uppercased() } ?? "?")) }
        return PondAvatarRow(items: Array(all.prefix(cap)), more: max(all.count - cap, 0))
    }

    /// Before the People route has answered (or while it is not read yet): the people the Pond detail already lists, no invites.
    public static func build(members: [(id: String, name: String, you: Bool)], cap: Int = PondAvatarRow.cap) -> PondAvatarRow {
        let ordered = members.sorted { ($0.you ? 0 : 1) < ($1.you ? 0 : 1) }
        let all: [Item] = ordered.map { .person(id: $0.id, name: $0.name, you: $0.you) }
        return PondAvatarRow(items: Array(all.prefix(cap)), more: max(all.count - cap, 0))
    }
}

// MARK: Ducks

/// The Dashboard's one list of Ducks: working first, then the rest most recent first; Closed folded at the end
/// (DESIGN.md 8.12 allows this one state-based order; every other list stays newest first and never moves by state).
public struct PondDuckSections: Sendable, Equatable {
    public var open: [PondChatRow]
    public var closed: [PondChatRow]

    public static func isWorking(_ row: PondChatRow) -> Bool {
        row.isOpen && (row.state == .working || (row.statusLine == nil && row.ducklingsRunning > 0))
    }

    public static func build(_ layout: PondHomeLayout) -> PondDuckSections { build(layout.threads) }

    public static func build(_ rows: [PondChatRow]) -> PondDuckSections {
        func recent(_ a: PondChatRow, _ b: PondChatRow) -> Bool {
            let x = a.lastAt ?? .distantPast, y = b.lastAt ?? .distantPast
            return x != y ? x > y : a.title.localizedCompare(b.title) == .orderedAscending
        }
        let on = rows.filter(\.isOpen), off = rows.filter { !$0.isOpen }
        let working = on.filter(isWorking).sorted(by: recent)
        let rest = on.filter { !isWorking($0) }.sorted(by: recent)
        return PondDuckSections(open: working + rest, closed: off.sorted(by: recent))
    }

    public var isEmpty: Bool { open.isEmpty && closed.isEmpty }
    public var count: Int { open.count + closed.count }
}

// MARK: Needs you

/// One thing that waits on this person, drawn as one row in "Needs you".
public struct PondDashboardNeedsYouItem: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        /// A Duck's question, approval or failure: Open goes to the Duck.
        case duck(rowId: String)
        /// A Member's Task waiting on the Owner: Approve, Decline.
        case taskApproval(taskId: String)
        /// The Owner's own Task blocked on something: Open the Room.
        case taskBlocked(taskId: String)
        /// A Member's own Task waiting for the Owner: words only, the Member has no control over it.
        case taskWaiting(taskId: String)
        /// An access request waiting on the Owner (13.4b): Allow once, Always allow <name>, Decline (with an optional reason).
        case accessRequest(key: String)
        /// A Member's own access request waiting for the Owner: words only.
        case accessWaiting(key: String)
    }

    public var kind: Kind
    public var title: String
    public var line: String
    /// The amber triangle: it needs a decision from this person (a Member waiting on someone else does not).
    public var needsDecision: Bool
    /// An access request's asker, for "Always allow Asha" and the sentence under the buttons; nil for everything else.
    public var asker: String?
    /// The sentence under an access request's buttons (what each one does); nil for everything else.
    public var note: String?
    /// A Duck's chat session id, for answering and for the host's order; nil for everything else.
    public var sessionId: String?
    /// The open question behind a Duck's row, with its format and urgency (13.8a); nil when it waits on an approval or failed.
    public var ask: RoomAsk?
    /// A `whenever` question: drawn quieter, no amber triangle, not counted.
    public var isQuiet: Bool { RoomAskPlan.isQuiet(ask) }
    /// The id the host's `needsYouOrder` lists: the chat's session id, or `access:<key>`.
    public var orderKey: String? {
        switch kind {
        case .duck: sessionId
        case .accessRequest(let key), .accessWaiting(let key): "access:" + key
        default: nil
        }
    }
    public var id: String {
        switch kind {
        case .duck(let id): "duck:" + id
        case .taskApproval(let id), .taskBlocked(let id), .taskWaiting(let id): "task:" + id
        case .accessRequest(let id), .accessWaiting(let id): "access:" + id
        }
    }
}

public enum PondDashboardNeedsYou {
    /// Ducks that need the person, then Ducks Members asked for, then Tasks. Only what the
    /// host already says. A Member's Tasks and Ducks always wait for the Owner: the Owner decides, the Member reads
    /// "Waiting for Sibhi".
    public static func build(
        rows: [PondChatRow], tasks: [RoomTask], role: PondRole, ownerName: String?,
        requests: [AccessRequestRow] = [], can: PondCan? = nil, threads: [RoomThread] = [], order: [String] = []
    ) -> [PondDashboardNeedsYouItem] {
        let can = can ?? PondCan()
        var out: [PondDashboardNeedsYouItem] = []
        for r in rows where r.needsYou && !r.isFlock {
            let name = r.heading ?? r.title
            let line = r.failed ? (r.failureText.map { "Failed: \($0)" } ?? "Failed") : (r.statusLine ?? "Needs you")
            let sid = r.local?.hostSessionId
            let ask = r.failed ? nil : sid.flatMap { id in threads.first { $0.sessionId == id }?.ask }
            var item = PondDashboardNeedsYouItem(kind: .duck(rowId: r.id), title: name, line: line, needsDecision: !RoomAskPlan.isQuiet(ask))
            item.sessionId = sid; item.ask = ask
            out.append(item)
        }
        for r in requests where r.state == "open" {
            if can.allows(.approveStart), !r.mine, let n = AccessRequestNotice(request: r, pondId: "", pondName: "") {
                out.append(PondDashboardNeedsYouItem(
                    kind: .accessRequest(key: r.key), title: n.title, line: n.asked, needsDecision: true, asker: n.name, note: n.note))
            } else if r.mine {
                out.append(PondDashboardNeedsYouItem(
                    kind: .accessWaiting(key: r.key), title: r.title.isEmpty ? "Your request" : r.title,
                    line: "Waiting for \(PondDashboardHeader.ownerWord(ownerName))", needsDecision: false))
            }
        }
        for t in tasks where t.state == .waiting && !t.proposed {
            guard let who = t.approvalName else { continue }
            if can.allows(.approveStart) {
                out.append(PondDashboardNeedsYouItem(kind: .taskApproval(taskId: t.id), title: t.title, line: "\(who) asked for this Task", needsDecision: true))
            } else {
                out.append(PondDashboardNeedsYouItem(
                    kind: .taskWaiting(taskId: t.id), title: t.title, line: "Waiting for \(PondDashboardHeader.ownerWord(ownerName))", needsDecision: false))
            }
        }
        if can.allows(.approveStart) {
            for t in tasks where t.state == .blocked {
                out.append(PondDashboardNeedsYouItem(kind: .taskBlocked(taskId: t.id), title: t.title, line: "Blocked", needsDecision: true))
            }
        }
        return NeedsYouOrder.apply(out, order: order, key: \.orderKey)
    }
}
