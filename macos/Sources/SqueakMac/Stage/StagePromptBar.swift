import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Stage's prompt bar and chat drawer. The bar is the zoom's visual language (the card surface, radius and border of
// `DuckChatCard`): the Duck's live line, its last reply in one line, the zoom's own composer (`ChatBottomBar`, composer only: "To
// <Duck> · steering" comes from `ZoomComposerPlan`), and the Duck's moment (question chips, Allow once / Deny, Ship it) pressed
// through `WorkCardPress`, the same path the Room card's buttons use. The drawer is the Duck's real chat (`DuckChatCard`), never a copy.

/// What the bar says, from the Duck's session and its latest card (`StageBarPlan`, Core, decides the words).
@MainActor
enum StageBarModel {
    /// The Duck's current card in its Pond's Room (open work first, newest), with its press state.
    static func card(sessionId: String, projectId: String, rooms: PondRoomStore) -> (card: WorkCard, local: RoomTaskLocal?)? {
        let feed = rooms.model(for: projectId).feed
        let cards = feed.jobs.compactMap(\.card)
        guard case .card(let id) = DuckOpenRoute.currentTarget(sessionId: sessionId, cards: cards),
              let card = cards.first(where: { $0.id == id }) else { return nil }
        return (card, feed.jobLocal[card.id])
    }

    static func plan(session: HostSession, projectId: String, drawer: StageDrawer, model: AppModel, rooms: PondRoomStore) -> StageBarPlan {
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let held = card(sessionId: sessionId, projectId: projectId, rooms: rooms)
        let presentation = held.map { WorkCardPresentation($0.card, local: $0.local) }
        let working = presentation?.mark.animates ?? session.chatStatus.working
        return StageBarPlan(
            duckName: model.composerDuckName(session), working: working, currentStep: held?.card.currentStep,
            statusWords: presentation?.statusWord ?? (session.chatStatus.working ? "Working" : "Ready"),
            lastReply: model.lastAgentText(session.key) ?? held?.card.outcomeText, drawer: drawer, card: presentation)
    }
}

// MARK: The bar

struct StagePromptBar: View {
    let stage: StageModel
    let session: HostSession
    let projectId: String
    /// The Stage's height, for the drag rule.
    let window: CGFloat
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var rooms
    @State private var focusToken = 0
    @State private var composerExpanded = false
    @State private var changesOpen = false
    @State private var changesText = ""

    private var sessionId: String { NativeAdapter.nativeId(session) ?? session.key.hostSessionId }

    var body: some View {
        let plan = StageBarModel.plan(session: session, projectId: projectId, drawer: stage.state.drawer, model: model, rooms: rooms)
        let held = StageBarModel.card(sessionId: sessionId, projectId: projectId, rooms: rooms)
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        VStack(spacing: 0) {
            // The grab area: dragging the bar up opens the drawer.
            VStack(spacing: 0) {
                Capsule().fill(Theme.lineStrong).frame(width: 36, height: 4).padding(.top, 6).padding(.bottom, 2)
                if let moment = plan.moment, let held {
                    momentSection(moment, card: held.card)
                    Rectangle().fill(Theme.line).frame(height: 1)
                }
                duckRows(plan)
            }
            .contentShape(Rectangle())
            .gesture(drag)
            Rectangle().fill(Theme.line).frame(height: 1)
            composer
        }
        .background(Theme.surfaceRaised, in: shape)
        .overlay { shape.strokeBorder(held?.card != nil && plan.moment != nil ? Theme.warning.opacity(0.55) : Theme.line).allowsHitTesting(false) }
        .clipShape(shape)
        .shadow(color: .black.opacity(0.32), radius: 24, y: 10)
        .offset(y: min(0, max(CGFloat(stage.dragTranslation), -window * CGFloat(StageDrawer.fraction))))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(plan.duckName), \(plan.liveLine)")
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { stage.dragTranslation = Double($0.translation.height) }
            .onEnded { stage.dragEnded(translation: Double($0.translation.height), height: Double(window)) }
    }

    // MARK: Duck line and last reply

    private func duckRows(_ plan: StageBarPlan) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                DuckAvatar(sessionId: sessionId, size: 28)
                if plan.showsGlyph {
                    WorkingGlyph(slot: TideGlyph.Grid.micro.size.width, alignment: .center, grid: .micro).scaleEffect(1.5).frame(width: 18, height: 18)
                }
                (Text(verbatim: plan.duckName).font(.system(size: 14, weight: .medium)).foregroundColor(Theme.ink)
                    + Text(verbatim: " \u{00B7} " + plan.liveLine).font(.system(size: 13)).foregroundColor(Theme.muted))
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 8)
                Button { stage.openDrawer() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "bubble.left").font(.system(size: 11))
                        Text(verbatim: plan.chatAffordance).font(.system(size: 12))
                    }
                    .foregroundStyle(Theme.muted)
                    .padding(.horizontal, 10).frame(height: 28)
                    .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .help("Open the Duck's chat under the work").accessibilityLabel("Open chat")
            }
            if let reply = plan.lastReply {
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left").font(.system(size: 10)).foregroundStyle(Theme.subtle).frame(width: 28)
                    Text(verbatim: reply).font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                }
            }
        }
        .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.vertical, 10)
    }

    // MARK: The zoom's composer

    /// The zoom's composer, once the Stage holds this Duck's chat (its draft and send belong to the chat that is loaded).
    @ViewBuilder private var composer: some View {
        if model.lastChat == session.key {
            ChatBottomBar(session: session, viewportWidth: 720, focusToken: $focusToken, composerExpanded: $composerExpanded, composerOnly: true)
                .chatView(session)
                .environment(\.zoomComposer, ZoomComposerContext(mode: .steer, presentation: .fullHeight))
                .environment(\.chatGround, Theme.surfaceRaised)
        } else {
            Color.clear.frame(height: 64)
        }
    }

    // MARK: The moment

    @ViewBuilder private func momentSection(_ moment: StageMoment, card: WorkCard) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            switch moment {
            case .question(let q):
                needLine(q.needLine)
                Text(verbatim: q.text).font(.system(size: 14)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            case .approval(let a):
                needLine(a.needLine)
                if let command = a.command {
                    Text(verbatim: command).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink).lineLimit(2)
                        .textSelection(.enabled)
                }
            case .result(let r):
                resultLine(r, card: card)
            }
            FlowLayout(spacing: 8) { ForEach(moment.buttons) { chip($0, card: card) } }
            if changesOpen { changesField(card: card) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.vertical, 12)
    }

    private func needLine(_ text: String) -> some View {
        HStack(spacing: 6) {
            Lucide(.triangleAlert, size: 13, color: Theme.warning)
            Text(verbatim: text).font(.system(size: 12)).foregroundStyle(Theme.muted)
        }
    }

    private func resultLine(_ r: WorkCardPresentation.Result, card: WorkCard) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "\(card.duck.name) finished").font(.system(size: 12)).foregroundStyle(Theme.muted)
            HStack(spacing: 8) {
                if let pr = r.prLabel { Text(verbatim: pr).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink) }
                Text(verbatim: card.title).font(.system(size: 14)).foregroundStyle(Theme.ink).lineLimit(1)
                if let stat = r.diffstat { Text(verbatim: stat).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
            }
        }
    }

    private func chip(_ button: WorkCardPresentation.Button, card: WorkCard) -> some View {
        Button { press(button, card: card) } label: {
            HStack(spacing: 6) {
                if button.state == .inFlight { ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 12, height: 12) }
                Text(verbatim: button.title)
            }
        }
        .buttonStyle(WorkButtonStyle(role: button.role))
        .disabled(!button.isEnabled)
        .accessibilityLabel(button.state == .inFlight ? "\(button.title), sending" : button.title)
    }

    /// The Room card's own path (`WorkCardPress`): the same task, the same action, so the decider is stamped identically.
    private func press(_ button: WorkCardPresentation.Button, card: WorkCard) {
        switch WorkCardPress.resolve(button, on: card) {
        case .act(let taskId, let action):
            let room = rooms.model(for: projectId)
            Task { await room.act(jobId: taskId, action, host: model.nativeHost) }
        case .openURL(let url): NSWorkspace.shared.open(url)
        case .openChat: stage.openDrawer()
        case .askChanges: changesOpen.toggle()
        case .ignored: break
        }
    }

    private func changesField(card: WorkCard) -> some View {
        let words = changesText.trimmingCharacters(in: .whitespacesAndNewlines)
        let send = {
            guard !words.isEmpty else { return }
            let room = rooms.model(for: projectId)
            Task { await room.act(jobId: card.id, .changes(text: words), host: model.nativeHost) }
            changesText = ""; changesOpen = false
        }
        return HStack(spacing: 6) {
            TextField("What should change?", text: $changesText).textFieldStyle(.plain).font(.system(size: 13)).onSubmit(send)
            Button(action: send) {
                Lucide(.arrowUp, size: 14, color: words.isEmpty ? Theme.subtle : Theme.ink).frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).disabled(words.isEmpty).accessibilityLabel("Send to \(card.duck.name)")
        }
        .padding(.leading, 12).padding(.trailing, 4).frame(height: 32)
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
    }
}

