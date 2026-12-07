import Foundation

// Every way into the Stage, as ONE table, and what Esc does on the way out. Pure: the app passes what it knows and carries the
// result out (DESIGN.md: surfaces decide nothing). `StageEntry` builds the work; this picks the origin. No Duck is guessed here:
// the bar's Duck is only the one the work itself names.

/// What the window shows at the moment something asks for the Stage: it decides the origin (where Esc goes back to).
public struct StageContext: Sendable, Equatable {
    /// The Duck zoomed in the Room, as its session key.
    public var zoomedSessionKey: String?
    /// The chat page on screen (outside the Room), as its session key.
    public var chatSessionKey: String?
    /// The Room is the page shown (not the Dashboard).
    public var roomShown: Bool
    /// The Pond the Stage opens over; a file that is an artifact (a picture, PDF, document, page, canvas) opens as that Pond's artifact.
    public var pond: String?

    public init(zoomedSessionKey: String? = nil, chatSessionKey: String? = nil, roomShown: Bool = false, pond: String? = nil) {
        self.zoomedSessionKey = zoomedSessionKey.flatMap { $0.isEmpty ? nil : $0 }
        self.chatSessionKey = chatSessionKey.flatMap { $0.isEmpty ? nil : $0 }
        self.roomShown = roomShown
        self.pond = pond.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Where Esc comes back to: the zoom (it is on top), else the chat page, else the Room, else the Dashboard.
    public var origin: StageOrigin {
        if let key = zoomedSessionKey { return .zoom(sessionKey: key) }
        if let key = chatSessionKey { return .chat(sessionKey: key) }
        return roomShown ? .room : .dashboard
    }
}

/// An entry point of the app, by name. `StageRouting.entry` is its row in the table.
public enum StageWay: Sendable, Equatable {
    /// `Navigator.openItem`: a tab item asked for. Artifact, file and diff items open the Stage; a tool or Memory item stays a pin.
    case navigatorItem(TabItem)
    /// `AppModel.openArtifact` / `openCanvas`: a canvas, image, PDF or document of a Pond.
    case artifact(pond: String, path: String)
    /// `AppModel.openImage`: a picture or document chip (`ImageChipOpen`); nil for a file only the system can open.
    case imageChip(path: String, pond: String)
    /// `AppModel.openPondDiff`: one file's diff, or every change when `path` is nil.
    case pondDiff(session: String, path: String?, stream: TabStream?)
    /// `AppModel.openPondFile`.
    case pondFile(root: String, path: String)
    /// The Room card's artifact chip (`PondRoomView.openArtifact`).
    case roomArtifactChip(WorkArtifact, pond: String)
    /// The Room card's file chip: an edited file opens that Duck's changes (`duckSessionKey` is its chat's key); a file the Duck only
    /// read has no path to open (the chip carries its name), so it stays a label.
    case roomFileChip(WorkFile, duckSessionKey: String)
    /// A rail tool's Expand, with the item picked in its popout when there is one.
    case railExpand(RailTool, picked: TabItem?)
    /// A path linked in a Duck's chat message.
    case chatLink(path: String, pond: String, chatSessionKey: String)
    /// A Stream's page (a sidebar Stream row, the Dashboard's Streams card, the Streams tool): `project` is the native project id.
    case streamPage(project: String, streamId: String, name: String)
}

public enum StageRouting {
    /// The row for `way`: the work and origin to open the Stage with; nil when the Stage does not take it (a task, a tool that stays
    /// a pin, a file only the system opens, a tool with no full view), and the caller keeps its old path.
    public static func entry(_ way: StageWay, context: StageContext) -> StageEntry? {
        guard var entry = rawEntry(way, context: context) else { return nil }
        entry.work = canvasWork(entry.work, pond: context.pond)
        return entry
    }

    /// Every artifact opens in the canvas viewer: a picture, PDF, document, slide deck, page or canvas reached as a FILE (the Files tree,
    /// a file chip, a Duck's "show") is the Pond's artifact at that path, so there is one viewer and one kind for them. A file the
    /// viewer cannot draw (code, data) stays a file; so does any work when the Pond is not known.
    public static func canvasWork(_ work: StageWork, pond: String?) -> StageWork {
        guard case .file(let root, let path) = work, let pond, !pond.isEmpty, ImageChipOpen.route(path: path) == .pondTab else { return work }
        let absolute = path.hasPrefix("/") ? path : (root as NSString).appendingPathComponent(path)
        return .artifact(pond: pond, path: absolute)
    }

    private static func rawEntry(_ way: StageWay, context: StageContext) -> StageEntry? {
        let origin = context.origin
        switch way {
        case .navigatorItem(let item):
            guard opensInStage(item), let work = StageWork(item) else { return nil }
            return StageEntry(work, origin: origin)
        case .artifact(let pond, let path):
            return StageEntry(.artifact(pond: pond, path: path), origin: origin)
        case .imageChip(let path, let pond):
            return StageEntry.imageChip(path: path, pond: pond, origin: origin)
        case .pondDiff(let session, let path, let stream):
            return StageEntry(.changes(session: session, path: path, stream: stream), origin: origin)
        case .pondFile(let root, let path):
            return StageEntry(.file(root: root, path: path), origin: origin)
        case .roomArtifactChip(let artifact, let pond):
            return StageEntry.artifactChip(artifact, pond: pond, origin: origin)
        case .roomFileChip(let file, let key):
            return StageEntry.cardFileChip(file, duckSessionKey: key, origin: origin)
        case .railExpand(let tool, let picked):
            // Tasks and People are popout-only: no full view of their own here (a picked task is still the Tasks list).
            let entry = StageEntry.railExpand(tool, picked: picked, origin: origin)
            return entry.work.tabItem == nil ? nil : entry
        case .streamPage(let project, let id, let name):
            return StageEntry(.stream(project: project, id: id, name: name), origin: origin)
        case .chatLink(let path, let pond, let chatKey):
            // A link in the zoomed Duck's chat comes back to the zoom; one in a chat page, to that chat.
            let entry = StageEntry.chatArtifact(path: path, pond: pond, chatSessionKey: chatKey)
            return context.zoomedSessionKey == nil ? entry : StageEntry(entry.work, origin: origin)
        }
    }

    /// Items that open the Stage (a plain click never opens a tab); the rest are pins or popouts.
    public static func opensInStage(_ item: TabItem) -> Bool {
        switch item.kind {
        case .artifact, .file, .diff, .reviewAll: true
        case .tool, .notebook, .task, .duck: false
        }
    }

    // MARK: The Duck on the bar

    /// The Duck a work names by itself: a Duck's changes are that Duck's. Nothing else picks one: not the most recent, not the busiest.
    public static func duck(of work: StageWork) -> String? { work.session }

    // MARK: Leaving

    /// What the window does once the Stage has closed, from `StageEscape.closed(origin)`.
    public enum Landing: Sendable, Equatable {
        /// The Room, as it was.
        case room
        /// The Duck zooms again in its Room.
        case rezoom(sessionKey: String)
        case dashboard
        /// The chat page the Stage was opened from.
        case chat(sessionKey: String)
    }

    public static func landing(after origin: StageOrigin) -> Landing {
        switch origin {
        case .room: .room
        case .zoom(let key): .rezoom(sessionKey: key)
        case .dashboard: .dashboard
        case .chat(let key): .chat(sessionKey: key)
        }
    }
}
