import AppKit
import SqueakIcons
import SqueakMarkup
import SqueakMacCore
import SwiftUI

// MARK: - Messages

/// One finished transcript row as a stable, Equatable view: SwiftUI skips its body, and so the measuring of the whole
/// 40-row stack under it, unless something the row draws changed. The closure is left out of the comparison (a closure is
/// never equal, which re-ran every row on every pass of the detail view); `canAnswer`, which gates it, is compared.
struct MessageRowView: View, Equatable {
    let message: ChatMessage
    var agentName: String
    var canOpenHost: Bool
    var agentWorking: Bool
    var layout: ChoiceLayout?
    var canAnswer: Bool
    var onChoose: (ChoiceCard) -> Void
    var muted: Bool
    var history: HistoryHandle?
    var footer: TurnFooter?
    var isNewest = false

    nonisolated static func == (a: MessageRowView, b: MessageRowView) -> Bool {
        a.message == b.message && a.agentName == b.agentName && a.canOpenHost == b.canOpenHost && a.agentWorking == b.agentWorking
            && a.layout == b.layout && a.canAnswer == b.canAnswer && a.muted == b.muted
            && a.history == b.history && a.footer == b.footer && a.isNewest == b.isNewest
    }

    var body: some View {
        MessageView(
            message: message, agentName: agentName, canOpenHost: canOpenHost, agentWorking: agentWorking, layout: layout,
            canAnswer: canAnswer, onChoose: onChoose, muted: muted, history: history, footer: footer, isNewest: isNewest)
    }
}

