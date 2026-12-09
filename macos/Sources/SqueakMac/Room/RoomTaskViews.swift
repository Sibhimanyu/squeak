import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room Tasks: the buttons of a duck's offer or claim and of Squeak's one quiet line. Nothing is taken or
// started until the person presses Go or Allow.

struct SmallButtonStyle: ButtonStyle {
    let role: RoomTaskButton.Role
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: role == .primary ? .semibold : .regular))
            .foregroundStyle(role == .primary ? Theme.primaryText : (role == .quiet ? Theme.muted : Theme.ink))
            .padding(.horizontal, 10).frame(minHeight: 24)
            .background {
                switch role {
                case .primary: RoundedRectangle(cornerRadius: Radius.control, style: .continuous).fill(configuration.isPressed ? Theme.primaryPressed : Theme.primaryFill)
                case .secondary: RoundedRectangle(cornerRadius: Radius.control, style: .continuous).fill(Theme.surfaceRaised.opacity(configuration.isPressed ? 0.7 : 1))
                case .quiet: RoundedRectangle(cornerRadius: Radius.control, style: .continuous).fill(Theme.surface.opacity(configuration.isPressed ? 0.7 : 0.6))
                }
            }
            .overlay { if role != .primary { RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line) } }
            .opacity(isEnabled ? 1 : 0.5)
            .pointerHand(isEnabled)
    }
}

// MARK: - Place (where a job's work happens)

/// What the chip's Change menu needs from the room: the pond's streams, the branch names already in use, and where a pick goes.
struct RoomPlaceContext: Sendable {
    var streams: [RoomStreamChoice] = []
    var taken: [String] = []
    var choose: @MainActor @Sendable (String, RoomTaskPlace) -> Void = { _, _ in }
    /// A Room message of a Task's discussion in or out: (task id, message id, included).
    var include: @MainActor @Sendable (String, String, Bool) -> Void = { _, _, _ in }
}

private struct RoomPlaceContextKey: EnvironmentKey { static let defaultValue = RoomPlaceContext() }
extension EnvironmentValues {
    var roomPlaceContext: RoomPlaceContext {
        get { self[RoomPlaceContextKey.self] }
        set { self[RoomPlaceContextKey.self] = newValue }
    }
}

/// "Works in <stream>" / "Works in new stream <name>" with a Change menu: the pond's streams, then a new stream with a name.
struct RoomPlaceChipView: View {
    let jobId: String
    let chip: RoomPlaceChip
    @Environment(\.roomPlaceContext) private var context
    @State private var naming = false
    @State private var draft = ""

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: chip.text).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle)
                .padding(.horizontal, 8).frame(minHeight: 20)
                .background(Theme.surfaceRaised, in: Capsule()).overlay(Capsule().strokeBorder(Theme.line))
            Menu("Change") {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    switch item {
                    case .stream(let s, let selected):
                        Button { context.choose(jobId, .stream(workspaceId: s.workspaceId, branch: s.branch)) } label: {
                            if selected { Label(s.branch, systemImage: "checkmark") } else { Text(verbatim: s.branch) }
                        }
                    case .newStream(let prefill, _):
                        Divider()
                        Button("New stream\u{2026}") { draft = prefill; naming = true }
                    }
                }
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().font(.system(size: 12)).foregroundStyle(Theme.muted)
            .accessibilityLabel("Change where this goes")
            .squeakPopover(isPresented: $naming, arrowEdge: .bottom) { namer }
        }
        .accessibilityElement(children: .contain)
    }

    private var items: [RoomPlaceMenuItem] {
        RoomPlaces.menu(streams: context.streams, current: chip.place, prefill: chip.prefill)
    }

    private var problem: String? { RoomPlaces.branchProblem(draft, taken: context.taken) }

    private var namer: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("New stream").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.ink)
            TextField("Stream name", text: $draft).textFieldStyle(.roundedBorder).frame(width: 240).onSubmit(commit)
            if !draft.isEmpty, let p = problem { Text(verbatim: p).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Button("Cancel") { naming = false }.buttonStyle(SmallButtonStyle(role: .quiet))
                Button("Use") { commit() }.buttonStyle(SmallButtonStyle(role: .primary)).disabled(problem != nil)
            }
        }
        .padding(12).frame(width: 264)
    }

    private func commit() {
        guard problem == nil else { return }
        context.choose(jobId, .new(branch: draft.trimmingCharacters(in: .whitespacesAndNewlines)))
        naming = false
    }
}

// MARK: - A Task with its state

/// One Task in the Room, as one inline live card in the text column (DESIGN.md 8.12): its state first (the glyph animates while
/// the Duck works), the Duck that has it, the title, then the summary when it is done. Open goes to that Duck's chat at the turn
/// the Task began in. A card that needs the owner, or is blocked, has a 3 pt amber edge. The messages it carries stay
/// trimmable while it waits, and Drop stays for anything not done.
struct RoomTaskCardView: View {
    let card: RoomTaskCard
    var at: Int64 = 0
    let act: (String, RoomTaskAction, String?) -> Void
    var open: (() -> Void)?
    @Environment(\.roomPlaceContext) private var context
    @State private var trimming = false
    @State private var hoverOwner = false
    @State private var showMilestoneDetails = false
    /// A Drop pressed and waiting out its undo window; the host hears of it only when the window ends.
    @State private var dropping: Task<Void, Never>?
    @Environment(\.roomThreads) private var threads

