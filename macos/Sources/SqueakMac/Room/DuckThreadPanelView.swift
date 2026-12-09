import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12, the Duck thread panel: the Room's right side, temporary (Esc or the close button). The Duck's avatar, name and
// state, "Open Duck" (its tab), the daemon's thread as flat Room rows, and a composer that writes straight to that Duck's chat.
// Every decision is `DuckThreadPanelPlan` (SqueakMacCore); this only draws. Rows are append-only and keep the daemon's ids, so
// nothing jumps when the thread is read again.

extension AppModel {
    /// A press on an open ask's option in the thread: the same path a Room card's answer takes (`NativeAdapter.respond`).
    /// Returns nil when the host took it, else the sentence to show.
    func answerDuckThreadAsk(_ answer: DuckThreadPanelPlan.Answer) async -> String? {
        switch answer {
        case .respond(let requestId, let allow, let answers):
            let json = answers.map { dict in NativeJSON.object(dict.mapValues { NativeJSON.string($0) }) }
            return RoomAskAnswer.error(await nativeAdapter.respond(requestId: requestId, allow: allow, message: nil, answers: json))
        case .allowEditsForChat(let requestId):
            do { try await nativeHost.allowEditsForChat(requestId: requestId); return nil } catch { return RoomAskAnswer.failureLine("") }
        }
    }
}

struct DuckThreadPanel: View {
    let room: PondRoomModel
    let target: RoomThreadTarget
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var focused = false
    @State private var focusToken = 0
    @State private var contentHeight: CGFloat = 0
    /// The thread's newest end is in view (`AtBottom`, from its scroll geometry): what the screen report says about this thread.
    @State private var atBottom = true

    private static let sideInset: CGFloat = 14

    /// The pond's members, as the Room reads them, so the owner's tint is the Room's.
    private var members: [FlockMember] { pondsModel.homeProject.flatMap { pondsModel.detail(key: $0) }?.members ?? [] }
    private var thread: DuckThread? { room.duckThreadData?.sessionId == target.sessionId ? room.duckThreadData : nil }
    private var duckName: String {
        thread?.duckName.nilIfEmpty ?? room.feed.threads.first { $0.sessionId == target.sessionId }?.duckName ?? ""
    }
    private var items: [DuckThreadItem] { thread?.items ?? [] }
    /// The Duck behind this chat: its thread's scope on the daemon's Attention.
    private var duckId: String? { room.feed.threads.first { $0.sessionId == target.sessionId }?.duckId }

    /// Says the thread is on screen (and whether its bottom is in view): the daemon moves its `readUpTo` and answers the view.
    private func reportScreen() {
        guard let duck = duckId, !room.member else { return }
        guard model.windowVisible else { AttentionLink.shared.threadLeft(duck); return }
        AttentionLink.shared.thread(duck, through: thread?.latestSeq ?? 0, atBottom: atBottom)
    }
    /// The Duck's Ducklings as the Task card shows them (WorkState's view of this Duck); nothing when it has none.
    private var ducklings: WorkCardPresentation.DucklingsLine? {
        WorkStore.shared.duck(sessionId: target.sessionId).flatMap { WorkCardPresentation.DucklingsLine.make($0.ducklings) }
    }
    private var draft: Binding<String> {
        Binding(get: { room.duckThreadDrafts[target.sessionId] ?? "" }, set: { room.duckThreadDrafts[target.sessionId] = $0 })
    }

