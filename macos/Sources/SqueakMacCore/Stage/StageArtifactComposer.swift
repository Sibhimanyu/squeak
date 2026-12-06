import Foundation

// The Stage's prompt box is the Room's composer. What the person types is a Room post with the open artifact attached as context:
// the Room's router decides which Duck picks it up, so the Mac never names one (DESIGN.md: surfaces decide nothing). Pure and
// small so a test pins it: which works have a prompt box, what the context is, and what a send posts.

/// Which kinds of work show a prompt box on the Stage. Only an artifact does: Changes, Files, Memory, Terminal and the other tools
/// have none (their own screens already hold the actions). One table so a test can pin it.
public enum StagePromptBarPlan {
    public static func shows(_ kind: StageKind) -> Bool {
        switch kind {
        case .artifact: true
        case .changes, .file, .tool: false
        }
    }

    public static func shows(_ work: StageWork) -> Bool { shows(work.kind) }
}

/// What the person had open when they wrote a Room post: the daemon's `context` field of `POST /native/projects/:id/room`
/// (`{kind: "artifact" | "file" | "diff", path, title?}`).
public struct RoomPostContext: Sendable, Equatable {
    public enum Kind: String, Sendable, Equatable { case artifact, file, diff }
    public var kind: Kind
    public var path: String
    public var title: String?

    public init(kind: Kind, path: String, title: String? = nil) {
        self.kind = kind; self.path = path; self.title = title
    }

    /// The JSON the daemon reads.
    public var wire: NativeJSON {
        var fields: [String: NativeJSON] = ["kind": .string(kind.rawValue), "path": .string(path)]
        if let title, !title.isEmpty { fields["title"] = .string(title) }
        return .object(fields)
    }
}

/// Where a Stage post goes: the Pond's Room. There is no Duck parameter, so a post cannot name one except as the person's own
/// `@mention` inside the words.
public protocol RoomPostPort: Sendable {
    func post(text: String, attachments: [OutgoingAttachment], context: RoomPostContext?) async
}

public enum StageArtifactComposer {
    /// The context a post carries for the open work: the artifact, with its file name as the title; nil for any other work.
    public static func context(for work: StageWork) -> RoomPostContext? {
        guard case .artifact(_, let path) = work else { return nil }
        return RoomPostContext(kind: .artifact, path: path, title: StageBreadcrumb.title(of: work))
    }

    /// Posts `text` to the Room with the open work attached. `to` is the composer's own recipient (the Room, or a Duck or person the
    /// person picked: their name leads the words as an `@mention`, exactly as in the Room). Nothing here chooses a Duck.
    public static func send(
        text: String, to: RoomAddressee = .everyone, attachments: [OutgoingAttachment] = [], work: StageWork, via port: some RoomPostPort
    ) async {
        await port.post(text: RoomMention.roomText(text, to: to), attachments: attachments, context: context(for: work))
    }
}
