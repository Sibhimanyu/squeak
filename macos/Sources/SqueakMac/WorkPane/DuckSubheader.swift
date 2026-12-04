import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12: inside a Duck, the one top bar stays (Pond, switch, tabs) and this single subheader sits under it. Left to
// right: the Duck's Streams or branch chips, the Git actions (commit and push, create PR, merge), the rules shield (only
// when the chat has rules) and the ⋯ menu. There is no separate Duck header.
// Flow per control: a Stream chip opens the rail's Changes list narrowed to that Stream; the Git cluster commits, pushes,
// opens a pull request or merges; the shield lists what this chat may do without asking; the ⋯ menu holds Open in, sharing
// the chat with a shared Pond, Closed and Delete Duck.

struct DuckSubheader: View {
    @Environment(PondsModel.self) private var pondsModel
    static let height = CGFloat(PondBarMetrics.subheaderHeight)
    let session: HostSession
    let workspace: PondWorkspace
    @Environment(AppModel.self) private var model
    @AppStorage(ContextMeter.key) private var contextMeterOn = true

    private var pondKey: String { workspace.pond }
    private var branch: String? { session.branch.flatMap { $0.isEmpty ? nil : $0 } }
    private var duckChrome: DuckHeaderChrome {
        let row = model.duckRow(session)
        return DuckHeaderChrome.of(branch: model.gitStatus(session)?.branch ?? row.branch, isMain: row.isMain, membership: model.focus.access)
    }

    var body: some View {
        HStack(spacing: Space.m) {
            streamChips
            // Reads the Duck's changes now and then so the rail's badge and review-all stay current; draws nothing.
            HeaderDiffstat(sessionKey: session.key.hostSessionId, activityStamp: model.activity.count).hidden().frame(width: 0)
            Spacer(minLength: Space.m)
            contextMeter
            if session.source == .squeak, model.focus.access.showsCode, !model.ducksMode || duckChrome.showsCreatePR {
                GitCluster(session: session, showsBranch: false, ghost: true)
            }
            ChatRulesButton(session: session, hidesWhenEmpty: true)
            moreMenu
        }
        .padding(.horizontal, Space.xl).frame(height: Self.height)
        // No hairline: the row sits on the same quiet surface as the bar, and the chat below fades in under a soft mask.
    }

    /// How full the Duck's context window is (21.17), in this row with the Duck's other facts, so the chat below has no row of
    /// its own above the transcript (text then fades in under the top area instead of being cut at that row's edge).
    @ViewBuilder private var contextMeter: some View {
        if contextMeterOn, let words = ContextMeter.text(percent: session.contextPercent) {
            let tint: Color = switch ContextFormat.level(session.contextPercent) {
            case .danger: Theme.negative
            case .warning: Theme.warning
            case .normal: Theme.subtle
            }
            Text(verbatim: words).font(Typo.meta).foregroundStyle(tint).lineLimit(1).fixedSize()
                .help("How much of this chat's context window is used")
                .accessibilityLabel(words)
        }
    }

    /// The Streams this Duck is in, from the host's roster (join order).
    private var duckStreams: [RoomStream] { workspace.roster.list.first { $0.id == session.duckId }?.streams ?? [] }

    /// One chip per Stream (its branch), or "Pond" for a Duck in none: the same words as the list, never a folder branch.
    @ViewBuilder private var streamChips: some View {
        let streams = duckStreams
        if !model.focus.access.showsCode {
            EmptyView() // a remote Pond keeps no code chrome
        } else {
            // Takes the width the rest of the row leaves; chips that do not fit go behind "+N" (never clipped, never scrolled).
            StreamChipRow(chips: DuckStreams.chips(streams)).layoutPriority(-1)
        }
    }

