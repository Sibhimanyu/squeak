import Foundation

/// Every way into the Stage, as the work and origin to open it with (`StageState.open`). Pure: the app passes what it knows (the
/// Pond, the Duck's session, the Stream) and carries the result out. The Duck on the bar is the one the work came from, which the
/// caller already holds.
public struct StageEntry: Sendable, Equatable {
    public var work: StageWork
    public var origin: StageOrigin

    public init(_ work: StageWork, origin: StageOrigin) { self.work = work; self.origin = origin }

    /// A card's artifact chip or thumbnail: the artifact it names, in the Pond.
    public static func artifactChip(_ artifact: WorkArtifact, pond: String, origin: StageOrigin) -> StageEntry {
        StageEntry(.artifact(pond: pond, path: artifact.openPath), origin: origin)
    }

    /// A card's file chip. An edited file opens as that Duck's change (through its Stream when it has one); a file the Duck only
    /// read opens as the file under `root`. A card with no session has no changes to read, so it falls to the file.
    public static func fileChip(
        _ file: WorkFile, duckSessionId: String, stream: TabStream? = nil, root: String, origin: StageOrigin
    ) -> StageEntry {
        if file.edited, !duckSessionId.isEmpty {
            return StageEntry(.changes(session: duckSessionId, path: file.path, stream: stream), origin: origin)
        }
        return StageEntry(.file(root: root, path: file.path), origin: origin)
    }

    /// A file chip on a Room card names the file, not its path: an edited one opens that Duck's changes (all of them, the file among
    /// them); nil for a file only read, or a card with no chat.
    public static func cardFileChip(_ file: WorkFile, duckSessionKey: String, origin: StageOrigin) -> StageEntry? {
        guard file.edited, !duckSessionKey.isEmpty else { return nil }
        return StageEntry(.changes(session: duckSessionKey, path: nil, stream: nil), origin: origin)
    }

    /// A rail tool's Expand: the item picked in its popout when there is one (its work), else the tool's own list.
    public static func railExpand(_ tool: RailTool, picked: TabItem? = nil, origin: StageOrigin) -> StageEntry {
        if let picked, let work = StageWork(picked) { return StageEntry(work, origin: origin) }
        return StageEntry(.tool(tool), origin: origin)
    }

    /// A path linked in a chat (a Duck's message): the artifact at that path, coming from that chat.
    public static func chatArtifact(path: String, pond: String, chatSessionKey: String) -> StageEntry {
        StageEntry(.artifact(pond: pond, path: path), origin: .chat(sessionKey: chatSessionKey))
    }

    /// A click on a file chip (an image, PDF or document): Squeak's viewer, in the Stage. Nil for a file only the system can open.
    public static func imageChip(path: String, pond: String, origin: StageOrigin) -> StageEntry? {
        guard ImageChipOpen.route(path: path) == .pondTab else { return nil }
        return StageEntry(.artifact(pond: pond, path: path), origin: origin)
    }
}