    private var needsYou: Bool { card.state == .blocked || card.needsYou || card.actions.contains(.approvePlan) || (card.state == .waiting && card.approvalName != nil) }

    /// The Duck that has the Task: its name is one hit target, like everywhere else in the Room.
    @ViewBuilder private var owner: some View {
        if let target = PondClick.owner(of: card), let thread = threads.first(where: { $0.sessionId == target.duck }) {
            DuckHitName(target: target, name: thread.duckName, hovering: hoverOwner, set: { hoverOwner = $0 }) {
                Text(verbatim: thread.duckName).font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
        }
    }

    @ViewBuilder private var glyph: some View {
        switch card.state {
        case .working: WorkingGlyph(slot: TideGlyph.Grid.micro.size.width, alignment: .center, grid: .micro).scaleEffect(1.5)
        case .done: Lucide(.circleCheck, size: 14, color: Theme.muted)
        case .blocked: Lucide(.triangleAlert, size: 14, color: Theme.warning)
        case .waiting where needsYou: Lucide(.triangleAlert, size: 14, color: Theme.warning)
        case .waiting, .dropped: Lucide(.circle, size: 14, color: Theme.subtle)
        }
    }

    var body: some View {
        if dropping != nil { droppedLine } else { cardBody }
    }

    /// "Dropped "title"  Undo": the card steps aside for the undo window, then the Drop goes to the host.
    private var droppedLine: some View {
        HStack(spacing: 8) {
            Text(verbatim: RoomDropUndo.line(title: card.title)).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
            Button("Undo") { dropping?.cancel(); dropping = nil }
                .buttonStyle(.squeakPlain).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).frame(minHeight: 22)
                .accessibilityLabel("Undo drop")
        }
        .roomCardInsets()
        .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
        .onDisappear { commitDrop() }
    }

    private func startDrop() {
        let id = card.taskId
        dropping = Task { @MainActor in
            try? await Task.sleep(for: .seconds(RoomDropUndo.seconds))
            guard !Task.isCancelled else { return }
            dropping = nil
            act(id, .drop, nil)
        }
    }

    /// The row went away while the undo window was open: the person meant it, so the Drop goes now.
    private func commitDrop() {
        guard let t = dropping else { return }
        t.cancel(); dropping = nil
        act(card.taskId, .drop, nil)
    }

