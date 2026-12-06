import Foundation

// The zoom's composer (DESIGN.md "Zoom composer"): who the words go to, said in the field's placeholder and one chip. The mode is
// INJECTED by whoever shows the zoom: the owner's live zoom steers the Duck's chat; a Member's read-only zoom posts into the Room as
// an @mention instead. Pure: the view draws what this says.

/// The inset a chat's header, transcript and composer share from the surface's edges (the Stage's bar and drawer, a Duck chat).
public enum ChatMetrics {
    public static let edgeInset: Double = 16
}

/// `fullHeight`: the surface holds the composer with no Room behind it (the Stage, a tab): no "Esc back" hint. `zoomOverlay` is kept
/// only for the composer plan's hint text, which no surface draws now.
public enum ZoomPresentation: Equatable, Sendable { case zoomOverlay, fullHeight }

public enum ZoomComposerMode: Equatable, Sendable {
    /// The words steer the Duck's own chat (or answer its open question).
    case steer
    /// The words go to the Room as an @mention of the Duck. `asOf` is when the mirrored chat was last current: set only when stale.
    case roomMention(duckName: String, asOf: Date?)
    /// A Member the Pond policy lets message the Duck: the words go to the Duck's shared thread (read-only transcript, no approvals).
    case direct(duckName: String, asOf: Date?)
}

public struct ZoomComposerPlan: Equatable, Sendable {
    public enum ChipKind: Equatable, Sendable { case steering, answering, roomMention, direct }

    public struct Input: Equatable, Sendable {
        public var mode: ZoomComposerMode
        public var duckName: String
        public var phase: ComposerPhase
        /// The chat's approvals mode when it has one.
        public var approvals: ComposerMode?
        public var timeZone: TimeZone
        public var presentation: ZoomPresentation
        /// The Pond's name ("heresay") and this person's own name: the line under the field says who can steer and who is sending.
        public var pondName: String
        public var youName: String
        /// The open question's words, when the Duck waits on an answer.
        public var question: String

        public init(
            mode: ZoomComposerMode = .steer, duckName: String, phase: ComposerPhase = .idle, approvals: ComposerMode? = nil,
            timeZone: TimeZone = .current, presentation: ZoomPresentation = .zoomOverlay, pondName: String = "", youName: String = "",
            question: String = ""
        ) {
            self.pondName = pondName; self.youName = youName; self.question = question
            self.presentation = presentation
            self.mode = mode; self.duckName = duckName; self.phase = phase; self.approvals = approvals; self.timeZone = timeZone
        }
    }

    /// Where the chip row sits: under the field while steering (and in a Room post), above it while answering, so the person
    /// reads who the words answer before typing (still 05).
    public enum TargetPosition: Equatable, Sendable { case above, below }

    public var placeholder: String
    public var chipText: String
    public var chipKind: ChipKind
    public var targetPosition: TargetPosition { chipKind == .answering ? .above : .below }
    /// "Esc back to the Room": the only hint (no ⌘L); none in a full-height tab, which has no Room to go back to.
    public var hint: String?
    /// A quiet note, only while approvals are skipped (it matters then); nil otherwise and in a Room post.
    public var approvalsNote: String?
    /// "As of 9:34": a stale mirror's note; nil when current.
    public var staleNote: String?

    public static let hintText = "Esc back to the Room"
    /// "Anyone in heresay can steer. Sending as Sibhi.": the audience and the sender; a part that is unknown is dropped. Nil in a
    /// Room post and when both are unknown.
    public var audienceNote: String?
    /// `Answers "Ship now, or wait?"` in curly quotes: only while the chip says answering and the question's words are known.
    public var answersLine: String?

    /// The Duck's own name for the chip: the card's Duck, else the roster's, never the chat's title (a title is not a name).
    public static func duckName(cardDuck: String?, rosterName: String?) -> String {
        for n in [cardDuck, rosterName] {
            if let t = n?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { return t }
        }
        return ""
    }

    static func shortened(_ text: String, limit: Int = 90) -> String {
        let t = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return t.count > limit ? String(t.prefix(limit)).trimmingCharacters(in: .whitespaces) + "\u{2026}" : t
    }

    public init(_ i: Input) {
        let own = i.duckName.trimmingCharacters(in: .whitespacesAndNewlines)
        hint = i.presentation == .zoomOverlay ? Self.hintText : nil
        switch i.mode {
        case .steer:
            let duck = own.isEmpty ? "the Duck" : own
            switch i.phase {
            case .approval, .plan, .question:
                chipKind = .answering
                chipText = "To \(duck) \u{00B7} answering"
                placeholder = ComposerPrompt.placeholder(agent: "the Duck", workspace: nil, phase: i.phase, duck: own.isEmpty ? nil : own)
            case .idle, .working:
                chipKind = .steering
                chipText = "To \(duck) \u{00B7} steering"
                placeholder = "Steer \(duck), or ask a question"
            }
            let pond = i.pondName.trimmingCharacters(in: .whitespacesAndNewlines), you = i.youName.trimmingCharacters(in: .whitespacesAndNewlines)
            let audience = [pond.isEmpty ? nil : "Anyone in \(pond) can steer.", you.isEmpty ? nil : "Sending as \(you)."].compactMap { $0 }
            audienceNote = audience.isEmpty ? nil : audience.joined(separator: " ")
            let q = Self.shortened(i.question)
            answersLine = chipKind == .answering && !q.isEmpty ? "Answers \u{201C}\(q)\u{201D}" : nil
            approvalsNote = i.approvals == .skipApprovals ? "Approvals are skipped: \(duck) runs commands and edits without asking." : nil
            staleNote = nil
        case .direct(let name, let asOf):
            let duck = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (own.isEmpty ? "the Duck" : own) : name
            chipKind = .direct
            chipText = "To \(duck)"
            placeholder = "Message \(duck)"
            approvalsNote = nil; audienceNote = nil; answersLine = nil
            staleNote = Self.stale(asOf, i.timeZone)
        case .roomMention(let name, let asOf):
            let mention = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let who = mention.isEmpty ? own : mention
            chipKind = .roomMention
            chipText = who.isEmpty ? "To Room" : "To Room \u{00B7} @\(who)"
            placeholder = who.isEmpty ? "Post to the Room" : "Post to the Room, mentioning @\(who)"
            approvalsNote = nil; audienceNote = nil; answersLine = nil
            staleNote = Self.stale(asOf, i.timeZone)
        }
    }

    private static func stale(_ asOf: Date?, _ zone: TimeZone) -> String? {
        guard let asOf else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = "H:mm"
        return "As of \(f.string(from: asOf))"
    }
}
