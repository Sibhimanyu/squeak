import Foundation

// The logic of `ItemComposer` (spec 25.12): the one composer a person writes to a Duck with while looking at an item (a
// canvas, a file, an image, changes, an expanded tool), docked under the item. Spec 27.8 hosts the same composer in a
// floating glass Quick message panel, so nothing here knows which host draws it: the host is a style, never a rule.
//
// Pure, and the surface only draws it. Who the message goes to and whether it may go come from what the daemon says about
// the Duck (`PondDuck`: open, its chat, its `chatStatus`) and its chat (`ChatsRules.canSend`); the view adds nothing.

/// Where the composer is drawn. The rules are the same in both; only the target line and the send keys differ.
public enum ItemComposerHost: Sendable, Equatable {
    /// Docked under an item tab: "To Upma".
    case docked
    /// The floating glass Quick message panel (27.8): "To Poppy \u{00B7} StuTalk", the Pond muted after the Duck.
    case floating

    /// The keys under the field, inside the panel (27.10); the docked composer draws none.
    public var hint: String? {
        switch self {
        case .docked: nil
        case .floating: "\u{21A9} send \u{00B7} \u{2318}\u{21A9} send and open chat \u{00B7} esc close"
        }
    }
}

/// How a message reaches the Duck, decided by the daemon's verdicts for this person in this Pond (`me.can`, ADR 0006), never by a
/// role: `message-duck` allowed (an Owner, or a Member under `reachDucks: direct`) goes straight into the Duck's chat, as typing in
/// its own composer does; otherwise `post-room` allowed puts it in the Room as a message to the Duck, which picks it up (spec 21);
/// neither: nothing may be sent. No verdicts yet (the Pond page not read) keeps the Room path, which is what the composer did.
public enum ItemComposerRoute: Sendable, Equatable {
    case direct, room, none

    public static func of(_ can: PondCan) -> ItemComposerRoute {
        if can.verdicts == nil { return .room }
        if can.allows(.messageDuck) { return .direct }
        if can.allows(.postRoom) { return .room }
        return .none
    }
}

/// A Duck as the composer sees it: the daemon's `PondDuck` plus the one thing only the chat knows, whether it takes a message.
public struct ItemComposerDuck: Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var pondId: String
    public var pondName: String
    /// The Duck's chat (host session id); nil for a Duck with none yet.
    public var sessionId: String?
    public var isOpen: Bool
    public var activity: PondDuckActivity
    /// The daemon's `chatStatus` words for the chat, when it has some.
    public var statusLine: String?
    /// `ChatsRules.canSend` of the Duck's chat: it offers sending and says where the reply goes. False with no chat.
    public var chatTakesMessages: Bool
    public var colourSeed: String
    public var createdAt: Int64?
    public var lastActiveAt: Int64?

    public init(
        id: String, name: String, pondId: String, pondName: String, sessionId: String?, isOpen: Bool = true,
        activity: PondDuckActivity = .idle, statusLine: String? = nil, chatTakesMessages: Bool = true,
        colourSeed: String? = nil, createdAt: Int64? = nil, lastActiveAt: Int64? = nil
    ) {
        self.id = id; self.name = name; self.pondId = pondId; self.pondName = pondName; self.sessionId = sessionId
        self.isOpen = isOpen; self.activity = activity; self.statusLine = statusLine
        self.chatTakesMessages = chatTakesMessages; self.colourSeed = colourSeed ?? id
        self.createdAt = createdAt; self.lastActiveAt = lastActiveAt
    }

    /// From the roster's Duck. `chatTakesMessages` is the chat's rule, read by the caller from the session.
    public init(_ duck: PondDuck, pondId: String, pondName: String, chatTakesMessages: Bool) {
        self.init(
            id: duck.id, name: duck.name, pondId: pondId, pondName: pondName, sessionId: duck.currentSessionId, isOpen: duck.isOpen,
            activity: duck.activity, statusLine: duck.statusLine, chatTakesMessages: chatTakesMessages && duck.currentSessionId != nil,
            colourSeed: duck.colourSeed, createdAt: duck.createdAt, lastActiveAt: duck.lastActiveAt)
    }

    /// A message may be sent to it: open, with a chat that takes one.
    public var canReceive: Bool { isOpen && sessionId != nil && chatTakesMessages }
    /// Newest first: the time it was last active, else created.
    var recency: Int64 { max(lastActiveAt ?? 0, createdAt ?? 0) }
}

