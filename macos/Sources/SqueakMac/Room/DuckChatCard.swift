import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "Zoom header" and "Zoom composer": a Duck's chat as ONE standalone view, the work card grown. The card's own surface,
// radius and border; a header like the card's (avatar, title, subline, status and timer, collapse); the Duck's transcript; the
// composer. `RoomZoomLayer` wraps it with the Room column, the dim and the matched geometry; a pinned tab (later) hosts it
// `.fullHeight`, with no Room behind it: then there is no collapse and no "Esc back to the Room" hint.

/// What the zoom's composer does and how the chat inside it is drawn. Set by `DuckChatCard` for the chat it holds; absent for every
/// other chat surface, which keeps its own composer.
struct ZoomComposerContext {
    var mode: ZoomComposerMode = .steer
    var presentation: ZoomPresentation = .zoomOverlay
    /// A Room post (the `.roomMention` mode): called with the typed words instead of sending to the Duck's chat.
    var send: ((String) -> Void)?
    /// Who the chat belongs to: its transcript draws the Duck's name and avatar on the first message of a run, steps inline.
    /// This is the zoom's own truth (it holds a Duck by construction), not the sidebar's `isDuckView` gate, which also needs a
    /// pond match and so left a zoom of a Duck outside it drawing the old chat.
    var duck: DuckIdentity?
    /// The Duck's own name for the composer chip, never the chat's title.
    var duckName = ""
    var pondName = ""
    /// The task's title: the opening prompt that says the same thing is not drawn again.
    var cardTitle: String?
}

extension EnvironmentValues {
    @Entry var zoomComposer: ZoomComposerContext?
    /// What the chat's bottom edge fades into and the dock sits on: the window's ground, or the zoom card's surface.
    @Entry var chatGround: Color = Theme.bg
    /// The chat draws its transcript alone: a surface that holds the composer itself (the Stage's card) says so.
    @Entry var chatHidesDock = false
}

/// What the chat is: a work card's Duck, or a bare session.
enum DuckChatSource {
    case card(WorkCard)
    case session
}

struct DuckChatCard: View {
    let session: HostSession
    let source: DuckChatSource
    let projectId: String
    var composerMode: ZoomComposerMode = .steer
    var presentation: ZoomPresentation = .zoomOverlay
    /// The chat is loaded and may mount (the layer grows first, the chat loads a turn later).
    var chatReady = true
    /// ⤡ and Esc over the Room; ignored `.fullHeight`.
    var onCollapse: (() -> Void)?
    /// Close from ⋯: the surface leaves at once (the zoom dismisses, or the tab closes), then the Duck is set Closed.
    var onDismiss: () -> Void = {}
    /// "Open as tab" in ⋯; nil hides it. The pinning itself is the caller's.
    var onOpenAsTab: (() -> Void)?
    var send: ((String) -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel

    private var sessionId: String { NativeAdapter.nativeId(session) ?? session.key.hostSessionId }

    /// The Duck, as the roster and the card name it (the chat's title is never its name).
    private var duckName: String {
        let ducks = RoomRosterStore.shared.model(for: projectId).list
        let roster = RoomRoster.roster(ducks, threads: [])
        let rosterName = (roster.open + roster.closed).first { $0.sessionId == sessionId }?.name
        if case .card(let c) = source { return ZoomComposerPlan.duckName(cardDuck: c.duck.name, rosterName: rosterName) }
        return ZoomComposerPlan.duckName(cardDuck: nil, rosterName: rosterName)
    }

    private var zoomContext: ZoomComposerContext {
        let name = duckName
        var card: WorkCard?
        if case .card(let c) = source { card = c }
        let seed = card?.duck.duckId ?? session.duckId ?? sessionId
        return ZoomComposerContext(
            mode: composerMode, presentation: presentation, send: send,
            duck: DuckIdentity(name: name.isEmpty ? "Duck" : name, colourSeed: seed, agent: session.agent), duckName: name,
            pondName: Self.pondName(for: session, projectId: projectId, model: model, pondsModel: pondsModel), cardTitle: card?.title)
    }

    /// The Pond's name from the directory (a local Pond has no Pond record yet, so `pond(key:)` would say nothing).
    static func pondName(for session: HostSession, projectId: String, model: AppModel, pondsModel: PondsModel) -> String {
        let key = model.duckPondKey(session) ?? pondsModel.key(forProject: projectId)
        return pondsModel.name(key: key)
    }

    var body: some View {
        // Full height has no Room column around it, so the card takes the Room's own column (centred, 780 plus the inset): the
        // header, transcript and composer then share its edges and the status never sits at the window's edge.
        if presentation == .fullHeight { card.roomColumn(padded: true) } else { card }
    }

    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        return VStack(spacing: 0) {
            DuckChatHeader(
                session: session, source: source, projectId: projectId, presentation: presentation, onCollapse: onCollapse,
                onDismiss: onDismiss, onOpenAsTab: onOpenAsTab)
            Rectangle().fill(Theme.line).frame(height: 1)
            // Mounted once the chat is loaded, so it never draws the chat that was loaded under the Room; its follow starts as it mounts.
            if chatReady {
                SessionDetail(session: session).id(session.key)
                    .environment(\.zoomComposer, zoomContext)
                    .environment(\.chatGround, Theme.surfaceRaised)
            } else {
                Color.clear
            }
        }
        .background(Theme.surfaceRaised, in: shape)
        .overlay { shape.strokeBorder(Theme.line).allowsHitTesting(false) }
        .clipShape(shape)
    }
}

// MARK: Header

