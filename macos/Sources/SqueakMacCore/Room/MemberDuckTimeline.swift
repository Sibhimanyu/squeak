import Foundation
import Observation

// A Member reads an Owner's Duck read-only (docs/ponds.md, "Member zoom"). The daemon finds the Duck's shared thread by its id and answers
// `GET /native/ponds/<pond>/ducks/<duckId>/timeline?after=<seq>`; this file is the Mac's data source for the zoom, never a view. The
// rows are `ThreadRow`s (the item type a Member's thread reads), the composer's way of sending is the daemon's word (`composer`).

/// What the daemon says about how the Member's composer sends.
public struct ZoomComposerWire: Sendable, Equatable, Decodable {
    public enum Mode: String, Sendable, Equatable { case roomMention = "room-mention", direct }

    public var mode: Mode
    /// `@Name` a Room post starts with.
    public var mention: String
    /// False: this person may not post at all (a Viewer); the composer stays shut and says `refusal`.
    public var canPost: Bool
    /// The Pond policy's own sentence when the composer is in Room mode or shut.
    public var refusal: String?

    enum CodingKeys: String, CodingKey { case mode, mention, canPost, refusal }

    public init(mode: Mode = .roomMention, mention: String = "", canPost: Bool = true, refusal: String? = nil) {
        self.mode = mode; self.mention = mention; self.canPost = canPost; self.refusal = refusal
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = Mode(rawValue: c.lenient(String.self, .mode) ?? "") ?? .roomMention
        mention = c.lenient(String.self, .mention) ?? ""
        canPost = c.lenient(Bool.self, .canPost) ?? true
        refusal = c.lenient(String.self, .refusal)
    }
}

/// One answer of the Member timeline route.
public struct MemberZoomPage: Sendable, Equatable, Decodable {
    public var threadId: String
    public var events: [ThreadEvent]
    public var lastSeq: Int
    public var composer: ZoomComposerWire?
    /// Set while the Owner's Mac is away: when it last published this chat.
    public var asOf: Date?
    public var ownerOffline: Bool
    /// The daemon's sentence for it ("Dana's Mac is offline. Showing the chat as of 10:42."); shown as is.
    public var asOfLine: String?

    enum CodingKeys: String, CodingKey { case threadId, events, lastSeq, composer, asOf, ownerOffline, asOfLine }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        threadId = try c.decode(String.self, forKey: .threadId)
        events = c.list(ThreadEvent.self, .events)
        lastSeq = c.lenient(Int.self, .lastSeq) ?? events.map(\.seq).max() ?? 0
        composer = c.lenient(ZoomComposerWire.self, .composer)
        asOf = PondTime.decode(c, .asOf)
        ownerOffline = c.lenient(Bool.self, .ownerOffline) ?? false
        asOfLine = c.lenient(String.self, .asOfLine)
    }

    public init(threadId: String, events: [ThreadEvent], lastSeq: Int, composer: ZoomComposerWire? = nil, asOf: Date? = nil, ownerOffline: Bool = false, asOfLine: String? = nil) {
        self.threadId = threadId; self.events = events; self.lastSeq = lastSeq; self.composer = composer
        self.asOf = asOf; self.ownerOffline = ownerOffline; self.asOfLine = asOfLine
    }
}

public protocol MemberZoomLoading: Sendable {
    func timeline(pond: String, duckId: String, after: Int) async throws -> MemberZoomPage
}

extension PondsClient: MemberZoomLoading {
    /// `GET /native/ponds/<pond>/ducks/<duckId>/timeline?after=<seq>`: 404 when that Duck's chat is not shared.
    public func timeline(pond: String, duckId: String, after: Int) async throws -> MemberZoomPage {
        let path = "/native/ponds/\(NativeHostClient.id(pond))/ducks/\(NativeHostClient.id(duckId))/timeline?after=\(max(0, after))"
        return try decode(MemberZoomPage.self, try await host.call("GET", path))
    }
}

/// Where a zoom's composer sends.
public enum ZoomComposerTarget: Sendable, Equatable {
    /// The Owner's own Duck: the local chat session, as it always was.
    case duckChat
    /// A Member's default: a Room post that @mentions the Duck (`duckName` without the @).
    case roomMention(duckName: String)
    /// A Member the Pond policy lets message the Duck: the Duck's shared thread.
    case direct(threadId: String)

    /// The target for a Member, from the daemon's `composer`. Without an answer (not read yet) it is the Room, the safe default.
    public static func member(composer: ZoomComposerWire?, duckName: String, threadId: String?) -> ZoomComposerTarget {
        if let composer, composer.mode == .direct, composer.canPost, let threadId, !threadId.isEmpty { return .direct(threadId: threadId) }
        let mention = composer?.mention.trimmingCharacters(in: CharacterSet(charactersIn: "@ ")) ?? ""
        return .roomMention(duckName: mention.isEmpty ? duckName : mention)
    }

    /// What goes to the Room for `typed`: the @mention first, once.
    public func roomText(_ typed: String) -> String {
        guard case .roomMention(let name) = self else { return typed }
        let tag = "@\(name)"
        let trimmed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.lowercased().hasPrefix(tag.lowercased()) ? trimmed : "\(tag) \(trimmed)"
    }
}

/// The two sends a Member's composer has, as closures so a test needs no host.
public struct ZoomComposerSend: Sendable {
    public var room: @Sendable (_ pond: String, _ text: String) async throws -> Void
    public var direct: @Sendable (_ pond: String, _ thread: String, _ text: String) async throws -> PondSendResult

