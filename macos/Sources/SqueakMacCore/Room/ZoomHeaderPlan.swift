import Foundation

// The zoom header (DESIGN.md "Zoom header"): the one compact row above a zoomed Duck's chat. Its back button and title are the
// layer's own; this plans the rest, which is what the retired Duck subheader carried: Stream chips, the context meter, the Git
// cluster, the rules shield and the ⋯ menu. Pure: the inputs are plain values the view reads off the model, the output is what to
// draw. The view decides nothing.

public struct ZoomHeaderPlan: Equatable, Sendable {
    /// What the zoom shows: a card's Duck or a Duck with no card. Both carry the same pieces; the target only names the header.
    public enum Target: Equatable, Sendable { case card, session }

    /// One entry of the ⋯ menu, in order. `divider` separates groups.
    public enum MenuItem: Equatable, Sendable {
        case copyBranch(enabled: Bool)
        case revealFolder(enabled: Bool)
        case shareDuck
        case openIn
        case close
        case bringBack
        case deleteDuck
        case divider
    }

    /// The facts the plan reads.
    public struct Input: Equatable, Sendable {
        public var target: Target
        public var showsCode: Bool
        public var streams: [RoomStream]
        public var contextPercent: Double?
        public var contextMeterOn: Bool
        public var isSqueakChat: Bool
        public var ducksMode: Bool
        public var showsCreatePR: Bool
        public var hasBranch: Bool
        public var hasFolder: Bool
        public var canShare: Bool
        public var offersOpenIn: Bool
        public var hasDuckLife: Bool
        public var isOpen: Bool

        public init(
            target: Target, showsCode: Bool, streams: [RoomStream], contextPercent: Double?, contextMeterOn: Bool = true,
            isSqueakChat: Bool, ducksMode: Bool, showsCreatePR: Bool, hasBranch: Bool, hasFolder: Bool, canShare: Bool,
            offersOpenIn: Bool, hasDuckLife: Bool, isOpen: Bool
        ) {
            self.target = target; self.showsCode = showsCode; self.streams = streams; self.contextPercent = contextPercent
            self.contextMeterOn = contextMeterOn; self.isSqueakChat = isSqueakChat; self.ducksMode = ducksMode
            self.showsCreatePR = showsCreatePR; self.hasBranch = hasBranch; self.hasFolder = hasFolder; self.canShare = canShare
            self.offersOpenIn = offersOpenIn; self.hasDuckLife = hasDuckLife; self.isOpen = isOpen
        }
    }

    /// The Stream chips (one per Stream, or "Pond"); none on a remote Pond, which keeps no code chrome.
    public var chips: [DuckStreamChip]
    /// "context 72%", only while the percent is known and the meter is on.
    public var meterText: String?
    public var meterLevel: ContextFormat.Level
    /// The Git cluster (its branch is never repeated: the chips carry it).
    public var showsGit: Bool
    public var menu: [MenuItem]

    public init(_ i: Input) {
        chips = i.showsCode ? DuckStreams.chips(i.streams) : []
        meterText = i.contextMeterOn ? ContextMeter.text(percent: i.contextPercent) : nil
        meterLevel = ContextFormat.level(i.contextPercent)
        showsGit = i.isSqueakChat && i.showsCode && (!i.ducksMode || i.showsCreatePR)
        var items: [MenuItem] = [.copyBranch(enabled: i.hasBranch), .revealFolder(enabled: i.hasFolder)]
        if i.canShare { items += [.divider, .shareDuck] }
        if i.offersOpenIn { items += [.divider, .openIn] }
        if i.hasDuckLife { items += [.divider, i.isOpen ? .close : .bringBack, .deleteDuck] }
        menu = items
    }

    /// Close on a zoomed Duck folds the zoom back first, then rests the Duck.
    public enum CloseStep: Equatable, Sendable { case dismissZoom, setClosed }
    public static let closeSteps: [CloseStep] = [.dismissZoom, .setClosed]
}