    private var cardBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                glyph.frame(width: 18, height: 18)
                Text(verbatim: card.status).font(.system(size: 12, weight: .semibold)).foregroundStyle(card.state == .blocked ? Theme.negative : Theme.muted)
                owner
                Spacer(minLength: 8)
                if at > 0 { Text(verbatim: RoomRipples.clock(at)).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.subtle) }
            }
            Text(verbatim: card.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 8)
            if let r = card.result {
                Text(verbatim: r).font(.system(size: 14)).foregroundStyle(Theme.ink.opacity(0.92)).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 4)
            }
            if let c = card.suggestion?.carriesText {
                Text(verbatim: c).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).padding(.top, 4)
            }
            if let g = card.suggestion?.goesToText { Text(verbatim: g).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).padding(.top, 2) }
            if let line = card.routing { routingLine(line).padding(.top, 4) }
            if let p = card.parentTitle { Text(verbatim: "Part of \(p)").font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.top, 4) }
            if let f = card.failureLine {
                Text(verbatim: f).font(.system(size: 12)).foregroundStyle(card.needsYou ? Theme.negative : Theme.muted).padding(.top, 4)
            }
            if !card.milestonePoints.isEmpty { milestones }
            if let f = card.filesLine {
                Text(verbatim: f).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(2).padding(.top, 4)
            }
            if let e = card.error { Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative).padding(.top, 4) }
            if let n = card.pendingNote { Text(verbatim: n).font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.top, 4) }
            if let c = card.place, card.pendingNote == nil { RoomPlaceChipView(jobId: card.taskId, chip: c).padding(.top, 4) }
            if open != nil || card.trimmable || !card.actions.isEmpty || card.planSwitch != nil {
                HStack(spacing: 8) {
                    ForEach(card.actions, id: \.self) { a in
                        switch a {
                        case .go(let sessionId, let name): Button(card.label(for: a)) { act(card.taskId, .go(sessionId: sessionId), name) }.buttonStyle(SmallButtonStyle(role: .primary))
                        case .newDuck: Button(card.label(for: a)) { act(card.taskId, .newThread, nil) }.buttonStyle(SmallButtonStyle(role: .secondary))
                        default: EmptyView()
                        }
                    }
                    if let open {
                        Button(action: open) {
                            HStack(spacing: 6) { Lucide(.externalLink, size: 13, color: Theme.ink); Text("Open") }
                        }
                        .buttonStyle(SmallButtonStyle(role: .secondary)).accessibilityLabel("Open the Duck\u{2019}s chat")
                    }
                    if card.trimmable {
                        Button { trimming = true } label: {
                            Text(verbatim: card.discussionSummary).font(.system(size: 12)).foregroundStyle(Theme.muted)
                        }
                        .buttonStyle(.squeakPlain).accessibilityLabel("Choose the messages this task carries")
                        .squeakPopover(isPresented: $trimming, arrowEdge: .bottom) { trimList }
                    }
                    if card.actions.contains(.approvePlan) {
                        Button(card.label(for: .approvePlan)) { act(card.taskId, .approvePlan, nil) }.buttonStyle(SmallButtonStyle(role: .primary))
                    }
                    if let first = card.planSwitch {
                        Toggle("Plan first", isOn: Binding(get: { first }, set: { act(card.taskId, .planMode(first: $0), nil) }))
                            .toggleStyle(.checkbox).font(.system(size: 12)).foregroundStyle(Theme.muted)
                            .help(card.planNote ?? "The duck posts a short plan and waits for your approval")
                    }
                    // The rest, in the daemon's order.
                    ForEach(card.actions.filter { $0 == .continue || $0 == .resume || $0 == .pause || $0 == .drop }, id: \.self) { a in
                        switch a {
                        case .continue: Button(card.label(for: a)) { act(card.taskId, .continueTask, nil) }.buttonStyle(SmallButtonStyle(role: .secondary))
                        case .resume: Button(card.label(for: a)) { act(card.taskId, .resume, nil) }.buttonStyle(SmallButtonStyle(role: .secondary))
                        case .pause: Button(card.label(for: a)) { act(card.taskId, .pause, nil) }.buttonStyle(SmallButtonStyle(role: .quiet))
                        case .drop: Button(card.label(for: a)) { startDrop() }.buttonStyle(SmallButtonStyle(role: .quiet))
                        default: EmptyView()
                        }
                    }
                }
                .padding(.top, 12)
            }
        }
        .padding(.horizontal, CGFloat(RoomChannel.taskInset)).padding(.vertical, CGFloat(RoomChannel.taskInset)).padding(.leading, needsYou ? 3 : 0)
        // The message column's width and leading edge: the card never runs past the text above it.
        .frame(maxWidth: CGFloat(RoomRowPlan.cardWidth), alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: CGFloat(RoomChannel.taskRadius), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: CGFloat(RoomChannel.taskRadius), style: .continuous).strokeBorder(Theme.line).allowsHitTesting(false))
        .overlay(alignment: .leading) { if needsYou { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .clipShape(RoundedRectangle(cornerRadius: CGFloat(RoomChannel.taskRadius), style: .continuous))
        .roomCardInsets()
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityLabel(card.spoken)
    }

    /// 29.1: the Task's Milestones as bullets (the host decided which; this only draws), and Details for the older ones.
    private var milestones: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(card.milestonePoints.enumerated()), id: \.offset) { _, point in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: "\u{2022}").foregroundStyle(Theme.subtle)
                    Text(verbatim: point).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                }
                .font(.system(size: 14)).lineSpacing(3)
            }
            if let details = card.milestoneDetails {
                Button { showMilestoneDetails = true } label: {
                    Text("Details").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).padding(.top, 4)
                .squeakPopover(isPresented: $showMilestoneDetails, arrowEdge: .bottom) {
                    ScrollView {
                        Text(verbatim: details).font(.system(size: 14)).lineSpacing(3).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                    }
                    .frame(width: 420).frame(maxHeight: 320)
                }
            }
        }
        .padding(.top, 8).padding(.leading, 2)
    }

    /// The one quiet routing line; while the Task waits, one tap gives it to another Duck.
    private func routingLine(_ line: RoomRoutingLine) -> some View {
        HStack(spacing: 6) {
            if !line.text.isEmpty { Text(verbatim: line.text).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail) }
            if !line.choices.isEmpty {
                Menu {
                    ForEach(line.choices) { c in
                        Button(c.name) { act(card.taskId, .reroute(duckId: c.duckId), nil) }
                    }
                } label: {
                    Text("Change").font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("Give this task to another duck")
            }
        }
    }

    private var trimList: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Messages this task carries").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.ink)
            Text("Untick what the duck does not need. It gets the rest with the task.").font(.system(size: 12)).foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(card.discussion) { m in
                        Toggle(isOn: Binding(
                            get: { !card.excluded.contains(m.id) },
                            set: { context.include(card.taskId, m.id, $0) })
                        ) {
                            (Text(verbatim: m.author + ": ").fontWeight(.semibold).foregroundStyle(Theme.ink)
                                + Text(verbatim: m.text).foregroundStyle(Theme.muted))
                                .font(.system(size: 12)).lineLimit(3).fixedSize(horizontal: false, vertical: true)
                        }
                        .toggleStyle(.checkbox)
                    }
                }
            }
            .frame(maxHeight: 260)
        }
        .padding(12).frame(width: 320)
    }
}