    var body: some View {
        let rows = DuckThreadPanelPlan.rows(items, owner: pondsModel.myName)
        VStack(spacing: 0) {
            header
            if let line = ducklings {
                DucklingsRow(line: line).padding(.horizontal, Self.sideInset + 4).padding(.bottom, 10).frame(maxWidth: .infinity, alignment: .leading)
            }
            Rectangle().fill(Theme.line).frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(rows) { row in rowView(row) }
                        Color.clear.frame(height: 1).id("thread-bottom")
                    }
                    .padding(.vertical, 8)
                }
                .defaultScrollAnchor(.bottom)
                .scrollIndicators(.hidden)
                .background(ScrollEdgeReader { now in atBottom = now; reportScreen() })
                .onChange(of: rows.last?.id) { _, _ in proxy.scrollTo("thread-bottom", anchor: .bottom) }
            }
            composer
        }
        .frame(maxHeight: .infinity)
        // The same wash the Room draws from the window's top, continued here (one surface, never restarted at this panel's top).
        .pondWashContinued()
        .environment(\.roomSideInset, Self.sideInset)
        // Read when it opens, whenever the Room's feed changes (a Duck's post or card), and on a light poll as the fallback.
        .task(id: target.sessionId) {
            while !Task.isCancelled {
                await room.loadDuckThread(host: model.nativeHost)
                try? await Task.sleep(for: .seconds(2.5))
            }
        }
        .onChange(of: room.feedRevision) { Task { await room.loadDuckThread(host: model.nativeHost) } }
        .onChange(of: thread?.latestSeq) { reportScreen() }
        .onChange(of: model.windowVisible) { reportScreen() }
        .onAppear { focusToken += 1; reportScreen() }
        .onDisappear { if let duck = duckId { AttentionLink.shared.threadLeft(duck) } }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(duckName.isEmpty ? "Duck" : duckName) thread")
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 10) {
            DuckAvatar(session: target.sessionId, agent: room.feed.threads.first { $0.sessionId == target.sessionId }?.agent, size: 28)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: duckName.isEmpty ? "Duck" : duckName).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                Text(verbatim: DuckThreadPanelPlan.statusWords(thread?.chatStatus ?? room.feed.threads.first { $0.sessionId == target.sessionId }?.chatStatus))
                    .font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
            }
            Spacer(minLength: 6)
            Button { openDuckTab() } label: {
                Text(DuckThreadPanelPlan.openDuckLabel).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 10).frame(height: 26)
                    .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Open this Duck's tab")
            Button { room.closeDuckThread() } label: {
                Lucide(.x, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help(DuckThreadPanelPlan.closeLabel).accessibilityLabel(DuckThreadPanelPlan.closeLabel)
        }
        .padding(.leading, Self.sideInset + 4).padding(.trailing, 10).frame(height: 52)
    }

    private func openDuckTab() {
        // TODO(manager): Z's `AppModel.openDuckTab(sessionId:pond:)` replaces this stand-in (`AppModel+DuckThread.swift`, the pin path).
        if !model.openDuckTab(sessionId: target.sessionId, pond: target.pondKey) {
            model.showDuckOpenNote(PondOpenResolver.failureNote(name: duckName))
        }
    }

    // MARK: Rows

    @ViewBuilder private func rowView(_ row: DuckThreadPanelPlan.Row) -> some View {
        switch row {
        case .message(let id, let who, let name, let at, let text, let quote, let first):
            RoomRow(
                first: first,
                avatar: {
                    switch who {
                    case .duck: DuckAvatar(session: target.sessionId)
                    case .me, .person, .room:
                        let look = RoomPersonLook.of(panelWho: who, name: name, members: members)
                        PersonAvatar(name: look.name, tintId: look.tintId)
                    }
                },
                at: at, id: id,
                header: {
                    RoomNameLine(tag: who == .room ? "Room" : nil, at: at) {
                        Text(verbatim: name).font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold)).foregroundStyle(Theme.ink)
                    }
                },
                content: {
                    if let quote { quoteLine(quote.text) }
                    if !text.isEmpty { RoomRowBody(text: text, name: name, muted: who == .room) }
                })
            .padding(.top, CGFloat(RoomRowPlan.leadAbove(index: first ? 0 : 1)))
        case .tools(_, let line):
            Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.subtle)
                .padding(.leading, Self.sideInset + CGFloat(RoomRowPlan.avatar) + CGFloat(RoomRowPlan.gutterGap)).padding(.trailing, Self.sideInset)
                .padding(.vertical, 5).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(line)
        case .ask(_, let ask):
            DuckThreadAskCard(ask: ask, duckName: duckName)
                .padding(.leading, Self.sideInset + CGFloat(RoomRowPlan.avatar) + CGFloat(RoomRowPlan.gutterGap)).padding(.trailing, Self.sideInset)
                .padding(.vertical, 6)
        }
    }

    private func quoteLine(_ text: String) -> some View {
        HStack(spacing: 8) {
            Capsule().fill(Theme.lineStrong).frame(width: 2, height: 14)
            Text(verbatim: text).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
        }
        .padding(.bottom, 2).accessibilityLabel("Quoted message: \(text)")
    }

    // MARK: Composer

    private var composer: some View {
        let plan = DuckThreadPanelPlan.composer(
            duckName: duckName, draft: draft.wrappedValue, sending: room.duckThreadSending,
            quotePostId: room.duckThread.target?.quotePostId, items: items, fallbackQuoteText: room.duckThreadQuoteText)
        return VStack(alignment: .leading, spacing: 6) {
            ComposerCard(focused: focused, cornerRadius: CGFloat(RoomChannel.composerRadius)) {
                EmptyView()
            } top: {
                if let quote = plan.quote { quoteBlock(quote.text) }
            } field: {
                ComposerField(
                    text: draft, sendKey: .returnSends, placeholder: plan.placeholder, focusToken: focusToken,
                    moveCaretToEndOnFocus: plan.quote != nil, onSend: send, onContentHeight: { contentHeight = $0 }, lineHeight: 22,
                    onFocus: { focused = $0 }
                )
                .composerFieldFrame(contentHeight)
            } leading: {
                EmptyView()
            } trailing: {
                Button(action: send) { DuckSendDisc(enabled: plan.canSend) }
                    .buttonStyle(.squeakPlain).disabled(!plan.canSend).accessibilityLabel("Send").padding(.leading, 4)
            }
            if let e = room.duckThreadError { Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative) }
        }
        .padding(.horizontal, Self.sideInset).padding(.bottom, 14).padding(.top, 8)
    }

    private func quoteBlock(_ quote: String) -> some View {
        HStack(spacing: 8) {
            Capsule().fill(Theme.lineStrong).frame(width: 2, height: 16).accessibilityHidden(true)
            Text(verbatim: quote).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading).accessibilityLabel("Quoted message: \(quote)")
            Button {
                room.removeDuckThreadQuote()
                focusToken += 1
            } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.muted)
                    .frame(width: 24, height: 24).contentShape(Circle())
            }
            .buttonStyle(.squeakPlain).help("Remove quote").accessibilityLabel("Remove quote")
        }
        .padding(.horizontal, 6)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
    }

    private func send() {
        guard !room.duckThreadSending, !draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        Task { await room.sendDuckThread(host: model.nativeHost) }
    }
}

