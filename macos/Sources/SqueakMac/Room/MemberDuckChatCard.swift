import SqueakIcons
import SqueakMacCore
import SwiftUI

// A Member's zoom of an Owner's Duck (docs/ponds.md, "Member zoom"): the same card as the owner's `DuckChatCard`, read-only. The rows come
// from `MemberDuckTimeline` (relay-fed), are adapted by `MemberTranscriptAdapter` (Core) and drawn by the zoom's own transcript parts,
// so runs, steps and steer captions look the same as live. There is no stop, approve, edit or queue control anywhere here; the one way
// to speak is the composer, and what it does is the Pond policy's (`MemberZoomPlan`). Every decision is in Core; this only draws.

struct MemberDuckChatCard: View {
    let timeline: MemberDuckTimeline
    let card: WorkCard?
    var onCollapse: (() -> Void)?
    /// The Pond's name, for the header's "anyone in <pond> can steer" (unknown: left out).
    var pondName = ""

    var body: some View {
        let plan = MemberZoomPlan(timeline)
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        VStack(spacing: 0) {
            header
            Rectangle().fill(Theme.line).frame(height: 1)
            if let line = plan.asOfLine {
                Text(verbatim: line).font(Typo.meta).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.top, 10)
            }
            transcript(plan)
            MemberZoomComposer(timeline: timeline, plan: plan)
        }
        .background(Theme.surfaceRaised, in: shape)
        .overlay { shape.strokeBorder(Theme.line).allowsHitTesting(false) }
        .clipShape(shape)
        // Reads while the zoom is up; the Room stops it on collapse and the card stops it again if it leaves some other way.
        .onAppear { timeline.start() }
        .onDisappear { timeline.stop() }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            DuckAvatar(sessionId: timeline.duckId, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                let words = ZoomHeaderPlan(.init(
                    target: card == nil ? .session : .card, duckName: timeline.duckName, askerName: card?.askedBy.name ?? "",
                    cardTitle: card?.title ?? "", sessionTitle: "", stepCount: card?.stepCount ?? 0, pondName: pondName,
                    showsCode: false, streams: [], contextPercent: nil, isSqueakChat: false, ducksMode: false, showsCreatePR: false,
                    hasBranch: false, hasFolder: false, canShare: false, offersOpenIn: false, hasDuckLife: false, isOpen: true))
                Text(verbatim: words.title).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                if !words.subline.isEmpty {
                    Text(verbatim: words.subline).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                }
            }
            Spacer(minLength: 8)
            Text(verbatim: "Read-only").font(.system(size: 12)).foregroundStyle(Theme.subtle)
            if let onCollapse {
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

    @ViewBuilder private func transcript(_ plan: MemberZoomPlan) -> some View {
        if plan.showsTranscript {
            let duck = DuckIdentity(name: timeline.duckName, colourSeed: timeline.duckId)
            ScrollView {
                MemberTranscriptBody(rows: MemberTranscriptAdapter.rows(timeline.rows), duck: duck, hidingPrompt: card?.title).equatable()
                    .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.vertical, 16)
            }
            .defaultScrollAnchor(.bottom)
        } else {
            Text(verbatim: plan.notice ?? "").font(Typo.meta).foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(CGFloat(RoomZoomMetrics.edgeInset))
        }
    }
}

/// The transcript, read-only: the zoom's own row views over `DuckTranscript.plan`. Equatable on the rows, so a refresh that read nothing
/// new draws nothing.
private struct MemberTranscriptBody: View, Equatable {
    let rows: ZoomTranscriptRows
    let duck: DuckIdentity
    /// The card's title: an opening prompt that says the same is not drawn again (the task is the title).
    var hidingPrompt: String?

    var body: some View {
        let plans = DuckTranscript.plan(rows, timeText: { DuckTranscript.clock($0) })
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.turns.enumerated()), id: \.element.id) { index, turn in
                VStack(alignment: .leading, spacing: 0) {
                    prompt(turn)
                    ForEach(plans[turn.id]?.rows ?? []) { row in
                        self.row(row, turn).padding(.top, ChatSpacing.turnToMessage)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, index == 0 ? 0 : ChatSpacing.messageToMessage)
            }
        }
    }

    @ViewBuilder private func prompt(_ turn: TimelineTurn) -> some View {
        if ChatFeed.promptStyle(turn) == .bubble, !turn.prompt.isEmpty, !DuckTranscript.hidesPrompt(turn.prompt, title: hidingPrompt) {
            let name = TimelineLabels.author(turn.author, me: rows.me)
            DuckSteerView(
                caption: name ?? "You", text: turn.prompt, author: turn.author, waiting: false)
        }
    }

    @ViewBuilder private func row(_ row: DuckTranscript.Row, _ turn: TimelineTurn) -> some View {
        switch row {
        case .reply(let id, let first):
            if let step = turn.steps.first(where: { $0.id == id }) {
                VStack(alignment: .leading, spacing: 6) {
                    if first { DuckReplyHeader(duck: duck) }
                    ReplyText(id: id, markdown: step.label).frame(maxWidth: CGFloat(DuckTranscript.maxLine), alignment: .leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .steps(_, let items): DuckStepsView(items: items)
        case .thinking(_, let step): ThinkingRow(text: step.text, seconds: nil, live: false)
        case .steer(_, let caption, let text, let author): DuckSteerView(caption: caption, text: text, author: author, waiting: false)
        case .error(_, let text): Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.warning).textSelection(.enabled)
        }
    }
}

/// The Member's composer: the chip says where the words go (the Room as an @mention, or the Duck's thread), the Pond policy's sentence
/// sits under it, and a Viewer's stays shut. Send is `timeline.send`, which follows the daemon's word on where it goes.
private struct MemberZoomComposer: View {
    let timeline: MemberDuckTimeline
    let plan: MemberZoomPlan
    @State private var draft = ""
    @State private var sending = false
    @State private var failure: String?

    var body: some View {
        let words = ZoomComposerPlan(.init(mode: plan.composerMode, duckName: timeline.duckName))
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                ZoomTargetRow(plan: words, note: failure ?? plan.helper)
                Spacer(minLength: 0)
                if let hint = words.hint { ZoomEscHint(text: hint) }
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField(words.placeholder, text: $draft, axis: .vertical)
                    .textFieldStyle(.plain).font(Typo.body).lineLimit(1...5)
                    .disabled(!plan.composerEnabled)
                    .onSubmit(submit)
                Button(action: submit) {
                    Image(systemName: "arrow.up").font(.system(size: 12, weight: .semibold)).frame(width: 26, height: 26).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .foregroundStyle(canSend ? Theme.ink : Theme.subtle)
                .disabled(!canSend)
                .accessibilityLabel("Send")
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
            .opacity(plan.composerEnabled ? 1 : 0.6)
        }
        .padding(.horizontal, CGFloat(RoomZoomMetrics.edgeInset)).padding(.vertical, 12)
    }

    private var canSend: Bool {
        plan.composerEnabled && !sending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func submit() {
        guard canSend else { return }
        let text = draft
        sending = true; failure = nil
        Task {
            do {
                try await timeline.send(text)
                draft = ""
                await timeline.refresh()
            } catch {
                failure = "That didn't send. Try again."
            }
            sending = false
        }
    }
}
