import Foundation

// The zoom's composer (DESIGN.md "Zoom composer"): who the words go to, said in the field's placeholder and one chip. The mode is
// INJECTED by whoever shows the zoom: the owner's live zoom steers the Duck's chat; a Member's read-only zoom posts into the Room as
// an @mention instead. Pure: the view draws what this says.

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

        public init(
            mode: ZoomComposerMode = .steer, duckName: String, phase: ComposerPhase = .idle, approvals: ComposerMode? = nil,
            timeZone: TimeZone = .current, presentation: ZoomPresentation = .zoomOverlay
        ) {
            self.presentation = presentation
            self.mode = mode; self.duckName = duckName; self.phase = phase; self.approvals = approvals; self.timeZone = timeZone
        }
    }

    public var placeholder: String
    public var chipText: String
    public var chipKind: ChipKind
    /// "Esc back to the Room": the only hint (no ⌘L); none in a full-height tab, which has no Room to go back to.
    public var hint: String?
    /// A quiet note, only while approvals are skipped (it matters then); nil otherwise and in a Room post.
    public var approvalsNote: String?
    /// "As of 9:34": a stale mirror's note; nil when current.
    public var staleNote: String?

    public static let hintText = "Esc back to the Room"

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
            approvalsNote = i.approvals == .skipApprovals ? "Approvals are skipped: \(duck) runs commands and edits without asking." : nil
            staleNote = nil
        case .direct(let name, let asOf):
            let duck = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (own.isEmpty ? "the Duck" : own) : name
            chipKind = .direct
            chipText = "To \(duck)"
            placeholder = "Message \(duck)"
            approvalsNote = nil
            staleNote = Self.stale(asOf, i.timeZone)
        case .roomMention(let name, let asOf):
            let mention = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let who = mention.isEmpty ? own : mention
            chipKind = .roomMention
            chipText = who.isEmpty ? "To Room" : "To Room \u{00B7} @\(who)"
            placeholder = who.isEmpty ? "Post to the Room" : "Post to the Room, mentioning @\(who)"
            approvalsNote = nil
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
