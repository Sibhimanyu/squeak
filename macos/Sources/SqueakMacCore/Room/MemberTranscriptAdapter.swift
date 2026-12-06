import Foundation

// A Member's read-only zoom draws the Owner's Duck through the same transcript as the owner's live zoom (`DuckTranscript`).
// The Pond hands over `ThreadRow`s; this turns them into the turns that transcript plans from, so runs, steps and folds look the
// same. Pure and total: every row becomes something visible, none becomes a control (a question or an approval is only said, never
// answered here: a Member's way to speak is the composer).

public enum MemberTranscriptAdapter {
    /// One turn per person's message (what follows it, until the next message, is the Duck's answer); output before any message is
    /// an auto turn with no prompt. Ids come from the rows' own seq, so they never change as the thread grows.
    public static func rows(_ rows: [ThreadRow], me: String? = nil) -> ZoomTranscriptRows {
        var turns: [TimelineTurn] = []
        func open(id: Int, prompt: String, author: TimelineAuthor?, auto: Bool, at: Date?) {
            turns.append(TimelineTurn(
                id: "m\(id)", turnId: "m\(id)", promptMessageId: auto ? nil : "m\(id)-prompt", prompt: prompt, author: author,
                clientNonce: nil, auto: auto, steps: [], state: .ended(.done), startedAt: at, endedAt: nil, error: nil,
                replyMessageId: nil, streaming: nil, queuedId: nil, startSeq: id))
        }
        func add(_ step: TimelineStep, at id: Int) {
            if turns.isEmpty { open(id: id, prompt: "", author: nil, auto: true, at: step.at) }
            turns[turns.count - 1].steps.append(step)
        }
        func message(_ id: Int, _ text: String, at: Date? = nil) -> TimelineStep {
            TimelineStep(id: "r\(id)", kind: .note, label: text, detail: [:], status: .done, at: at, author: nil, isMessage: true)
        }
        for row in rows {
            switch row {
            case .user(let id, let by, let text, let at):
                let name = by?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                open(id: id, prompt: text, author: name.isEmpty ? nil : TimelineAuthor(id: name, name: name), auto: false, at: at)
            case .agent(let id, let text, let at):
                add(message(id, text, at: at), at: id)
            case .steps(let id, let steps):
                for (i, s) in steps.enumerated() {
                    let thinking = s.kind == "thinking"
                    add(
                        TimelineStep(
                            id: "r\(id)-\(i)", kind: thinking ? .thinking : .tool, label: s.text,
                            detail: thinking ? ["text": .string(s.text)] : [:], status: .done, at: s.at, author: nil, isMessage: false),
                        at: id)
                }
            case .question(let id, _, let text, let options, _):
                let tail = options.isEmpty ? "" : "\n" + options.map { "\u{2022} \($0)" }.joined(separator: "\n")
                add(message(id, text + tail), at: id)
            case .approval(let id, _, let label, let resolved):
                add(message(id, resolved ? "Asked to approve: \(label)" : "Waiting for approval: \(label)"), at: id)
            case .changed(let id, let files, let added, let removed):
                add(message(id, "Changed \(files) \(files == 1 ? "file" : "files") \u{00B7} +\(added) \u{2212}\(removed)"), at: id)
            }
        }
        return ZoomTranscriptRows(turns: turns, me: me)
    }

    /// The source the zoom hands the transcript.
    public static func source(_ rows: [ThreadRow], me: String? = nil) -> ZoomTranscriptSource { .readOnly(Self.rows(rows, me: me)) }
}

/// What a Member's read-only zoom shows and allows, as one value the view draws.
public struct MemberZoomPlan: Equatable, Sendable {
    /// No stop, approve, edit or queue controls anywhere in the transcript: always false.
    public let showsControls = false
    /// The transcript is drawn (false: loading, failed, or the Duck's chat is not shared).
    public var showsTranscript: Bool
    /// What stands where the transcript would be: the ownerMacOnly words for an unshared chat, or the failure.
    public var notice: String?
    public var asOfLine: String?
    public var composerEnabled: Bool
    public var composerMode: ZoomComposerMode
    /// The Pond policy's sentence under the composer, when it has one.
    public var helper: String?

    @MainActor
    public init(_ t: MemberDuckTimeline) {
        asOfLine = t.asOfLine.flatMap { $0.isEmpty ? nil : $0 }
        switch t.phase {
        case .notShared:
            showsTranscript = false; notice = DuckOpenRefusal.ownerMacOnly(name: t.duckName).words
        case .loading:
            showsTranscript = false; notice = nil
        case .failed:
            showsTranscript = false; notice = "\(t.duckName)'s chat couldn't be read. It will try again."
        case .ready:
            showsTranscript = true; notice = nil
        }
        composerEnabled = t.canPost && t.phase != .notShared
        switch t.composerTarget {
        case .roomMention(let name): composerMode = .roomMention(duckName: name, asOf: t.asOf)
        case .direct: composerMode = .direct(duckName: t.duckName, asOf: t.asOf)
        case .duckChat: composerMode = .steer
        }
        helper = t.composerRefusal.flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// A Duck click in a Member's Room: the read-only zoom of its card, or the words for why not. Runs `DuckOpenRoute.decide` so the Owner's
/// clicks and a Member's share one rule.
public enum MemberZoomOpen: Equatable, Sendable {
    case zoom(cardId: String, duckId: String)
    case refused(DuckOpenRefusal)

    /// `target` is what the click carried (a Duck's id or its session id); `name` the name the click showed, if any.
    public static func resolve(pond: String?, target: String, cards: [WorkCard], name: String?) -> MemberZoomOpen {
        let mine = target.isEmpty ? nil : cards.first { $0.duck.duckId == target || (!$0.duck.sessionId.isEmpty && $0.duck.sessionId == target) }
        let inputs = DuckOpenInputs(
            sessionId: mine?.duck.sessionId ?? "", duckName: name ?? mine?.duck.name ?? "That duck", duckPond: pond, pondIsNative: false,
            chatOnThisMac: false, cards: cards, memberDuckId: mine?.duck.duckId)
        switch DuckOpenRoute.decide(inputs) {
        case .memberReadOnly(let id):
            let theirs = cards.filter { $0.duck.duckId == id }
            let open = theirs.filter { !WorkCardPresentation.isSettled($0) }
            let pick = (open.isEmpty ? theirs : open).max { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
            guard let pick else { return .refused(.ownerMacOnly(name: inputs.duckName)) }
            return .zoom(cardId: pick.id, duckId: id)
        // A Member's Duck never lives on this Mac: "not on this Mac" is the Owner's Mac.
        case .cannot(.notOnThisMac(let n)): return .refused(.ownerMacOnly(name: n))
        case .cannot(let why): return .refused(why)
        case .zoom: return .refused(.ownerMacOnly(name: inputs.duckName))
        }
    }
}