    /// ⋯: the Duck's own actions. Items appear only when they serve a flow here.
    private var moreMenu: some View {
        let pond = pondsModel.pond(key: pondKey)
        let detail = pond.flatMap { pondsModel.details[$0.id] }
        let chrome = pondsModel.chrome(key: pondKey)
        let hostId = model.hostId(session)
        let canShare = ShareDuckRule.offered(
            sharedPond: pond.map { !$0.local } ?? false, canMessage: chrome.can.allows(.startDuck), hostId: hostId,
            sharedSessionIds: Set((detail?.threads ?? []).compactMap(\.sessionId)))
        return SqueakMenu {
            Button("Copy branch name") {
                if let b = branch { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(b, forType: .string) }
            }.disabled(branch == nil)
            Button("Reveal folder in Finder") {
                if let p = session.cwd, FileManager.default.fileExists(atPath: p) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
            }.disabled(session.cwd == nil)
            if canShare, let pond, let hostId {
                Divider()
                // Flow: the person is in this Duck's chat and wants the flock to see it. Not on the Dashboard: it has no Duck.
                SqueakMenu(ShareDuckWords.menu) {
                    Button(ShareDuckWords.withPond) { Task { await pondsModel.share(pond: pond.id, sessionId: hostId) } }
                    Button(ShareDuckWords.privately) { Task { await pondsModel.share(pond: pond.id, sessionId: hostId, isPrivate: true) } }
                }
            }
            if OpenInItems.isOffered(session, model: model) {
                Divider()
                OpenInItems(session: session)
            }
            if model.hasDuckLife(session) {
                Divider()
                // Flow: resting a Duck is a choice made here; closing its tab never opens or closes the duck.
                if model.isOpen(session) { Button("Close") { model.setOpen(session, open: false) } }
                else { Button(RoomRoster.bringBackTitle) { model.setOpen(session, open: true) } }
                Button("Delete Duck\u{2026}", role: .destructive) { model.confirmDeleteDuck(session) }
            }
        } label: {
            Lucide(.ellipsis, size: 15, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("More for this duck").help("Open in, share the chat, Closed, Delete Duck")
    }
}

private enum StreamChipWidths: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) { value.merge(nextValue()) { $1 } }
}

private struct StreamRowWidth: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The Duck's Stream chips on one row that never clips. Flow: the person reads which Streams the Duck is in now; when the width
/// cannot hold them all, the rest sit behind a "+N" chip whose menu opens the same Changes as a chip (DESIGN.md 8.12). The
/// fitting is `StreamChipFit` (SqueakMacCore); this view only measures the chips (hidden, offscreen of layout) and draws.
private struct StreamChipRow: View {
    let chips: [DuckStreamChip]
    @Environment(AppModel.self) private var model
    @State private var widths: [String: CGFloat] = [:]
    @State private var available: CGFloat = 0
    private static let plusId = "+"

    private var shown: Int {
        let measured = chips.map { Double(widths[$0.id] ?? 0) }
        return StreamChipFit.visibleCount(
            widths: measured, overflowWidth: Double(widths[Self.plusId] ?? 0), spacing: Double(Space.xs), available: Double(available))
    }

    var body: some View {
        let n = shown
        HStack(spacing: Space.xs) {
            ForEach(chips.prefix(n)) { chip in StreamChip(chip: chip) }
            if n < chips.count { overflow(Array(chips.dropFirst(n))) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GeometryReader { g in Color.clear.preference(key: StreamRowWidth.self, value: g.size.width) })
        .onPreferenceChange(StreamRowWidth.self) { available = $0 }
        .background(alignment: .leading) {
            // Every chip and the widest "+N" at their natural width, for measuring only.
            HStack(spacing: Space.xs) {
                ForEach(chips) { chip in
                    StreamChip(chip: chip).background(GeometryReader { g in Color.clear.preference(key: StreamChipWidths.self, value: [chip.id: g.size.width]) })
                }
                StreamPlusLabel(text: StreamChipFit.overflowLabel(hidden: chips.count))
                    .background(GeometryReader { g in Color.clear.preference(key: StreamChipWidths.self, value: [Self.plusId: g.size.width]) })
            }
            .fixedSize().hidden().allowsHitTesting(false).accessibilityHidden(true)
        }
        .onPreferenceChange(StreamChipWidths.self) { widths = $0 }
    }

    /// "+N": a menu of the Streams that did not fit. Picking one is the same as tapping its chip.
    private func overflow(_ rest: [DuckStreamChip]) -> some View {
        SqueakMenu {
            ForEach(rest) { chip in
                Button {
                    StreamChip.openChanges(chip, model: model)
                } label: {
                    HStack(spacing: 6) {
                        Lucide(.gitBranch, size: 11, color: Theme.muted)
                        Text(verbatim: chip.label).font(Typo.code)
                    }
                }
            }
        } label: {
            StreamPlusLabel(text: StreamChipFit.overflowLabel(hidden: rest.count))
        }
        .help("\(rest.count) more \(rest.count == 1 ? "Stream" : "Streams"): " + rest.map(\.label).joined(separator: ", "))
        .accessibilityLabel("\(rest.count) more \(rest.count == 1 ? "Stream" : "Streams")")
    }
}

/// The "+N" chip's face: the Stream chips' ghost shape (26pt capsule, `Typo.code`, `muted`), a light fill so it reads as a control.
private struct StreamPlusLabel: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(Typo.code).foregroundStyle(Theme.muted).fixedSize()
            .padding(.horizontal, 10).frame(height: 26)
            .background(Theme.selected.opacity(0.6), in: Capsule())
            .contentShape(Capsule())
    }
}

