import Foundation

// Small, pure rules behind the Room's quiet moments (spec 18, findings 13, 15, 16): what an answered question shows, how long a
// Drop can be taken back, and the words of a picture that did not load. The views only draw what these say.

/// Where a Duck's question stands on the card after the person answered.
public enum RoomAskAnswerState: Equatable, Sendable {
    /// Not answered yet: the buttons and the field are live.
    case ready
    /// The answer is on its way; `choice` is what the person picked (or wrote).
    case sending(choice: String)
    /// The host took it.
    case sent(choice: String)
    /// It did not go: the card is live again, with this sentence.
    case failed(String)

    public var isLocked: Bool {
        switch self { case .sending, .sent: true; case .ready, .failed: false }
    }
}

public enum RoomAskAnswer {
    /// What the person chose, in words: the option's text when the answer is one of its letters, else what they wrote.
    public static func choice(_ ask: RoomAsk, answer: String) -> String {
        ask.options.first(where: { $0.letter == answer })?.text ?? answer
    }

    /// "Sent to Pixel".
    public static func sentLine(name: String) -> String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? "Sent" : "Sent to \(n)"
    }

    /// The sentence under a restored card.
    public static func failureLine(_ reason: String) -> String {
        let r = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return r.isEmpty ? "Couldn\u{2019}t send your answer. Try again." : "Couldn\u{2019}t send your answer. \(r)"
    }

    /// nil when the host took a respond-to-question call; the failure sentence otherwise.
    public static func error(_ result: NativeActionResult) -> String? {
        switch result {
        case .done: nil
        case .refused(let r), .failed(let r): failureLine(r)
        }
    }

    /// nil when the chat's send path accepted the answer; the failure sentence otherwise (an unsure send counts: the card comes back).
    public static func error(_ result: SendResult?) -> String? {
        switch result {
        case .accepted?: nil
        case .refused(let r)?, .uncertain(let r)?, .notSent(let r)?: failureLine(r)
        case nil: failureLine("")
        }
    }
}

/// Drop on a Task card waits a few seconds so it can be taken back; nothing reaches the host before that.
public enum RoomDropUndo {
    public static let seconds = 6

    /// "Dropped \u{201C}Fix the login redirect\u{201D}".
    public static func line(title: String) -> String {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? "Task dropped" : "Dropped \u{201C}\(t)\u{201D}"
    }
}

/// A picture that could not be fetched shows a tile you can press to try again, not a grey square.
public enum RoomPictureWords {
    public static let retry = "Retry"
    public static func failedLabel(_ a: RoomAttachment) -> String { "Image, \(a.name), did not load. Retry" }
}

/// A plan card's comment button says "Sent" after a comment, and goes back to "Comment" as soon as the person types again.
public enum RoomCommentSent {
    public static func resets(on draft: String) -> Bool { !draft.isEmpty }
}