struct MessageView: View {
    let message: ChatMessage
    var agentName: String
    var canOpenHost: Bool
    /// Whether the agent is still mid-turn, which decides if a queued message still reads "Queued".
    var agentWorking = true
    var layout: ChoiceLayout?
    var canAnswer = true
    var onChoose: (ChoiceCard) -> Void = { _ in }
    /// The previous turn's agent message while a new one is being worked on.
    var muted = false
    /// A Squeak chat's user message: Edit, Fork from here and Restore files on hover (HistoryViews.swift).
    var history: HistoryHandle?
    /// The line under the last agent message of a finished turn (elapsed, time of day, copy, more).
    var footer: TurnFooter?
    /// The newest finished reply of the chat: its actions row stays drawn at rest (new layout).
    var isNewest = false
    @State private var hovering = false
    @State private var settled = false
    @Environment(AppModel.self) private var model
    @Environment(HistoryModel.self) private var historyModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.pathLinker) private var linker

    /// A picture's path as Conductor's token names it (relative to the chat's folder) made absolute.
    private func absolute(_ path: String) -> String {
        path.hasPrefix("/") ? path : ((linker?.cwd).map { $0 + "/" + path } ?? path)
    }
    private var pictures: (words: String, paths: [String]) { ImageAttachments.split(message.text) }

    var body: some View {
        if message.role == .user, message.steered == true, history == nil || historyModel.editingTurn != history?.turn.turn {
            SteerCard(text: message.text, state: .taken, cwd: linker?.cwd)
        } else if message.role == .user { userBody } else { agentBody.opacity(muted ? 0.62 : 1) }
    }

    /// Your message, by where it has got to, with no words under it: reduced opacity while it is going out, full once the
    /// agent has it (a quick fade in), a danger outline and an inline Retry when it did not go. The time shows on hover.
    private var userBody: some View {
        let look = SentBubble.look(message)
        let time = message.at?.formatted(date: .omitted, time: .shortened)
        return VStack(alignment: .trailing, spacing: 4) {
            // A teammate's message in this chat says who wrote it, so it never reads as the person's own.
            if let chip = AuthorChip.of(message) { AuthorChipView(chip: chip).padding(.trailing, 4) }
            if let history, historyModel.editingTurn == history.turn.turn, historyModel.hostId == model.hostId(history.session) {
                HistoryEditor(handle: history)
            } else { UserBubbleLayout(id: message.id, content: message.text.hashValue) {
                VStack(alignment: .leading, spacing: 8) {
                    // New layout: the pictures stay where they were typed, as the composer's chips (a click shows one).
                    if MacLayoutPreference.shared.isNew, !pictures.paths.isEmpty {
                        InlineMessageText(text: message.text, folder: linker?.cwd)
                    } else {
                    if !pictures.words.isEmpty || pictures.paths.isEmpty { Text(verbatim: pictures.words) }
                    if !pictures.paths.isEmpty {
                        PictureFlow {
                            ForEach(Array(pictures.paths.enumerated()), id: \.offset) { _, path in
                                StepImageView(path: absolute(path), caption: nil, card: false, maxHeight: PictureLayout.bubbleMaxHeight,
                                              maxWidth: Metrics.workbenchColumn * CGFloat(Tokens.Workbench.userBubbleMaxFraction) - 28, alwaysShow: true)
                            }
                        }
                    }
                    }
                }
                    .font(Typo.reading).lineSpacing(CGFloat(Tokens.Workbench.readingLine - Tokens.Workbench.readingSize) - 3.6)
                    .foregroundStyle(Theme.ink)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Theme.surface, in: UserBubbleShape())
                    .overlay(UserBubbleShape().strokeBorder(look == .failed ? Theme.negative : Theme.line, lineWidth: look == .failed ? 1.5 : 1))
                    // The host's copy of our own send replaces the dimmed local one: it fades up to full.
                    .opacity(look == .taken && message.clientId != nil && !settled ? SentBubble.sendingOpacity : SentBubble.opacity(look))
                    .animation(Motion.standard, value: look)
                    .onAppear { if reduceMotion { settled = true } else { withAnimation(Motion.standard) { settled = true } } }
                    .modifier(FailureHelp(reason: message.failureReason))
            } }
            HStack(spacing: 8) {
                // Reserved, so hovering never moves the line.
                if let history, historyModel.editingTurn != history.turn.turn {
                    HistoryActions(handle: history).opacity(hovering ? 1 : 0)
                }
                if look == .failed {
                    Button("Retry") { model.retryFailed(message) }
                        .buttonStyle(.squeakPlain).font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.negative)
                        .accessibilityHint(message.failureReason ?? "This message was not sent")
                } else if let time {
                    Text(verbatim: time).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted).opacity(hovering ? 1 : 0)
                }
            }
        }
        .onHover { hovering = $0 }
    }

    private var agentBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let layout {
                if !layout.before.isEmpty { MessageText(markdown: layout.before, style: .reading) }
                QuestionCardView(model: QuestionCardModel(layout: layout), agent: agentName,
                                 choose: canAnswer ? { i in if i < layout.cards.count { onChoose(layout.cards[i]) } } : nil)
                    .cardKeys(.question, optionCount: layout.cards.count, composerHasText: !model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, busy: !canAnswer) { action in
                        if case .answer(let i) = action, i < layout.cards.count { onChoose(layout.cards[i]) }
                    }
                if !layout.after.isEmpty { MessageText(markdown: layout.after, style: .reading) }
            } else {
                MessageText(markdown: message.text, style: .reading)
            }
            if let footer, !MacLayoutPreference.shared.isNew { TurnFooterView(footer: footer, messageText: message.text) }
            // New layout: the actions row sits directly under the last line, left-aligned with the text. It always owns its
            // height (only its opacity changes), so it never covers text and nothing jumps when it appears.
            if let footer, MacLayoutPreference.shared.isNew {
                MessageActionBar(footer: footer, messageText: message.text, overMessage: hovering, isNewest: isNewest)
                    .padding(.top, CGFloat(MessageActionBarState.gapAbove - 10))
            }
        }
        .modifier(NewLayoutHover(active: footer != nil && MacLayoutPreference.shared.isNew, hovering: $hovering))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(layout != nil ? "\(agentName) is waiting for your answer" : "")
    }
}

/// 8.4 option row: letter in a `radius-chip` square, title in `label`, the detail beneath, and the
/// word "recommended" in `muted` when the agent marked one (never coloured, never pre-selected).
/// Tapping sends just the letter. The row sits on Liquid Glass (Glass.swift); no state colour on it.
struct AnswerCard: View {
    let card: ChoiceCard
    var isEnabled = true
    var action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                Text(card.letter)
                    .font(Typo.label)
                    .foregroundStyle(Theme.muted)
                    .frame(width: 26, height: 26)
                    .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.chip))
                    .overlay(RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.line))
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: card.title).font(Typo.label).foregroundStyle(Theme.ink)
                    if let d = card.detail {
                        Text(verbatim: d).font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 12)
                if card.isRecommended {
                    Text("recommended").font(Typo.meta).foregroundStyle(Theme.muted)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        }
        .buttonStyle(CardPressStyle(hovering: hovering))
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.5)
        .onHover { hovering = $0 }
        .accessibilityLabel("Answer \(card.letter): \(card.title)\(card.isRecommended ? ", recommended" : "")")
        .accessibilityHint(card.detail ?? "")
    }
}