/// Where a message goes. The composer names it in the target line and the daemon-fed `canReceive` decides sending.
public enum ItemComposerTarget: Sendable, Equatable {
    case duck(ItemComposerDuck)
    /// "New Duck in <Pond>" (the starter of 27.8; here it only says nothing can be sent until one is made).
    case newDuck(pondId: String, pondName: String)
    /// "The Room" of a Pond (27.8): a message to everyone in it, through the Room post path (the docked composer's `.room` route).
    case room(pondId: String, pondName: String)

    public var duck: ItemComposerDuck? { if case .duck(let d) = self { d } else { nil } }

    /// The Pond the message lands in.
    public var pondId: String {
        switch self {
        case .duck(let d): d.pondId
        case .newDuck(let id, _), .room(let id, _): id
        }
    }

    /// "To Upma" docked; "To Poppy \u{00B7} StuTalk" floating (the Pond follows, muted by the view). Never an agent tag.
    public func line(host: ItemComposerHost) -> String {
        switch self {
        case .duck(let d): host == .floating ? "To \(d.name) \u{00B7} \(d.pondName)" : "To \(d.name)"
        case .newDuck(_, let pond): "New Duck in \(pond)"
        case .room(_, let pond): host == .floating ? "To The Room \u{00B7} \(pond)" : "To The Room"
        }
    }

    /// The one placeholder line of the field: the Duck, said once.
    public func placeholder(host: ItemComposerHost) -> String {
        switch self {
        case .duck(let d): host == .floating ? "Message \(d.name)\u{2026}" : "Ask \(d.name) about this\u{2026}"
        case .newDuck(_, let pond): "No Duck in \(pond) yet"
        case .room: "Message the Room\u{2026}"
        }
    }

    /// The words of the line the view draws strongly (the Duck's name) and the part drawn muted (the Pond), so a floating
    /// host can colour them apart without parsing `line`.
    public func lineParts(host: ItemComposerHost) -> (lead: String, muted: String?) {
        switch self {
        case .duck(let d): host == .floating ? ("To \(d.name)", d.pondName) : ("To \(d.name)", nil)
        case .newDuck(_, let pond): ("New Duck in \(pond)", nil)
        case .room(_, let pond): host == .floating ? ("To The Room", pond) : ("To The Room", nil)
        }
    }
}

public enum ItemComposerTargeting {
    /// Who the composer addresses: a pick of the person while that Duck is still around, else the Duck that made or opened
    /// the item, else the Duck whose tab the item was opened from, else the last Duck talked to in this Pond. With none of them,
    /// the newest Duck that can take a message; with no Duck at all, a new one. A Duck that cannot receive stays the target
    /// when it is the person's own pick or the item's own Duck (Send then says why not), never quietly swapped for another.
    public static func resolve(
        pondId: String, pondName: String, ducks: [ItemComposerDuck], picked: String? = nil, owner: String? = nil,
        openedFrom: String? = nil, lastTalkedTo: String? = nil
    ) -> ItemComposerTarget {
        let here = ducks.filter { $0.pondId == pondId }
        func found(_ id: String?) -> ItemComposerDuck? { id.flatMap { id in here.first { $0.id == id } } }
        if let d = found(picked) { return .duck(d) }
        if let d = found(owner) { return .duck(d) }
        if let d = found(openedFrom), d.canReceive { return .duck(d) }
        if let d = found(lastTalkedTo), d.canReceive { return .duck(d) }
        if let d = here.filter(\.canReceive).max(by: { $0.recency < $1.recency }) { return .duck(d) }
        return .newDuck(pondId: pondId, pondName: pondName)
    }

    /// The Ducks the target menu lists: every Duck of the Pond, open ones first, newest first inside each.
    public static func choices(pondId: String, ducks: [ItemComposerDuck]) -> [ItemComposerDuck] {
        let here = ducks.filter { $0.pondId == pondId }
        return here.enumerated().sorted { a, b in
            if a.element.isOpen != b.element.isOpen { return a.element.isOpen }
            if a.element.recency != b.element.recency { return a.element.recency > b.element.recency }
            return a.offset < b.offset
        }.map(\.element)
    }
}