/// The Duck's open question or approval, as a Room card: the question, one button per option (the recommended one filled), answered
/// through the same path a Room card uses. Answered: the question stays, the buttons go.
private struct DuckThreadAskCard: View {
    let ask: DuckThreadPanelPlan.Ask
    let duckName: String
    @Environment(AppModel.self) private var model
    @State private var state = RoomAskAnswerState.ready

    var body: some View {
        let locked = state.isLocked || !ask.isOpen
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                if ask.isOpen { Lucide(.triangleAlert, size: 13, color: Theme.warning) }
                Text(verbatim: header).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.ink)
            }
            .padding(.bottom, 6)
            Text(verbatim: ask.question).font(.system(size: 14)).lineSpacing(3).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            if case .sending(let choice) = state { chosen(choice, line: nil) }
            else if case .sent(let choice) = state { chosen(choice, line: RoomAskAnswer.sentLine(name: duckName)) }
            else if !ask.isOpen, let answer = ask.answer, !answer.isEmpty { chosen(answer, line: nil) }
            else if ask.isOpen {
                if case .failed(let why) = state {
                    Text(verbatim: why).font(.system(size: 12)).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true).padding(.top, 8)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 90), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 6) {
                    ForEach(ask.options) { option in
                        Button(option.text) { press(option.letter, option.text) }
                            .buttonStyle(SmallButtonStyle(role: option.recommended ? .primary : .secondary)).disabled(locked)
                            .accessibilityLabel(option.text + (option.recommended ? ", recommended" : ""))
                    }
                }.padding(.top, 10)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(alignment: .leading) { Rectangle().fill(ask.isOpen ? Theme.warning : Theme.line).frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityLabel("\(header). \(ask.question)")
    }

    private var header: String {
        let who = duckName.isEmpty ? "The Duck" : duckName
        if !ask.isOpen { return ask.isApproval ? "\(who) asked for approval" : "\(who) asked" }
        return ask.isApproval ? "\(who) needs your approval" : "\(who) needs you"
    }

    private func chosen(_ choice: String, line: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: choice).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.ink)
            if let line { Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.muted) }
        }
        .padding(.top, 10).accessibilityElement(children: .combine)
    }

    private func press(_ letter: String, _ text: String) {
        guard let answer = DuckThreadPanelPlan.answer(ask, choosing: letter), !state.isLocked else { return }
        state = .sending(choice: text)
        Task { @MainActor in
            if let why = await model.answerDuckThreadAsk(answer) { state = .failed(why) } else { state = .sent(choice: text) }
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
