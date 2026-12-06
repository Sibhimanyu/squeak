import Foundation

// The zoom header (DESIGN.md "Zoom header"): the work card's own header, grown. Avatar, the task's title, a subline ("Sibhi asked
// Roti · 7 steps · anyone in heresay can steer"), the status and timer, then the collapse button. What the retired Duck subheader
// carried (context meter, Streams, model, approvals, branch, Open in, Close, Delete) is ONE quiet trailing cluster (the Git
// cluster, the rules shield, the context meter once it is a warning, and the ⋯ menu); everything else is in the menu. Pure: the
// inputs are plain values the view reads off the model, the output is what to draw. The view decides nothing.

public enum RoomZoomMetrics {
    /// The zoom's header, transcript and composer share this inset from the card's edges.
    public static let edgeInset: Double = 16
}

/// Where the Duck's chat card is drawn: grown over the Room (the zoom), or full height with no Room behind it (a pinned tab, later).
public enum ZoomPresentation: Equatable, Sendable { case zoomOverlay, fullHeight }

public struct ZoomHeaderPlan: Equatable, Sendable {
    /// What the zoom shows: a card's Duck or a Duck with no card. A card zoom is titled by the task; a bare session by its chat.
    public enum Target: Equatable, Sendable { case card, session }

    /// The Duck's state as the header words it. Only `working` animates the glyph.
    public enum Status: Equatable, Sendable {
        case working, waiting, asking, failed, done, idle
        public var word: String {
            switch self {
            case .working: "Working"
            case .waiting: "Waiting"
            case .asking: "Needs you"
            case .failed: "Failed"
            case .done: "Done"
            case .idle: "Idle"
            }
        }
        public var animatesGlyph: Bool { self == .working }
    }

    /// One entry of the ⋯ menu, in order. `divider` separates groups.
    public enum MenuItem: Equatable, Sendable {
        /// "Context 72% used": information only, in the menu while the meter is not a warning.
        case context(String)
        /// "Show changes in <Stream>": opens the rail's Changes narrowed to the Stream.
        case stream(DuckStreamChip)
        /// The model and thinking level, moved out of the composer.
        case model
        /// The approvals mode (Ask, Accept edits, Plan, Skip approvals), moved out of the composer.
        case approvals
        case copyBranch(enabled: Bool)
        case revealFolder(enabled: Bool)
        case shareDuck
        case openIn
        /// Pins the chat as a tab. Offered only when the caller passes an action.
        case openAsTab
        case close
        case bringBack
        case deleteDuck
        case divider
    }

    /// The facts the plan reads.
    public struct Input: Equatable, Sendable {
        public var target: Target
        public var duckName: String
        public var askerName: String
        public var cardTitle: String
        public var sessionTitle: String
        public var stepCount: Int
        public var pondName: String
        public var status: Status
        public var showsCode: Bool
        public var streams: [RoomStream]
        public var contextPercent: Double?
        public var contextMeterOn: Bool
        public var isSqueakChat: Bool
        public var offersSetup: Bool
        public var ducksMode: Bool
        public var showsCreatePR: Bool
        public var hasBranch: Bool
        public var hasFolder: Bool
        public var canShare: Bool
        public var offersOpenIn: Bool
        public var hasDuckLife: Bool
        public var isOpen: Bool
        public var presentation: ZoomPresentation
        public var offersOpenAsTab: Bool

        public init(
            target: Target, duckName: String = "", askerName: String = "", cardTitle: String = "", sessionTitle: String = "",
            stepCount: Int = 0, pondName: String = "", status: Status = .idle, showsCode: Bool, streams: [RoomStream],
            contextPercent: Double?, contextMeterOn: Bool = true, isSqueakChat: Bool, offersSetup: Bool = false, ducksMode: Bool,
            showsCreatePR: Bool, hasBranch: Bool, hasFolder: Bool, canShare: Bool, offersOpenIn: Bool, hasDuckLife: Bool, isOpen: Bool,
            presentation: ZoomPresentation = .zoomOverlay, offersOpenAsTab: Bool = false
        ) {
            self.presentation = presentation; self.offersOpenAsTab = offersOpenAsTab
            self.target = target; self.duckName = duckName; self.askerName = askerName; self.cardTitle = cardTitle
            self.sessionTitle = sessionTitle; self.stepCount = stepCount; self.pondName = pondName; self.status = status
            self.showsCode = showsCode; self.streams = streams; self.contextPercent = contextPercent
            self.contextMeterOn = contextMeterOn; self.isSqueakChat = isSqueakChat; self.offersSetup = offersSetup
            self.ducksMode = ducksMode; self.showsCreatePR = showsCreatePR; self.hasBranch = hasBranch; self.hasFolder = hasFolder
            self.canShare = canShare; self.offersOpenIn = offersOpenIn; self.hasDuckLife = hasDuckLife; self.isOpen = isOpen
        }
    }