struct CardPressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var hovering: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .squeakGlass(radius: Radius.card, interactive: true)
            .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(hovering ? Theme.lineStrong : Theme.line))
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.985 : 1)
            .pressFeedback(configuration.isPressed)
            .pointerHand(isEnabled)
    }
}

struct ConversationHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// The top of the conversation: "Load earlier messages" while there are some (it loads by itself when
/// scrolled to), a spinner while a page is read, a retry when it failed, "Start of chat" at the end.
struct EarlierRow: View {
    let paging: EarlierPaging
    var kind: TranscriptWindow.EarlierKind = .load
    var onLoad: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            switch kind {
            case .none:
                Color.clear.frame(height: 1)
            case .loading:
                TideGlyph(color: Theme.muted, grid: .mini)
                Text("Loading earlier messages…").font(Typo.meta).foregroundStyle(Theme.muted)
            case .failed:
                let error = paging.error ?? ""
                Text(verbatim: error).font(Typo.meta).foregroundStyle(Theme.negative)
                Button("Try again", action: onLoad).buttonStyle(.squeakPlain).font(Typo.meta.weight(.medium))
                ReportProblemButton(problem: error, place: "Conversation › Earlier messages", title: "Report")
            case .start:
                Text("Start of chat").font(Typo.meta).foregroundStyle(Theme.subtle)
            case .load:
                Button("Load earlier messages", action: onLoad).buttonStyle(.squeakPlain)
                    .font(Typo.meta.weight(.medium)).foregroundStyle(Theme.muted)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(minHeight: kind == .none ? 1 : 20)
        .accessibilityElement(children: .combine)
    }
}

/// The person's bubble: radius 16, the corner on their side (bottom trailing) drops to 6 so it points at the speaker.
struct UserBubbleShape: InsettableShape {
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let big = CGFloat(Tokens.Workbench.userBubbleRadius), tight = CGFloat(Tokens.Workbench.userBubbleTightRadius)
        return UnevenRoundedRectangle(
            topLeadingRadius: big, bottomLeadingRadius: big, bottomTrailingRadius: tight, topTrailingRadius: big, style: .continuous
        ).path(in: rect.insetBy(dx: inset, dy: inset))
    }

    func inset(by amount: CGFloat) -> UserBubbleShape { var s = self; s.inset += amount; return s }
}

/// "1m 19s · 4:03 PM", then Copy and a ⋯ menu, under a finished turn's last message (§8.10). Quiet by default
/// (`subtle`, `footnote`); the two buttons come to `muted` on hover. Reserved height, so nothing jumps.
struct TurnFooterView: View {
    let footer: TurnFooter
    /// This message's own text, for the Copy button.
    let messageText: String
    @State private var copied = false