/// What the person is looking at, offered with the message as a chip that can be removed (spec 25: "the canvas and its
/// selected artboards or element, the file and its selected lines, the image"; 27.9 adds selected text, a window and a screenshot).
public struct ItemContextChip: Sendable, Equatable, Identifiable {
    public enum Kind: String, Sendable, Equatable { case canvas, file, lines, image, changes, tool, text, window, screenshot }
    public var id: String
    public var kind: Kind
    /// The chip's words: "Landing page \u{00B7} Hero, Footer", "Sidebar.swift \u{00B7} lines 12\u{2013}30".
    public var label: String
    /// What the label stands for when it is too long to draw whole: the selected text, a page's address. The Duck reads it
    /// under the label as a quote; the chip only draws the label.
    public var detail: String?

    public init(id: String? = nil, kind: Kind, label: String, detail: String? = nil) {
        self.kind = kind; self.label = label; self.detail = detail; self.id = id ?? "\(kind.rawValue):\(label)"
    }
}

/// What a send hands to the host: the words as the Duck reads them (the context chips first), the attachments, who, and
/// whether the person asked to land in the Duck's chat afterwards (\u{2318}\u{21A9}).
public struct ItemComposerSend: Sendable, Equatable {
    /// The Duck it goes to; nil for a message to the Pond's Room.
    public var target: ItemComposerDuck?
    public var pondId: String
    public var text: String
    public var attachments: [OutgoingAttachment]
    public var context: [ItemContextChip]
    public var opensChat: Bool
    /// What the composer remembers as "sent to": the Duck's id, or the Room's pick (`QuickMessageTargeting.roomPick`).
    public var sentToId: String { target?.id ?? QuickMessageTargeting.roomPick(pondId) }
    /// `.direct` or `.room`; a send is never built for `.none`.
    public var route: ItemComposerRoute
}

/// The composer's whole state, pure. `ItemComposerModel` (the Mac target) holds one and the view draws it.
public struct ItemComposerState: Sendable, Equatable {
    public var host: ItemComposerHost
    public var target: ItemComposerTarget
    public var text = ""
    public private(set) var attachments = RoomAttachmentDraft()
    public private(set) var chips: [ItemContextChip]
    /// The dictation controller is listening or transcribing: Send waits, as in every composer.
    public var dictating = false
    /// What the daemon's verdicts say about reaching Ducks here; the view hands over `PondCan`, never a role.
    public var can: PondCan

    public init(host: ItemComposerHost, target: ItemComposerTarget, chips: [ItemContextChip] = [], can: PondCan = PondCan()) {
        self.host = host; self.target = target; self.chips = chips; self.can = can
    }

    /// The route this send takes: the daemon's word, never changed by what is attached (a message lands where the line says).
    public var route: ItemComposerRoute {
        // The Room is only ever a post: allowed by `post-room` (or no verdicts yet), else nothing may be sent.
        if case .room = target { return can.verdicts == nil || can.allows(.postRoom) ? .room : .none }
        return ItemComposerRoute.of(can)
    }

    // MARK: Attachments (the Room composer's list, unchanged)

    /// The tray's list, as the view holds it (the tray owns thumbnails and file reading; this decides what may be sent).
    public mutating func setAttachments(_ draft: RoomAttachmentDraft) { attachments = draft }
    public mutating func updateAttachments(_ change: (inout RoomAttachmentDraft) -> Void) { change(&attachments) }

    // MARK: Chips: offered, removable, never added by this state on its own

    public mutating func offer(_ chip: ItemContextChip) {
        guard !chips.contains(where: { $0.id == chip.id }) else { return }
        chips.append(chip)
    }
    public mutating func removeChip(_ id: String) { chips.removeAll { $0.id == id } }
    /// The item changed (another tab, a new selection): its chips replace the old ones; the person's words stay.
    public mutating func replaceChips(_ new: [ItemContextChip]) { chips = new }

    // MARK: Sending

