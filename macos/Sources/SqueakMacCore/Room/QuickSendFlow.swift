import Foundation

// The quick-send popup's rules (the double-tap Control popup, ushuaia/.context/mocks/quick-send). It sends ONLY to a Pond's Room:
// one `RoomClient.send` to `/native/projects/:id/room`. A "@Hazel" in the words is the whole mention: the daemon's Room rule decides
// that it reaches that Duck, the Mac never posts to a Duck's chat. Pure and window-free; the popup only draws it.

/// What goes up: a Pond, words and the attachments (the same `OutgoingAttachment`s the Room composer uploads).
public struct QuickSendPost: Sendable, Equatable {
    public var pondId: String
    public var text: String
    public var attachments: [OutgoingAttachment]
}

/// What the daemon answered, for the "Sent to <Pond> Room" line.
public struct QuickSendReceipt: Sendable, Equatable {
    public var postId: String
    public var pondId: String
    /// The names the words mention (Ducks and people the Pond knows), in order.
    public var mentioned: [String]
}

public enum QuickSendRouting {
    /// The post for what the popup holds; nil with no Pond or nothing to send. There is no other kind of target.
    public static func post(pondId: String?, text: String, attachments: QuickSendAttachments) -> QuickSendPost? {
        guard let pondId, !pondId.isEmpty, attachments.canSend(text: text) else { return nil }
        return QuickSendPost(pondId: pondId, text: text.trimmingCharacters(in: .whitespacesAndNewlines), attachments: attachments.outgoing)
    }

    /// The known names a text mentions (`@Name` at the start or after a space), first appearance first, each once.
    public static func mentioned(in text: String, names: [String]) -> [String] {
        let ns = text as NSString
        var out: [String] = []
        for r in RoomMention.chipRanges(in: text, names: names) {
            let name = ns.substring(with: NSRange(location: r.lowerBound + 1, length: r.count - 1))
            if !out.contains(name) { out.append(name) }
        }
        return out
    }

    /// Posts it to the Pond's Room: level room, the words as typed, the attachments in the Room's upload shape.
    public static func send(_ post: QuickSendPost, names: [String] = [], via room: RoomClient) async throws -> QuickSendReceipt {
        let sent = try await room.send(project: post.pondId, text: post.text, level: .room, attachments: post.attachments)
        return QuickSendReceipt(postId: sent.id, pondId: post.pondId, mentioned: mentioned(in: post.text, names: names))
    }

    /// "Hazel was mentioned", "Hazel and Priya were mentioned"; nil when nobody was.
    public static func mentionLine(_ names: [String]) -> String? {
        switch names.count {
        case 0: nil
        case 1: "\(names[0]) was mentioned"
        case 2: "\(names[0]) and \(names[1]) were mentioned"
        default: "\(names[0]), \(names[1]) and \(names.count - 2) more were mentioned"
        }
    }
}

// MARK: The Pond picker

public enum QuickSendPondList {
    public static let maxRows = 8

    public struct Row: Sendable, Equatable, Identifiable {
        public var pond: QuickSendInputs.Pond
        /// "12m ago", "Yesterday", "Mon", "Nov 28"; empty for a Pond that has never been active.
        public var age: String
        public var id: String { pond.id }
    }

    /// The daemon's order (most recently active first), narrowed by what was typed, at most eight.
    public static func rows(_ ponds: [QuickSendInputs.Pond], query: String, now: Date, calendar: Calendar = .current, locale: Locale = .current) -> [Row] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ponds.filter { q.isEmpty || $0.name.lowercased().contains(q) }.prefix(maxRows)
            .map { Row(pond: $0, age: age($0.lastActiveAt, now: now, calendar: calendar, locale: locale)) }
    }

    /// Where the popup starts: the Pond a notification is about, else the one open on screen, else the one last posted in, else the
    /// first (newest) one the daemon listed.
    public static func initial(_ ponds: [QuickSendInputs.Pond], preferred: String? = nil, open: String? = nil, last: String? = nil) -> QuickSendInputs.Pond? {
        for id in [preferred, open, last] {
            if let id, let hit = ponds.first(where: { $0.id == id }) { return hit }
        }
        return ponds.first
    }

    public static func age(_ ms: Int64, now: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
        guard ms > 0 else { return "" }
        let then = Date(timeIntervalSince1970: Double(ms) / 1000)
        let s = max(0, now.timeIntervalSince(then))
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60))m ago" }
        if s < 86_400, calendar.isDate(then, inSameDayAs: now) || s < 6 * 3600 { return "\(Int(s / 3600))h ago" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: then), to: calendar.startOfDay(for: now)).day ?? 0
        if days <= 1 { return "Yesterday" }
        let f = DateFormatter()
        f.locale = locale; f.calendar = calendar; f.timeZone = calendar.timeZone
        f.dateFormat = days < 7 ? "EEE" : "MMM d"
        return f.string(from: then)
    }
}

// MARK: @ autocomplete