    public init(
        room: @escaping @Sendable (String, String) async throws -> Void,
        direct: @escaping @Sendable (String, String, String) async throws -> PondSendResult
    ) { self.room = room; self.direct = direct }

    /// The existing Member clients: the Room post (`RoomClient.queue`) and the thread message (`PondsClient.send`, queued behind the turn).
    public init(host: NativeHostClient) {
        let rooms = RoomClient(host: host, member: true), ponds = PondsClient(host: host)
        self.init(
            room: { pond, text in _ = try await rooms.queue(pond: pond, text: text) },
            direct: { pond, thread, text in try await ponds.send(pond: pond, thread: thread, text: text, mode: .queue) })
    }
}

/// A Member's read-only copy of one Duck's chat: loads and pages the route, keeps the rows, and says how the composer sends.
@MainActor @Observable
public final class MemberDuckTimeline {
    public enum Phase: Equatable, Sendable { case loading, ready, notShared, failed }

    public let pond: String
    public let duckId: String
    public let duckName: String
    /// Always true: nothing a Member does here changes the Duck's chat.
    public let readOnly = true

    public private(set) var phase: Phase = .loading
    public private(set) var events: [ThreadEvent] = []
    public private(set) var rows: [ThreadRow] = []
    public private(set) var threadId: String?
    public private(set) var composer: ZoomComposerWire?
    /// The Owner's Mac is away: the chat is as of this time. nil while it is on.
    public private(set) var asOf: Date?
    /// The daemon's sentence to show for `asOf`.
    public private(set) var asOfLine: String?
    private var replica = PondReplica()

    private let loader: any MemberZoomLoading
    private let sender: ZoomComposerSend
    private var poller: Task<Void, Never>?

    public init(pond: String, duckId: String, duckName: String, loader: any MemberZoomLoading, sender: ZoomComposerSend) {
        self.pond = pond; self.duckId = duckId; self.duckName = duckName; self.loader = loader; self.sender = sender
    }

    /// How the composer sends now.
    public var composerTarget: ZoomComposerTarget { .member(composer: composer, duckName: duckName, threadId: threadId) }

    /// Why the composer is in Room mode or shut (the Pond policy's sentence); nil when a direct message is allowed.
    public var composerRefusal: String? { composer?.refusal }

    /// False for a Viewer: the composer stays shut and says `composerRefusal`.
    public var canPost: Bool { composer?.canPost ?? true }

    /// Reads everything newer than what is held, a page at a time. Safe to call again at any time (a refresh, a stream notice).
    public func refresh() async {
        for _ in 0..<20 {
            let page: MemberZoomPage
            do {
                page = try await loader.timeline(pond: pond, duckId: duckId, after: ThreadTimeline.resumeSeq(events))
            } catch NativeHostError.http(404, _) {
                phase = .notShared
                return
            } catch {
                // What was read stays on screen; only a first read that failed says so.
                if events.isEmpty { phase = .failed }
                return
            }
            threadId = page.threadId
            composer = page.composer ?? composer
            asOf = page.ownerOffline ? page.asOf : nil
            asOfLine = page.ownerOffline ? page.asOfLine : nil
            if page.events.isEmpty { replica.settle(); rebuild(); phase = .ready; return }
            events = ThreadTimeline.merge(events, page.events)
            replica.ingest(page.events)
            if page.lastSeq <= ThreadTimeline.resumeSeq(events) { replica.settle(); rebuild(); phase = .ready; return }
            rebuild()
        }
        phase = .ready
    }

    private func rebuild() { rows = ThreadTimeline.rows(events, replica: replica, starter: "") }

    /// Reads now, then every `interval` until `stop()`. A modest interval: the Pond's own stream is the fast path, this is the floor.
    public func start(interval: Duration = .seconds(4)) {
        guard poller == nil else { return }
        poller = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: interval)
            }
        }
    }

    public func stop() { poller?.cancel(); poller = nil }

    /// Sends what the Member typed the way the daemon allows: a Room post @mentioning the Duck, or straight to its thread.
    public func send(_ typed: String) async throws {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, canPost else { return }
        switch composerTarget {
        case .duckChat: return
        case .roomMention: try await sender.room(pond, composerTarget.roomText(text))
        case .direct(let thread): _ = try await sender.direct(pond, thread, text)
        }
    }
}

/// What the zoom reads and where its composer sends, for one card's Duck.
public enum ZoomTimelineSource {
    /// The Owner's Duck: the local chat session, read and sent as it always was.
    case duckChat(sessionId: String)
    /// A Member: a read-only copy through the Pond.
    case member(MemberDuckTimeline)

    public var readOnly: Bool { if case .member = self { true } else { false } }
}

public enum ZoomSources {
    /// The one hook the zoom view calls: the Owner's card reads its local session, a Member's reads `MemberDuckTimeline` (call `start()`
    /// when the zoom appears and `stop()` when it leaves). Draw `asOfLine` when it is set and the composer from `composerTarget`.
    @MainActor
    public static func zoomSource(
        for card: WorkCard, member: Bool, pond: String, loader: any MemberZoomLoading, sender: ZoomComposerSend
    ) -> ZoomTimelineSource {
        guard member else { return .duckChat(sessionId: card.duck.sessionId) }
        return .member(MemberDuckTimeline(pond: pond, duckId: card.duck.duckId, duckName: card.duck.name, loader: loader, sender: sender))
    }
}