    /// Why Send is off, in words for the tooltip and VoiceOver; nil when it may send.
    public var disabledReason: String? {
        switch target {
        case .newDuck(_, let pond): return "There is no Duck in \(pond) yet."
        case .room:
            // The Room takes a post, never a direct send: the daemon's sentence when this person may not post.
            if route == .none { return can.reason(.postRoom) ?? "You can read this Pond but not post in its Room." }
            if dictating { return "Dictation is still listening." }
            if attachments.preparing > 0 { return "Pictures are still being read." }
            if !attachments.canSend(text: text) { return "Write a message first." }
            return nil
        case .duck(let d):
            if !d.isOpen { return "\(d.name) is closed." }
            if d.sessionId == nil { return "\(d.name) has no chat yet." }
            if !d.chatTakesMessages { return "\(d.name) can't take a message right now." }
        }
        if ItemComposerRoute.of(can) == .none {
            return can.reason(.postRoom) ?? can.reason(.messageDuck) ?? "You can read this Pond but not send in it."
        }
        // The Duck's own chat carries pictures (saved in its folder, named in the message) but not other files.
        if route == .direct, !attachments.files.isEmpty {
            return "Files can\u{2019}t go straight into a chat yet: remove them, or attach pictures only."
        }
        if dictating { return "Dictation is still listening." }
        if attachments.preparing > 0 { return "Pictures are still being read." }
        if !attachments.canSend(text: text) { return "Write a message first." }
        return nil
    }

    public var canSend: Bool { disabledReason == nil }

    /// The send for the host, or nil when it may not go. `opensChat` is \u{2318}\u{21A9}.
    public func send(opensChat: Bool = false) -> ItemComposerSend? {
        guard canSend else { return nil }
        let duck: ItemComposerDuck?
        switch target {
        case .duck(let d): duck = d
        case .room: duck = nil
        case .newDuck: return nil
        }
        return ItemComposerSend(
            target: duck, pondId: target.pondId, text: ItemComposerMessage.body(text, context: chips), attachments: attachments.items, context: chips,
            opensChat: opensChat, route: route)
    }

    /// After a successful send: the words and attachments go; the chips stay while the item is still what is looked at.
    public mutating func sent() {
        text = ""
        attachments.clear()
    }

    public var targetLine: String { target.line(host: host) }
}

public enum ItemComposerMessage {
    /// The words the Duck reads: a neutral first line per chip ("Looking at: ..."), a blank line, then what was typed.
    /// With no chips, the typed text exactly.
    public static func body(_ text: String, context: [ItemContextChip]) -> String {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !context.isEmpty else { return typed }
        let lines = context.map { chip in
            var line = "Looking at: \(chip.label)"
            if let detail = chip.detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty {
                line += "\n" + detail.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }.joined(separator: "\n")
            }
            return line
        }.joined(separator: "\n")
        return typed.isEmpty ? lines : lines + "\n\n" + typed
    }
}

/// The strip above the docked composer: "Upma is working\u{2026}", its short reply and Open chat. Read from the Duck's daemon
/// status; the Mac keeps the item on screen and the Duck's detail stays in its chat.
public struct ItemComposerProgress: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        case sending
        case working
        case needsYou
        case replied
    }
    public var phase: Phase
    public var text: String
    /// Open chat is offered for everything but a bare send in flight.
    public var offersOpenChat: Bool
    /// The strip fades after this long once the Duck has replied; nil while it is still going.
    public var hidesAfter: TimeInterval?

    /// `sentTo` is the Duck the last message from this composer went to (nil: none sent, or the strip was dismissed);
    /// `reply` the short reply the host reports for the Duck's turn. The strip only follows a message sent from here.
    public static func make(duck: ItemComposerDuck?, sentTo: String?, reply: String?) -> ItemComposerProgress? {
        guard let duck, sentTo == duck.id else { return nil }
        switch duck.activity {
        case .working:
            return ItemComposerProgress(phase: .working, text: "\(duck.name) is working\u{2026}", offersOpenChat: true, hidesAfter: nil)
        case .needsYou:
            return ItemComposerProgress(phase: .needsYou, text: "\(duck.name) needs you", offersOpenChat: true, hidesAfter: nil)
        case .error:
            return ItemComposerProgress(phase: .needsYou, text: "\(duck.name) hit a problem", offersOpenChat: true, hidesAfter: nil)
        case .idle:
            let said = reply?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if said.isEmpty { return ItemComposerProgress(phase: .sending, text: "Sent to \(duck.name)", offersOpenChat: false, hidesAfter: 2) }
            return ItemComposerProgress(phase: .replied, text: said, offersOpenChat: true, hidesAfter: nil)
        }
    }
}