public enum QuickSendMentions {
    public struct Row: Sendable, Equatable, Identifiable {
        public enum Kind: Sendable, Equatable { case duck, member }
        public var kind: Kind
        public var name: String
        public var colourSeed: String?
        /// "Working \u{00B7} 3m", "Idle 30m", "Member".
        public var status: String
        public var working: Bool
        public var id: String { (kind == .duck ? "d:" : "m:") + name }
    }

    /// The `@word` being typed at the caret (an `@` at the start or after a space, no space since). `range` is UTF-16.
    public struct Active: Sendable, Equatable {
        public var query: String
        public var range: NSRange
    }

    public static func active(in text: String, caret: Int) -> Active? {
        let ns = text as NSString
        let end = min(max(caret, 0), ns.length)
        var i = end
        while i > 0 {
            let u = ns.character(at: i - 1)
            if u == 0x40 {
                let at = i - 1
                if at > 0, !isSpace(ns.character(at: at - 1)) { return nil }
                return Active(query: ns.substring(with: NSRange(location: at + 1, length: end - at - 1)), range: NSRange(location: at, length: end - at))
            }
            if isSpace(u) { return nil }
            i -= 1
        }
        return nil
    }

    private static func isSpace(_ u: unichar) -> Bool { u == 0x20 || u == 0x0A || u == 0x09 }

    /// The rows for what was typed after the "@": the Pond's open Ducks (the daemon sent only those), then its people. A Duck's
    /// line comes from WorkState (`ducks`, by Duck id): working with how long, else idle with how long.
    public static func rows(
        prefix: String, in m: QuickSendInputs.Mentionables, ducks: [String: Work.DuckView] = [:], now: Date = Date()
    ) -> [Row] {
        let hit = m.matching(prefix)
        let ds = hit.ducks.filter(\.open).map { d -> Row in
            let view = ducks[d.id]
            let working = view?.working ?? false
            return Row(kind: .duck, name: d.name, colourSeed: d.colourSeed, status: status(view, now: now), working: working)
        }
        let ms = hit.members.map { Row(kind: .member, name: $0.name, colourSeed: nil, status: "Member", working: false) }
        return ds + ms
    }

    static func status(_ view: Work.DuckView?, now: Date) -> String {
        guard let view else { return "" }
        let secs = view.changedAt > 0 ? max(0, now.timeIntervalSince1970 - Double(view.changedAt) / 1000) : nil
        let span = secs.flatMap { Words.shortAge($0) }.map { $0 == "now" ? "now" : $0 }
        if view.working { return span.map { "Working \u{00B7} \($0)" } ?? "Working" }
        return span.map { "Idle \($0)" } ?? "Idle"
    }

    /// Every name an `@` can complete to (what the field draws as a chip).
    public static func names(_ m: QuickSendInputs.Mentionables) -> [String] { m.ducks.filter(\.open).map(\.name) + m.members.map(\.name) }

    /// The text once `name` is picked: the typed `@word` becomes `@Name ` and the caret goes after it (UTF-16).
    public static func complete(_ text: String, active: Active, with name: String) -> (text: String, caret: Int) {
        let insert = "@" + name + " "
        let out = (text as NSString).replacingCharacters(in: active.range, with: insert)
        return (out, active.range.location + (insert as NSString).length)
    }
}

// MARK: A notification's Task

/// What a Squeak notification carries so a click can open the popup on that Task's card: the Pond (its project id), the Task and the
/// kind. Opaque ids only (never text), safe in a notification's `userInfo`.
public struct NotificationWorkRef: Sendable, Equatable {
    public enum Kind: String, Sendable, Equatable { case finished, question, approval }
    public var pondId: String
    public var taskId: String
    public var kind: Kind

    public init(pondId: String, taskId: String, kind: Kind) { self.pondId = pondId; self.taskId = taskId; self.kind = kind }

    enum Field { static let pond = "workPond", task = "workTask", kind = "workKind" }

    public func userInfo() -> [String: Any] { [Field.pond: pondId, Field.task: taskId, Field.kind: kind.rawValue] }

    public static func parse(_ info: [AnyHashable: Any]) -> NotificationWorkRef? {
        guard let pond = info[Field.pond] as? String, !pond.isEmpty, let task = info[Field.task] as? String, !task.isEmpty,
              let kind = (info[Field.kind] as? String).flatMap(Kind.init(rawValue:)) else { return nil }
        return NotificationWorkRef(pondId: pond, taskId: task, kind: kind)
    }

    /// The kind a notification stands for: finished, a question, or an approval (a tool waiting on the person). A plan review or an
    /// error has no card in the popup.
    public static func kind(of event: NotificationKind) -> Kind? {
        switch event {
        case .finished: .finished
        case .question: .question
        case .blocked: .approval
        case .plan, .error: nil
        }
    }