// MARK: The drawer

/// The Duck's real chat under the work: `DuckChatCard` (the rebuilt zoom view) full height, in a drawer about 45% of the Stage. Its own
/// composer is the bar's, lifted: while the drawer is open the bar is not drawn.
struct StageChatDrawer: View {
    let stage: StageModel
    let session: HostSession
    let projectId: String
    let height: CGFloat
    let window: CGFloat
    @Environment(AppModel.self) private var model
    @Environment(PondRoomStore.self) private var rooms

    private var sessionId: String { NativeAdapter.nativeId(session) ?? session.key.hostSessionId }

    var body: some View {
        let held = StageBarModel.card(sessionId: sessionId, projectId: projectId, rooms: rooms)
        VStack(spacing: 0) {
            HStack {
                Capsule().fill(Theme.lineStrong).frame(width: 36, height: 4)
                    .frame(maxWidth: .infinity).overlay(alignment: .trailing) { collapse }
            }
            .padding(.vertical, 6).contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 6)
                    .onChanged { stage.dragTranslation = Double($0.translation.height) }
                    .onEnded { stage.dragEnded(translation: Double($0.translation.height), height: Double(window)) })
            DuckChatCard(
                session: session, source: held.map { .card($0.card) } ?? .session, projectId: projectId, composerMode: .steer,
                presentation: .fullHeight, chatReady: model.lastChat == session.key, onCollapse: nil,
                onDismiss: { stage.dismiss(app: model) }, onOpenAsTab: nil, send: nil)
        }
        .frame(height: height)
        .shadow(color: .black.opacity(0.32), radius: 24, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(model.composerDuckName(session)) chat")
    }

    private var collapse: some View {
        Button { stage.closeDrawer() } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                Text(verbatim: "Collapse " + (ShortcutRegistry.keycap(.stageChatClose) ?? "\u{2318}\u{2193}")).font(.system(size: 12))
            }
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 10).frame(height: 24).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .accessibilityLabel("Collapse the chat")
    }
}