extension ItemComposerProgress {
    /// The Quick message's line after a send (27.10): "Sent to Poppy \u{00B7} working\u{2026}", gone after two seconds. The panel
    /// is not a place to watch a Duck: \u{2318}\u{21A9} opens its chat.
    public static func quickSent(duck: ItemComposerDuck?, sentTo: String?, ponds: [QuickMessagePond] = []) -> ItemComposerProgress? {
        if let sentTo, sentTo.hasPrefix(QuickMessageTargeting.roomPrefix), ponds.contains(where: { QuickMessageTargeting.roomPick($0.id) == sentTo }) {
            return ItemComposerProgress(phase: .sending, text: "Sent to The Room", offersOpenChat: false, hidesAfter: 2)
        }
        guard let duck, sentTo == duck.id else { return nil }
        let working = duck.activity == .working ? " \u{00B7} working\u{2026}" : ""
        return ItemComposerProgress(phase: .sending, text: "Sent to \(duck.name)\(working)", offersOpenChat: false, hidesAfter: 2)
    }
}

/// What an item tab offers the composer: the chip for what is on screen, and the Duck that made or opened it. Only what
/// identity says; a selection inside the item (artboards, lines) is added by the viewer as more chips with `offer`.
public enum ItemComposerItem {
    /// The chip for the item itself; nil for tabs that are not an item to look at (a Duck, a Task preview).
    public static func chip(for item: TabItem) -> ItemContextChip? {
        func name(_ path: String) -> String { (path as NSString).lastPathComponent }
        switch item.kind {
        case .file:
            guard let source = item.fileSource else { return nil }
            let file = name(source.path)
            let isImage = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "svg"].contains((file as NSString).pathExtension.lowercased())
            return ItemContextChip(id: "item:\(item.id)", kind: isImage ? .image : .file, label: file)
        case .diff:
            guard let source = item.diffSource, let path = source.path else { return nil }
            return ItemContextChip(id: "item:\(item.id)", kind: .changes, label: "Changes \u{00B7} \(name(path))")
        case .reviewAll:
            return ItemContextChip(id: "item:\(item.id)", kind: .changes, label: "All changes")
        case .artifact:
            guard let source = ArtifactTabID.parse(item.id) else { return nil }
            return ItemContextChip(id: "item:\(item.id)", kind: .canvas, label: name(source.path))
        case .tool:
            guard let tool = item.railTool else { return nil }
            return ItemContextChip(id: "item:\(item.id)", kind: .tool, label: tool.title)
        case .notebook:
            return ItemContextChip(id: "item:\(item.id)", kind: .tool, label: RailTool.notebook.title)
        case .task, .duck:
            return nil
        }
    }

    /// The Duck that made or opened the item, by what the tab itself knows: a diff's chat. Nil when
    /// identity says none (a file, a canvas): the composer then falls to the Duck the item was opened from, then the last
    /// Duck talked to. `duckOfSession` maps a chat's host session id to its Duck id.
    public static func owner(of item: TabItem, duckOfSession: (String) -> String?) -> String? {
        switch item.kind {
        case .diff, .reviewAll: item.diffSource.flatMap { duckOfSession($0.session) }
        default: nil
        }
    }

    /// "Ask <Duck> about this" shows only under something you look at and can ask about: a file, a Canvas or other artifact,
    /// a diff (or the whole review). Never on a tool (Terminal, Memory, People, Settings, Changes, Files, Artifacts and
    /// Tasks lists) or a Task preview: they are not the thing to ask about, and a Duck's own chat has its own composer. In
    /// the Stage the prompt bar replaces it (`PondItemPage` is called with `composer: false` there).
    public static func hosts(_ item: TabItem) -> Bool {
        switch item.kind {
        case .file, .artifact, .diff, .reviewAll: true
        case .notebook, .tool, .task, .duck: false
        }
    }
}
