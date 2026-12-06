import SwiftUI
import SqueakMacCore

// A Squeak chat's transcript, drawn from the timeline (`TurnTimeline`): one block per turn, keyed by the turn's row id;
// inside it the prompt, the turn's work and the agent's words, each keyed by its own step id. A row that exists is
// never replaced and never moves: data that arrives again changes nothing, and only a row that did not exist before fades in.

/// A newly inserted row fades in over a short beat. Opacity only: no offset, no scale, no relayout. Rows present when
/// the chat loaded, and rows added while the reader is up the page, never animate.
struct InsertFade: ViewModifier {
    @State private var shown: Bool

    init(enabled: Bool) { _shown = State(initialValue: !enabled) }

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            // The animation is scoped to this row's opacity (never a transaction other views in the frame join).
            .animation(Motion.quick, value: shown)
            .onAppear { if !shown { shown = true } }
    }
}

extension View {
    func insertFade(_ enabled: Bool) -> some View { modifier(InsertFade(enabled: enabled)) }
}

/// The turns of the open chat, as `ChatFeed` lays them out. `message` draws a chat message (the prompt or one of the
/// agent's) as the rest of the chat does. Every row keeps its id and its place: see `ChatFeed`.
struct NativeTurnsContent<Message: View, Queued: View>: View {
    let feed: ChatFeed
    let details: [String: ToolDetail]
    /// The viewer's own member id in a pond (their prompts carry no name); nil on the owner's own Mac.
    var me: String?
    /// Turns at or past this index arrived after the chat loaded: they fade in (only while the reader follows the end).
    var fadeFrom: Int?
    var followsEnd: Bool
    /// What the message rows draw that is not in the turn (which message holds the answer buttons, whether they work):
    /// the turn views skip their body on equal turns, so a change here must reach them through equality.
    var renderKey = ""
    /// The zoomed Duck's chat: replies carry the Duck's name and avatar on the first message of a run, steps are compact lines,
    /// steers are bubbles (`DuckTranscript`). Nil: the chat as every other native chat draws it. The rows come from `feed` and
    /// `details`, never from the live chat, so a read-only source draws the same.
    var duck: DuckIdentity?
    /// The zoom's title: a prompt that says the same is not drawn (the task is the card's title).
    var hidingPrompt: String?
    var filesLine: (TimelineTurn) -> String?
    /// The text being written: drawn as the running turn's last row, the place its finished message takes.
    var stream: StreamingTextBuffer?
    @ViewBuilder let message: (ChatMessage) -> Message
    /// A prompt waiting in the queue: its one line (it opens to the whole message and Steer / Edit / Remove).
    @ViewBuilder let queuedActions: (TimelineTurn) -> Queued

    var body: some View {
        let plans = duck == nil ? [:] : DuckTranscript.plan(turns: feed.turns, details: details, me: me, timeText: { DuckTranscript.clock($0) })
        ForEach(Array(feed.turns.enumerated()), id: \.element.id) { index, turn in
            NativeTurnView(turn: turn, duck: duck, hidingPrompt: hidingPrompt, plan: plans[turn.id], details: details, me: me, filesLine: filesLine(turn), renderKey: renderKey,
                           waitingSteers: feed.waitingSteers.isEmpty ? [] : feed.waitingSteers.filter { id in turn.steps.contains { $0.id == id } },
                           stream: turn.id == feed.streamingTurn ? stream : nil,
                           message: message, queuedActions: queuedActions)
                .equatable()
                .insertFade(TurnFade.fades(index: index, floor: fadeFrom, followsEnd: followsEnd))
                .padding(.top, index == 0 ? ChatSpacing.turnToMessage : ChatSpacing.messageToMessage)
                .id(turn.id)
                .onAppear { PerfSignpost.end(.chatFirstPaint); PerfSignpost.end(.duckOpen) }
        }
    }
}

/// Equatable on what it draws (the turn, the tool details, the viewer, the files line, which steers wait; never the
/// builders), so a refresh that changed only the newest turn leaves every earlier turn's body unevaluated. The text
/// being written updates on its own (`StreamingRow` reads the buffer), without evaluating this.
private struct NativeTurnView<Message: View, Queued: View>: View, Equatable {
    nonisolated static func == (a: NativeTurnView<Message, Queued>, b: NativeTurnView<Message, Queued>) -> Bool {
        a.turn == b.turn && a.duck == b.duck && a.hidingPrompt == b.hidingPrompt && a.plan == b.plan && a.me == b.me && a.filesLine == b.filesLine && a.renderKey == b.renderKey && a.details == b.details && a.waitingSteers == b.waitingSteers
            && (a.stream == nil) == (b.stream == nil)
    }