/// One Stream chip in a Duck's subheader. Flow: the person sees which Stream the Duck works in and clicks the chip to read what
/// changed there: the rail's Changes list opens narrowed to that Stream ("Pond": the Pond's own folder). The label is never cut.
private struct StreamChip: View {
    let chip: DuckStreamChip
    @Environment(AppModel.self) private var model
    @State private var hovering = false

    static func openChanges(_ chip: DuckStreamChip, model: AppModel) {
        if WorkPaneActions.showRail(.changes, model: model) {
            RailPopoverState.shared.showChanges(chip.workspaceId.map(RailChangeFilter.stream) ?? .pond)
        }
    }

    var body: some View {
        Button {
            Self.openChanges(chip, model: model)
        } label: {
            HStack(spacing: 4) {
                if !chip.isPond { Lucide(.gitBranch, size: 11, color: Theme.muted) }
                Text(verbatim: chip.label).font(Typo.code).foregroundStyle(Theme.muted).fixedSize()
            }
            // A ghost button on the surface: no border, a soft fill only on hover.
            .padding(.horizontal, 10).frame(height: 26)
            .background(hovering ? Color.primary.opacity(0.09) : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.squeakPlain).onHover { hovering = $0 }
        .help(DuckStreams.chipHelp(chip))
        .accessibilityLabel(chip.isPond ? "Pond. Shows its changes" : "Stream \(chip.label). Shows its changes")
    }
}

/// The top surface's tint: the Pond's quiet tint (chroma and lightness capped, low opacity), easing out over `PondWash.topFadeHeight`
/// into the ground by `PondWash.stops` (smoothstep, so no band and no visible end). Same treatment in light and dark; the colour resolves
/// per appearance. A static gradient: no animation, no blur.
struct DuckPondGradient: View {
    let colour: Color

    init(pond: String?) { colour = PondColour.wash(pond, .duckTop) }
    init(colour: Color) { self.colour = colour }

    var body: some View {
        LinearGradient(
            stops: PondWash.stops(count: 32).map { Gradient.Stop(color: colour.opacity($0.opacity), location: $0.location) },
            startPoint: .top, endPoint: .bottom)
            .frame(height: CGFloat(PondWash.topFadeHeight))
    }
}

private struct PondWashKey: EnvironmentKey { static let defaultValue: String? = nil }

extension EnvironmentValues {
    /// The open pond whose wash the columns draw (set once by ConversationWindow; nil draws the plain ground).
    var pondWashKey: String? {
        get { self[PondWashKey.self] }
        set { self[PondWashKey.self] = newValue }
    }
}

/// One column's opaque ground: `Theme.bg` with the Pond's wash on it, from the very top of the window (under the unified title bar, by
/// layout only) down over `PondWash.topFadeHeight`. The wash is purely vertical, so every column that draws this from the window
/// top reads as one seamless surface, and each stays opaque while it slides (nothing shows through a moving pane). The sidebar keeps
/// its own material and never draws this.
struct PondWashLayer: View {
    let pond: String?

    var body: some View {
        ZStack(alignment: .top) {
            Theme.bg
            DuckPondGradient(pond: pond)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

private struct PondWashGround: ViewModifier {
    @Environment(\.pondWashKey) private var pond
    func body(content: Content) -> some View { content.background { PondWashLayer(pond: pond) } }
}

extension View {
    /// The column's opaque ground with the Pond wash (see `PondWashLayer`).
    func pondWashGround() -> some View { modifier(PondWashGround()) }
}