    var body: some View {
        HStack(spacing: 8) {
            let line = footer.line { $0.formatted(date: .omitted, time: .shortened) }
            if !line.isEmpty { Text(verbatim: line).font(Typo.footnote).monospacedDigit().foregroundStyle(Theme.subtle) }
            Button { copy(messageText) } label: {
                Lucide(copied ? .check : .copy, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Copy this message").accessibilityLabel("Copy this message")
            SqueakMenu {
                Button("Copy whole turn") { copy(footer.turnText) }
            } label: {
                Lucide(.ellipsis, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("More").accessibilityLabel("More")
            Spacer(minLength: 0)
        }
        .frame(height: 24)
    }

    private func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        copied = true
        Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
    }
}

/// Proposes a bubble width from the centered row, never the surrounding ScrollView's viewport. The bubble's height is a
/// pure function of its text and width, so it is measured once per (message id, text, width) (`TextHeightCache`) and a
/// relayout of the stack at the same width never typesets the text again.
struct UserBubbleLayout: Layout {
    var id: String
    var content: Int

    private func bubbleWidth(_ proposal: ProposedViewSize) -> CGFloat {
        TextHeightCache.usableWidth(proposal.width, fallback: Metrics.workbenchColumn) * CGFloat(Tokens.Workbench.userBubbleMaxFraction)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = TextHeightCache.usableWidth(proposal.width, fallback: Metrics.workbenchColumn)
        guard let bubble = subviews.first else { return CGSize(width: width, height: 0) }
        let w = bubbleWidth(proposal)
        let height = TextHeightCache.shared.height(for: .init(id: id, content: content, width: w)) {
            bubble.sizeThatFits(ProposedViewSize(width: w, height: nil)).height
        }
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.maxX, y: bounds.minY), anchor: .topTrailing,
                             proposal: ProposedViewSize(width: bounds.width * CGFloat(Tokens.Workbench.userBubbleMaxFraction), height: nil))
    }
}

/// A message steered into a running turn, drawn inline in the stream: a compact tinted card on the
/// right, the words and the attachments as small chips. Waiting it is dimmed with muted text (and "Waiting for helper…"
/// when a foreground helper holds it); the moment the agent takes it in the same card turns solid in place and the steps
/// carry on beneath it.
struct SteerCard: View {
    enum Look: Equatable { case waiting(helper: String?), taken }
    let text: String
    var state: Look
    var cwd: String?
    /// "Send now" on a steer a helper holds; nil when the host cannot (an older one) or it is not waiting.
    var sendNow: (() async -> Void)?
    @State private var sending = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Environment(\.pathLinker) private var linker
    private var parts: (words: String, paths: [String]) { ImageAttachments.split(text) }
    private func absolute(_ path: String) -> String {
        path.hasPrefix("/") ? path : ((cwd ?? linker?.cwd).map { $0 + "/" + path } ?? path)
    }
    private var waiting: Bool { if case .waiting = state { true } else { false } }

    var body: some View {
        VStack(alignment: .trailing, spacing: 3) {
            VStack(alignment: .leading, spacing: 6) {
                if MacLayoutPreference.shared.isNew, !parts.paths.isEmpty {
                    InlineMessageText(text: text, folder: cwd ?? linker?.cwd, font: Typo.body, color: waiting ? Theme.muted : Theme.ink)
                } else {
                if !parts.words.isEmpty {
                    Text(verbatim: parts.words).font(Typo.body).foregroundStyle(waiting ? Theme.muted : Theme.ink).textSelection(.enabled)
                }
                if !parts.paths.isEmpty {
                    PictureFlow {
                        ForEach(Array(parts.paths.enumerated()), id: \.offset) { _, path in
                            StepImageView(path: absolute(path), caption: nil, card: false, maxHeight: PictureLayout.steerMaxHeight,
                                          maxWidth: 320, alwaysShow: true)
                        }
                    }
                }
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
            .opacity(waiting ? SentBubble.sendingOpacity : 1)
            if case .waiting(let helper?) = state {
                HStack(spacing: 8) {
                    Text(verbatim: "Waiting for \(helper)…").font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
                    if let sendNow {
                        Button("Send now") { sending = true; Task { await sendNow(); sending = false } }
                            .buttonStyle(.squeakPlain).disabled(sending)
                            .font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink)
                            .help("Stops the helper and sends this now")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .animation(reduceMotion ? nil : Motion.standard, value: state)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(waiting ? "Steering, waiting: \(text)" : "Steered into the turn: \(text)")
    }
}

/// A tooltip only when there is something to say: an empty `.help("")` on every sent bubble still installs a tracking
/// area that the scroll re-hit-tests each frame.
private struct FailureHelp: ViewModifier {
    let reason: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let reason, !reason.isEmpty { content.help(reason) } else { content }
    }
}


/// New layout only: tracks the pointer over a message that has an action bar. A plain modifier so the old layout's
/// view tree is untouched (no tracking area is installed when it is off or the message has no bar).
private struct NewLayoutHover: ViewModifier {
    let active: Bool
    @Binding var hovering: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if active { content.contentShape(Rectangle()).onHover { hovering = $0 } } else { content }
    }
}


/// The author chip over a message: the name from the item's `author` field. A person is a name in `muted`; a Duck or
/// Squeak wears its kind as a `selected` chip after the name, so the three never read alike (DESIGN.md: never colour alone).
struct AuthorChipView: View {
    let chip: AuthorChip

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: chip.name).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
            if let tag = chip.tag {
                Text(verbatim: tag).font(Typo.meta).foregroundStyle(Theme.muted)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.chip))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(chip.accessibilityLabel)
    }
}