    let turn: TimelineTurn
    let duck: DuckIdentity?
    let hidingPrompt: String?
    let plan: DuckTranscript.TurnPlan?
    let details: [String: ToolDetail]
    let me: String?
    let filesLine: String?
    let renderKey: String
    let waitingSteers: Set<String>
    let stream: StreamingTextBuffer?
    @ViewBuilder let message: (ChatMessage) -> Message
    @ViewBuilder let queuedActions: (TimelineTurn) -> Queued

    var body: some View {
        if let duck, let plan { duckBody(duck, plan) } else { chatBody }
    }

    /// The zoomed Duck's turn: its rows in the order they happened, ended turns too (nothing regroups when a turn ends).
    private func duckBody(_ duck: DuckIdentity, _ plan: DuckTranscript.TurnPlan) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            promptRow
            ForEach(plan.rows) { row in
                duckRow(row, duck).padding(.top, ChatSpacing.turnToMessage)
            }
            if let stream {
                StreamingRow(buffer: stream) { text in
                    reply(ChatMessage(id: "native-streaming", role: .assistant, text: text), first: plan.streamFirst, duck)
                }
                .padding(.top, ChatSpacing.messageToMessage)
            }
            if let filesLine {
                Text(verbatim: filesLine).font(Typo.meta).foregroundStyle(Theme.muted).padding(.top, ChatSpacing.turnToMessage)
            }
            failure
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func duckRow(_ row: DuckTranscript.Row, _ duck: DuckIdentity) -> some View {
        switch row {
        case .reply(let id, let first):
            if let step = turn.steps.first(where: { $0.id == id }) { reply(turn.message(for: step), first: first, duck) }
        case .steps(_, let items): DuckStepsView(items: items)
        case .thinking(_, let step):
            let live = step.text == NativeLiveState.thinkingText
            ThinkingRow(text: live ? "" : step.text, seconds: nil, live: live)
        case .steer(let id, let caption, let text, let author):
            DuckSteerView(caption: caption, text: text, author: author, waiting: waitingSteers.contains(id))
        case .error(_, let text): Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.warning).textSelection(.enabled)
        }
    }

    private func reply(_ m: ChatMessage, first: Bool, _ duck: DuckIdentity) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if first { DuckReplyHeader(duck: duck) }
            message(m).frame(maxWidth: CGFloat(DuckTranscript.maxLine), alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var promptRow: some View {
        switch ChatFeed.promptStyle(turn) {
        case .queuedLine: queuedActions(turn)
        case .bubble:
            if let prompt = turn.promptMessage(me: me), !DuckTranscript.hidesPrompt(turn.prompt, title: hidingPrompt) { message(prompt) }
        case .none: EmptyView()
        }
    }

    @ViewBuilder private var failure: some View {
        if case .ended(.failed) = turn.state, let why = turn.error, !why.isEmpty {
            Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.warning)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .padding(.top, ChatSpacing.messageToMessage)
        }
    }

    private var chatBody: some View {
        let segments = TimelineSteps.segments(of: turn, details: details)
        return VStack(alignment: .leading, spacing: 0) {
            switch ChatFeed.promptStyle(turn) {
            case .queuedLine: queuedActions(turn)
            case .bubble: if let prompt = turn.promptMessage(me: me) { message(prompt) }
            case .none: EmptyView()
            }
            ForEach(segments) { segment in
                switch segment {
                case .work(_, let steps, let live):
                    work(steps, live: live).padding(.top, ChatSpacing.turnToMessage)
                case .message(let id):
                    if let step = turn.steps.first(where: { $0.id == id }) {
                        message(turn.message(for: step)).padding(.top, ChatSpacing.messageToMessage)
                    }
                case .steer(let id, let text, let author):
                    VStack(alignment: .leading, spacing: 2) {
                        if let name = TimelineLabels.author(author, me: me) {
                            Text(verbatim: name).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1).accessibilityLabel("From \(name)")
                        }
                        // Dimmed until the agent reads it, then solid: the same row, in the same place.
                        SteerCard(text: text, state: waitingSteers.contains(id) ? .waiting(helper: nil) : .taken, cwd: nil)
                    }
                    .padding(.top, ChatSpacing.messageToMessage)
                }
            }
            if let stream {
                StreamingRow(buffer: stream) { text in
                    message(ChatMessage(id: "native-streaming", role: .assistant, text: text))
                }
            }
            if case .ended(.failed) = turn.state, let why = turn.error, !why.isEmpty {
                Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.warning)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    .padding(.top, ChatSpacing.messageToMessage)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func work(_ steps: [ActivityStep], live: Bool) -> some View {
        if live {
            TurnBlockView(block: TurnFolding.block(steps: steps, working: true), filesLine: nil)
        } else if !TurnFolding.finished(steps: steps).folded.isEmpty {
            // A finished turn: one quiet line, "Worked for 1m 42s · 6 steps", that opens to its steps. Closed until asked.
            FoldedTurnView(steps: steps, steers: [], filesLine: filesLine)
        }
    }
}
