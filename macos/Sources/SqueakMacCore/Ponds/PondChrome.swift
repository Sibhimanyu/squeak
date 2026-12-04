import Foundation

/// How a person belongs to a pond, as the daemon's directory says (`access` on each pond in GET /native/directory).
/// `owner`: their own pond. `remote`: someone else's ducks on someone else's Mac, no code here. `git`: own agents on their
/// own Mac (held back behind a flag). Absent: `owner` for an own pond, `remote` for a joined one, so it works before the
/// daemon sends it. Surfaces read this one value (`WorkbenchFocus.access`) and decide nothing beyond it.
public enum PondMembership: String, Sendable, Equatable, Decodable {
    case owner, remote, git

    /// Code (Changes, files, terminals, review), branch, Create PR and pickers: everything but a remote pond.
    public var showsCode: Bool { self != .remote }

    public static func resolve(_ raw: String?, isJoined: Bool) -> PondMembership {
        raw.flatMap(PondMembership.init(rawValue:)) ?? (isJoined ? .remote : .owner)
    }
}

/// Which chrome a pond shows for an access level. Pure: views feed the access (and the member's caps) in and draw what
/// comes back. A remote pond has no code on this Mac, so no Changes, files, terminals, review, branch, Create PR or
/// agent and model pickers; people, recent, messaging and (when allowed) asking the owner's Mac to start remain.
public struct PondChrome: Sendable, Equatable {
    public enum Start: Sendable, Equatable {
        /// Start a duck here, as always.
        case own
        /// A signed request to the owner's Mac; the label says so.
        case askOwner(label: String)
        /// The daemon refused and nothing can lift it from here: its sentence, drawn as given.
        case refused(sentence: String)
        /// No answer from the daemon (no `start` on the row): no control at all.
        case hidden
    }

    public enum Composer: Sendable, Equatable {
        /// The usual composer with its agent and model pickers.
        case full
        /// No pickers: one muted line, "Runs on <owner>'s Mac".
        case runsOnOwner(line: String)
        /// A disabled box carrying the reason.
        case disabled(reason: String)
    }

    public var access: PondMembership
    public var ownerName: String?
    /// May they message at all, and why not (the pond view's `access { canMessage, reason }`).
    public var canMessage: Bool
    public var reason: String?
    /// The daemon's sentence for why a Duck cannot be started here ("Ducks start from the Room here..."); nil when allowed or unsaid.
    public var startReason: String?
    /// The person's role in this pond; an unknown or absent one is a Viewer (ADR 0006). For words, never for a decision.
    public var role: PondRole
    /// What the daemon says this person may do (`me.can`): every view asks this. Nothing before the Pond page arrives, so a control that needs a verdict draws disabled until then.
    public var can: PondCan
    /// The policy that applies to this person; nil until the Pond page arrives.
    public var policy: PondEffectivePolicy?
    /// The summary's own fields, always sent (02.4): drawn as they are, with nothing derived from a role.
    public var statusLine: String?
    public var endOffer: PondEndOffer?
    /// The daemon's one start decision for this Pond (`start` on its row); nil draws no start control.
    public var startAnswer: PondStartAnswer?

    public init(access: PondMembership, ownerName: String? = nil, canMessage: Bool = true, reason: String? = nil,
                startReason: String? = nil, role: PondRole = .viewer, can: PondCan = PondCan(),
                policy: PondEffectivePolicy? = nil, statusLine: String? = nil, endOffer: PondEndOffer? = nil, startAnswer: PondStartAnswer? = nil) {
        self.role = role; self.can = can; self.policy = policy; self.statusLine = statusLine; self.endOffer = endOffer; self.startAnswer = startAnswer
        self.access = access; self.ownerName = ownerName; self.canMessage = canMessage; self.reason = reason
        self.startReason = startReason
    }

    /// From what the daemon says this person may do (`PondDetail.can`) and the policy that applies to them.
    public init(access: PondMembership, ownerName: String?, can: PondCan, policy: PondEffectivePolicy?) {
        self.init(access: access, ownerName: ownerName, canMessage: can.allows(.postRoom),
                  reason: can.reason(.postRoom), startReason: can.reason(.startDuck),
                  can: can, policy: policy)
    }

    /// Built once from the daemon's fields: the Pond summary (always there) and, once read, the Pond page's `me`. Before the page
    /// arrives `can` is empty, so verdict-gated controls draw disabled for the moment; the role stays what the summary says.
    public init(access: PondMembership, ownerName: String?, pond: PondSummary?, detail: PondDetail?) {
        self.init(access: access, ownerName: ownerName, can: detail?.can ?? PondCan(), policy: detail?.myPolicy)
        // With no summary yet, the daemon's `access` says whether it is their own pond.
        role = detail?.myRole ?? pond?.role ?? (access == .owner ? .owner : .viewer)
        statusLine = pond?.statusLine; endOffer = pond?.endOffer; startAnswer = pond?.start
        if detail != nil, !canMessage, reason == nil { reason = ThreadAccess.watchLine }
    }

    public var isRemote: Bool { access == .remote }
    /// The person's own Pond, as the daemon's end offer says it (Delete); before the summary arrives, the access.
    public var ownsPond: Bool { endOffer.map { $0.primary == .delete } ?? (access == .owner) }
    /// Changes and diffs, Files, terminals and Review.
    public var showsCode: Bool { !isRemote }
    /// The branch chip and Create PR.
    public var showsBranchAndPR: Bool { !isRemote }
    public var showsAgentModelPickers: Bool { !isRemote }
    /// The inspector shows People and Recent only.
    public var inspectorPeopleRecentOnly: Bool { isRemote }
    /// "Leave pond…": anything but the person's own pond.
    public var showsLeave: Bool { access != .owner }
    /// The small label on the sidebar's pond row.
    public var badge: String? { isRemote ? "Remote" : nil }

    public var ownerMac: String {
        let n = ownerName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return "\(n.isEmpty ? "the owner" : n)\u{2019}s Mac"
    }
    public var runsOnLine: String { "Runs on \(ownerMac)" }

    /// Drawn from the daemon's start answer alone: `runsOn` here is our own control, owner is the ask-the-Owner's-Mac path,
    /// a refusal is its sentence. Nothing here reads access or a capability to decide whether a Duck may start.
    public var start: Start {
        guard let answer = startAnswer else { return .hidden }
        if answer.may { return answer.runsOn == .owner ? .askOwner(label: "Ask \(ownerMac) to start") : .own }
        // An askable refusal (`me.askable`) is "Ask <Owner>": the daemon says which actions a grant could lift.
        if let ask = AskOwner.offer(.startDuck, can: can, ownerName: ownerName) { return ask }
        return .refused(sentence: answer.refusal?.sentence ?? startReason ?? "Squeak can\u{2019}t start a duck in this Pond.")
    }

    public var composer: Composer {
        if !canMessage { return .disabled(reason: reason ?? "You can\u{2019}t message in this pond.") }
        return isRemote ? .runsOnOwner(line: runsOnLine) : .full
    }
}