/// The card's header, grown: avatar, title and subline on the left, then the quiet cluster, the status and timer, and ⤡.
private struct DuckChatHeader: View {
    let session: HostSession
    let source: DuckChatSource
    let projectId: String
    let presentation: ZoomPresentation
    let onCollapse: (() -> Void)?
    let onDismiss: () -> Void
    let onOpenAsTab: (() -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @AppStorage(ContextMeter.key) private var contextMeterOn = true

    private var sessionId: String { NativeAdapter.nativeId(session) ?? session.key.hostSessionId }
    private var card: WorkCard? { if case .card(let c) = source { c } else { nil } }

    /// The Duck's roster row (name and presence), for a zoom with no card.
    private var duckLine: RosterDuck? {
        let ducks = RoomRosterStore.shared.model(for: projectId).list
        let roster = RoomRoster.roster(ducks, threads: [])
        return (roster.open + roster.closed).first { $0.sessionId == sessionId }
    }

    private var duckName: String {
        if let c = card { return c.duck.name }
        if let n = duckLine?.name, !n.isEmpty { return n }
        return model.composerDuckName(session)
    }

    private var status: ZoomHeaderPlan.Status {
        if let c = card {
            switch c.status {
            case .working: return .working
            case .waiting: return .waiting
            case .asking: return .asking
            case .done: return .done
            case .failed: return .failed
            }
        }
        switch duckLine?.presence {
        case .working: return .working
        case .waiting: return .waiting
        case .idle, .off, nil: return .idle
        }
    }

    private var pondName: String { DuckChatCard.pondName(for: session, projectId: projectId, model: model, pondsModel: pondsModel) }

    var body: some View {
        let plan = headerPlan
        HStack(alignment: .center, spacing: 12) {
            DuckAvatar(sessionId: sessionId, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: plan.title).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                if !plan.subline.isEmpty {
                    Text(verbatim: plan.subline).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                }
            }
            Spacer(minLength: 8)
            ZoomHeaderTrail(
                projectId: projectId, session: session, plan: plan, onDismiss: onDismiss, onOpenAsTab: onOpenAsTab)
            statusView(plan)
            if plan.showsCollapse, let onCollapse {
                Button(action: onCollapse) {
                    Image(systemName: "arrow.down.right.and.arrow.up.left").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(width: 28, height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .help("Back to the Room (Esc)").accessibilityLabel("Collapse to the Room card")
            }
        }
        .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.vertical, 12)
        .accessibilityElement(children: .contain)
    }

    private var headerPlan: ZoomHeaderPlan {
        let branch = session.branch.flatMap { $0.isEmpty ? nil : $0 }
        let row = model.duckRow(session)
        let chrome = DuckHeaderChrome.of(branch: model.gitStatus(session)?.branch ?? row.branch, isMain: row.isMain, membership: model.focus.access)
        let pondKey = model.duckPondKey(session)
        let share = shareOffered(pondKey: pondKey)
        let streams = RoomRosterStore.shared.model(for: projectId).list.first { $0.id == session.duckId }?.streams ?? []
        return ZoomHeaderPlan(
            .init(
                target: card == nil ? .session : .card, duckName: duckName, askerName: card?.askedBy.name ?? "",
                cardTitle: card?.title ?? "", sessionTitle: session.title, stepCount: card?.stepCount ?? 0, pondName: pondName,
                status: status, showsCode: model.focus.access.showsCode, streams: streams, contextPercent: session.contextPercent,
                contextMeterOn: contextMeterOn, isSqueakChat: session.source == .squeak,
                offersSetup: session.source == .squeak && model.focus.access != .remote, ducksMode: model.ducksMode,
                showsCreatePR: chrome.showsCreatePR, hasBranch: branch != nil,
                hasFolder: session.cwd.map { FileManager.default.fileExists(atPath: $0) } ?? false, canShare: share,
                offersOpenIn: OpenInItems.isOffered(session, model: model), hasDuckLife: model.hasDuckLife(session),
                isOpen: model.isOpen(session), presentation: presentation, offersOpenAsTab: onOpenAsTab != nil))
    }

    private func shareOffered(pondKey: String?) -> Bool {
        guard let pondKey, let pond = pondsModel.pond(key: pondKey), let hostId = model.hostId(session) else { return false }
        let detail = pondsModel.details[pond.id]
        return ShareDuckRule.offered(
            sharedPond: !pond.local, canMessage: pondsModel.chrome(key: pondKey).can.allows(.startDuck), hostId: hostId,
            sharedSessionIds: Set((detail?.threads ?? []).compactMap(\.sessionId)))
    }

    /// The glyph (animated only while the Duck works), the status word and a card's timer. Only the label ticks.
    private func statusView(_ plan: ZoomHeaderPlan) -> some View {
        HStack(spacing: 8) {
            if plan.status.animatesGlyph {
                // The shared tide glyph on its own grid at its own size (DESIGN.md: a glyph is never scaled).
                WorkingGlyph(slot: TideGlyph.Grid.compact.size.width, alignment: .center, grid: .compact)
            } else if plan.status == .asking {
                Lucide(.triangleAlert, size: 14, color: Theme.warning)
            } else if plan.status == .failed {
                Lucide(.circleX, size: 14, color: Theme.negative)
            } else if plan.status == .waiting {
                Lucide(.clock, size: 14, color: Theme.subtle)
            }
            Text(verbatim: plan.status.word).font(.system(size: 12)).foregroundStyle(Theme.muted)
            if plan.showsTimer, let c = card { timer(c) }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore).accessibilityLabel(plan.status.word)
    }

    @ViewBuilder private func timer(_ c: WorkCard) -> some View {
        if c.endedAt == nil, c.status != .done, c.status != .failed {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                Text(verbatim: WorkCardPresentation.elapsed(c, now: ctx.date)).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
            }
        } else if let time = WorkCardPresentation.duration(c) {
            Text(verbatim: time).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted)
        }
    }
}