    /// The task's title (a card zoom), else the chat's title, else the Duck's name.
    public var title: String
    /// "Sibhi asked Roti · 7 steps · anyone in heresay can steer"; a part that is not known is left out.
    public var subline: String
    public var status: Status
    /// A card zoom shows the card's timer beside the status; a bare session has none.
    public var showsTimer: Bool
    /// The Stream chips (one per Stream, or "Pond"); none on a remote Pond, which keeps no code chrome.
    public var chips: [DuckStreamChip]
    /// "context 72%", only while the percent is known and the meter is on.
    public var meterText: String?
    public var meterLevel: ContextFormat.Level
    /// The meter draws in the header only once it is a warning; before that it is a line in the menu.
    public var meterInline: Bool
    /// The Git cluster (its branch is never repeated: the menu carries it).
    public var showsGit: Bool
    /// The collapse button (= Esc): only over the Room. A full-height tab has nothing to collapse onto.
    public var showsCollapse: Bool
    public var menu: [MenuItem]

    public init(_ i: Input) {
        func clean(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
        let duck = clean(i.duckName), asker = clean(i.askerName), pond = clean(i.pondName)
        let card = clean(i.cardTitle), chat = clean(i.sessionTitle)
        title = [i.target == .card ? card : "", chat, duck].first { !$0.isEmpty } ?? ""
        var parts: [String] = []
        if i.target == .card, !asker.isEmpty, !duck.isEmpty, asker.caseInsensitiveCompare(duck) != .orderedSame {
            parts.append("\(asker) asked \(duck)")
        } else if !duck.isEmpty {
            parts.append(duck)
        }
        if i.stepCount > 0 { parts.append("\(i.stepCount) \(i.stepCount == 1 ? "step" : "steps")") }
        if !pond.isEmpty { parts.append("anyone in \(pond) can steer") }
        subline = parts.joined(separator: " \u{00B7} ")
        status = i.status
        showsTimer = i.target == .card
        showsCollapse = i.presentation == .zoomOverlay
        chips = i.showsCode ? DuckStreams.chips(i.streams) : []
        meterText = i.contextMeterOn ? ContextMeter.text(percent: i.contextPercent) : nil
        meterLevel = ContextFormat.level(i.contextPercent)
        meterInline = meterText != nil && meterLevel != .normal
        showsGit = i.isSqueakChat && i.showsCode && (!i.ducksMode || i.showsCreatePR)

        var items: [MenuItem] = []
        if let words = meterText, !meterInline { items.append(.context(words.prefix(1).uppercased() + words.dropFirst() + " used")) }
        for chip in chips { items.append(.stream(chip)) }
        if i.offersSetup {
            if !items.isEmpty { items.append(.divider) }
            items += [.model, .approvals]
        }
        if !items.isEmpty { items.append(.divider) }
        items += [.copyBranch(enabled: i.hasBranch), .revealFolder(enabled: i.hasFolder)]
        if i.canShare { items += [.divider, .shareDuck] }
        if i.offersOpenIn { items += [.divider, .openIn] }
        if i.offersOpenAsTab { items += [.divider, .openAsTab] }
        if i.hasDuckLife { items += [.divider, i.isOpen ? .close : .bringBack, .deleteDuck] }
        menu = items
    }

    /// Close on a zoomed Duck folds the zoom back first, then rests the Duck.
    public enum CloseStep: Equatable, Sendable { case dismissZoom, setClosed }
    public static let closeSteps: [CloseStep] = [.dismissZoom, .setClosed]
}