    /// The Task a notification for the chat `sessionId` is about, from WorkState: the newest Task of that chat that is asking (a
    /// question or an approval) or done. Nil when the store knows none, so the popup opens plain.
    @MainActor
    public static func resolve(event: NotificationKind, sessionId: String, in store: WorkStore) -> NotificationWorkRef? {
        guard let kind = kind(of: event) else { return nil }
        let duckId = store.duck(sessionId: sessionId)?.id
        let mine = store.tasks.values.filter { $0.sessionId == sessionId || (duckId != nil && $0.duckId == duckId) }
            .sorted { $0.changedAt != $1.changedAt ? $0.changedAt > $1.changedAt : $0.id < $1.id }
        let pick = mine.first { t in
            switch (kind, t.status) {
            case (.finished, .done): true
            case (.question, .needsYou(.question, _)): true
            case (.approval, .needsYou(.approval, _)): true
            default: false
            }
        }
        return pick.map { NotificationWorkRef(pondId: $0.pond, taskId: $0.id, kind: kind) }
    }
}

/// What the popup shows above its field for a clicked notification, decided from the Task's card (the Room's own `WorkCard`).
public enum QuickSendTask {
    public enum Phase: Sendable, Equatable {
        /// The card is not here yet.
        case loading
        case finished
        case question
        case approval
        /// The person answered here or elsewhere: the stamp, and the popup closes shortly after.
        case acted(stamp: String)
    }

    public static func phase(_ card: WorkCard?, kind: NotificationWorkRef.Kind, me: String?) -> Phase {
        guard let card else { return .loading }
        switch card.moment {
        case .question(_, _, _, _, let answered)?:
            if let answered { return .acted(stamp: stamp(answered, card: card, me: me)) }
            return .question
        case .approval(_, _, _, let answered)?:
            if let answered { return .acted(stamp: stamp(answered, card: card, me: me)) }
            return .approval
        case .result?, .failure?, nil:
            if let d = card.decisions.last, kind != .finished, card.status != .asking { return .acted(stamp: stamp(d, card: card, me: me)) }
            return card.status == .asking ? (kind == .approval ? .approval : .question) : .finished
        }
    }

    /// "You chose Money first \u{00B7} sent to Hazel", "You allowed once \u{00B7} sent to Bean", "You denied \u{00B7} sent to Bean". Someone else's
    /// answer says their name.
    public static func stamp(_ d: WorkDecision, card: WorkCard, me: String?) -> String {
        let name = d.by.name.trimmingCharacters(in: .whitespaces)
        let who = (me != nil && (d.by.id == me || d.by.name == me)) || name.isEmpty ? "You" : name
        let what: String
        switch d.kind {
        case .answer:
            if d.choice.isEmpty { what = "answered" }
            else if case .question(_, _, let options, _, _)? = card.moment, !options.isEmpty, !options.contains(d.choice) { what = "replied \u{201C}\(d.choice)\u{201D}" }
            else { what = "chose \(d.choice)" }
        case .allow: what = "allowed once"
        case .deny: what = "denied"
        case .ship: what = "shipped it"
        case .changes: what = "asked for changes"
        case .retry: what = "retried"
        case .other: what = "answered"
        }
        let duck = card.duck.name.trimmingCharacters(in: .whitespaces)
        return duck.isEmpty ? "\(who) \(what)" : "\(who) \(what) \u{00B7} sent to \(duck)"
    }

    /// The composer starts as "@Hazel " so a reply reaches the Duck by the Room's rule.
    public static func prefill(duckName: String) -> String {
        let n = duckName.trimmingCharacters(in: .whitespaces)
        return n.isEmpty ? "" : "@\(n) "
    }

    /// The hairline line under a header: "Finished \u{00B7} Architecture review" for a done Task, else the Task's title.
    public static func subtitle(_ card: WorkCard, phase: Phase) -> String {
        switch phase {
        case .finished: "Finished \u{00B7} \(card.title)"
        default: card.title
        }
    }
}

// MARK: Capture, in plain words

public enum QuickSendCaptureFailure: Sendable, Equatable {
    /// Screen Recording is off for Squeak.
    case noPermission
    /// The app behind the popup has no window to take.
    case noWindow
    /// macOS made a picture but it could not be read.
    case unreadable
    case failed

    /// One sentence, shown under the field.
    public var sentence: String {
        switch self {
        case .noPermission: "Squeak needs Screen Recording to attach your screen. Turn it on in System Settings > Privacy & Security > Screen Recording, then try again."
        case .noWindow: "There is no window behind this one to capture. Try holding Shift to pick an area."
        case .unreadable: "Squeak could not read that capture. Try again."
        case .failed: "The capture did not work. Try again."
        }
    }
}

public enum QuickSendCaptureResult: Sendable, Equatable {
    case captured(QuickSendCapture)
    /// Esc during a region pick: nothing to say.
    case cancelled
    case failed(QuickSendCaptureFailure)

    /// What the app saw: whether it may capture at all, and what `screencapture` left (bytes, or nothing).
    public static func from(allowed: Bool, png: Data?, region: Bool, sourceApp: String?, windowFound: Bool = true) -> QuickSendCaptureResult {
        guard allowed else { return .failed(.noPermission) }
        guard windowFound || region else { return .failed(.noWindow) }
        guard let png, !png.isEmpty else { return region ? .cancelled : .failed(.failed) }
        return .captured(QuickSendCapture(mode: region ? .region : .screen, png: png, sourceApp: sourceApp))
    }
}
