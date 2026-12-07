import SqueakIcons
import SqueakMacCore
import SwiftUI

// The composer (draft A): "Message <Pond>, or @ a duck…", an @ picker for a duck or a person, Return sends, Shift-Return
// starts a line. To a duck it is that chat's own send path (PondRoomView.sendTo); to the room it is a room message.

struct RoomComposer: View {
    @Environment(PondsModel.self) private var pondsModel
    @Bindable var room: PondRoomModel
    let pondName: String
    /// Where it goes, the words and the attachments; answers a sentence when it could not be prepared (nothing sent).
    let send: (RoomAddressee, String, [OutgoingAttachment]) -> String?
    /// The Stage's prompt box: the open artifact the words are about, shown as a quiet "About <name>" line above the field.
    var contextLabel: String?
    @Environment(AppModel.self) private var model
    @State private var dictation = DictationController()
    @State private var to: RoomAddressee = .everyone
    @State private var contentHeight: CGFloat = 0
    @State private var caret = 0
    @State private var highlighted = 0
    @State private var pickerDirection: SuggestionPlacement.Direction = .up
    @State private var chooser = false
    @State private var focused = false
    @State private var focusToken = 0
    @State private var fieldHandle = ComposerFieldHandle()
    /// Room v3: the person took the "answering" offer, so Send answers the one open question with these words.
    @State private var answering = false

    /// Who the words go to, by the rule in Core: the Room, a Duck as new work, or (offered) the one open question's answer.
    private var recipient: RecipientChip.Plan {
        RecipientChip.plan(draft: draft, duckNames: room.feed.threads.map(\.duckName), cards: room.feed.jobs.compactMap(\.card))
    }

    private var people: [String] {
        let me = pondsModel.myName
        let names = pondsModel.homeProject.flatMap { pondsModel.detail(key: $0) }?.members.filter { !$0.you }.map(\.name) ?? []
        return names.filter { $0 != me }
    }

    private var draft: String { room.draft }
    private var mention: RoomMention.Active? { RoomMention.active(in: draft) }
    private var candidates: [RoomMention.Candidate] {
        mention.map { RoomMention.candidates(query: $0.query, threads: room.feed.threads, people: people) } ?? []
    }
    private var pickerState: RoomMention.PickerState { RoomMention.pickerState(active: mention, candidates: candidates) }
    /// Every name a chip can carry: the Ducks and people the mention list offers.
    private var mentionNames: [String] {
        RoomMention.candidates(query: "", threads: room.feed.threads, people: people).map(\.addressee.label)
    }
    /// Window x of the typed `@`: the list opens from it.
    private var mentionX: CGFloat? {
        mention.flatMap { fieldHandle.windowX(ofCharacterAt: draft.utf16.distance(from: draft.startIndex, to: $0.range.lowerBound)) }
    }
    private var tray: RoomAttachmentTray { room.tray }
    private var canSend: Bool { tray.draft.canSend(text: draft) && !dictation.isActive }

    var body: some View {
        newBox
        .onChange(of: room.replyFocusToken) {
            to = .everyone
            chooser = false
            focusToken += 1
        }
        .onChange(of: mention?.query) { highlighted = 0 }
        .onChange(of: recipient.offer) { _, offer in if offer == nil { answering = false } }
        .onChange(of: room.projectId, initial: true) { oldID, newID in
            if oldID != newID { dictation.cancel() }
            // Dictation is the chat composer's: the words land in the field for review, nothing is sent.
            dictation.onText = { words in
                room.draft = DictationState.append(words, to: draft)
                focusToken += 1
            }
        }
        .onDisappear { dictation.cancel() }
        .onReceive(NotificationCenter.default.publisher(for: .squeakAttach)) { _ in tray.pick() }
        .accessibilityElement(children: .contain)
    }

    // MARK: New layout (DESIGN.md §8.12): the same composer card as the chat (Direction A)

    /// The chat's card with only what has a flow in the Room: attach, `@` (the chooser), who it goes to ("Room · everyone"
    /// or the duck or person, the chip that opens the chooser), dictation and Send. No model, mode, context ring, steer hint or
    /// ducklings line: a Room message starts no turn of its own, so none of them has anything to act on here.
    private var newBox: some View {
        ComposerCard(focused: focused, cornerRadius: CGFloat(RoomChannel.composerRadius)) {
            EmptyView()
        } top: {
            RoomAttachmentStrip(tray: tray).padding(.leading, 4)
            if let contextLabel { contextLine(contextLabel) }
            if let reply = room.reply { quoteBlock(reply.quote) }
        } field: {
            if dictation.state.showsMeter {
                DictationBar(dictation: dictation).frame(minHeight: 34)
            } else {
                ComposerField(
                    text: $room.draft, sendKey: .returnSends, placeholder: RoomCardsChrome.composerPlaceholder(duckNames: RoomChannel.hintDuckNames(room.feed.threads)),
                    focusToken: focusToken,
                    moveCaretToEndOnFocus: room.reply != nil,
                    onSend: submit, onContentHeight: { contentHeight = $0 }, lineHeight: 22,
                    onImages: { tray.addImages($0) }, onFiles: { tray.add($0) }, onPickerKey: pickerKey, mentionNames: mentionNames, handle: fieldHandle, onFocus: { focused = $0 }
                )
                .composerFieldFrame(contentHeight)
            }
            DictationNotice(dictation: dictation)
        } leading: {
            RoomAttachButton(tray: tray)
            ComposerTriggerButton(mark: "@", label: "Choose who this goes to", help: "Send to a duck or a person") { chooser.toggle() }
                .squeakPopover(isPresented: $chooser, arrowEdge: .top) {
                    picker(RoomMention.candidates(query: "", threads: room.feed.threads, people: people), everyone: true)
                }
            ComposerToolbarDivider()
            toChip
        } trailing: {
            micButton
            Button(action: submit) { DuckSendDisc(enabled: canSend) }
                .buttonStyle(.squeakPlain).disabled(!canSend).accessibilityLabel("Send").padding(.leading, 4)
        }
        .suggestionPopup(
            isPresented: pickerState != .hidden, direction: $pickerDirection, selected: highlighted,
            triggerX: mentionX, rowHeight: 38
        ) {
            mentionList
        }
    }

    /// Who it goes to, in the toolbar where the chat has its model: "Room · everyone", or the duck or person picked (with ✕
    /// to send to the whole pond again). A press opens the chooser.
    private var toChip: some View {
        HStack(spacing: 2) {
            ComposerToolbarChip {
                Button { chooser.toggle() } label: {
                    HStack(spacing: 6) {
                        if case .thread(let id, _) = to { ThreadDuckView(id: id, agent: room.feed.threads.first { $0.sessionId == id }?.agent, size: 14) }
                        Text(verbatim: chipText).font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.ink).lineLimit(1)
                        Lucide(.chevronDown, size: 10, color: Theme.muted)
                    }
                    .padding(.horizontal, 8).frame(maxHeight: .infinity).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
            }
            .accessibilityLabel(to == .everyone ? "Sending to the room. Press to choose who" : "Sending to \(to.label). Press to choose who")
            if let offer = recipient.offerLabel, to == .everyone {
                Button { answering.toggle() } label: {
                    Text(verbatim: offer).font(.system(size: 12, weight: .medium)).foregroundStyle(answering ? Theme.primaryText : Theme.ink).lineLimit(1)
                        .padding(.horizontal, 8).frame(height: 28)
                        .background(answering ? Theme.primaryFill : Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(answering ? "\(offer): on. Press to send to the room instead" : "\(offer): offer. Press to answer the open question")
            }
            if to != .everyone {
                Button { to = .everyone } label: { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.muted).frame(width: 22, height: 22).contentShape(Circle()) }
                    .buttonStyle(.squeakPlain).accessibilityLabel("Send to the whole pond instead")
            }
        }
    }

    /// The chip's words: the picked recipient, else the Room (or the Duck the draft names, as new work).
    private var chipText: String {
        switch to {
        case .everyone: return recipient.label(answering: false)
        case .thread: return recipient.newWorkFor != nil ? "To \(to.label) \u{00B7} new work" : "To \(to.label)"
        case .person: return "To \(to.label)"
        }
    }

    private func contextLine(_ label: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "doc").font(.system(size: 11)).foregroundStyle(Theme.subtle)
            Text(verbatim: "About \(label)").font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.middle)
        }
        .padding(.horizontal, 6).frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore).accessibilityLabel("About \(label)")
    }

    private func quoteBlock(_ quote: String) -> some View {
        HStack(spacing: 8) {
            Capsule().fill(Theme.lineStrong).frame(width: 2, height: 16)
                .accessibilityHidden(true)
            Text(verbatim: quote)
                .font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel("Quoted message: \(quote)")
            Button {
                room.reply = nil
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

    private var micButton: some View { ComposerMicButton(dictation: dictation) }

    /// The inline list, or the one quiet row when nobody has the typed name.
    @ViewBuilder private var mentionList: some View {
        if case .empty(let typed) = pickerState {
            Text(verbatim: RoomCopy.noOneCalled(typed)).font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1)
                .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
                .accessibilityLabel(RoomCopy.noOneCalled(typed))
        } else {
            picker(candidates, chrome: false)
        }
    }

    /// `chrome: false` is the inline list (the suggestion popup draws its own frame); the "@" button's popover keeps its own.
    @ViewBuilder
    private func picker(_ list: [RoomMention.Candidate], everyone: Bool = false, chrome: Bool = true) -> some View {
        let rows = Array(list.prefix(8).enumerated())
        let drawn = everyone ? rows : SuggestionPlacement.drawOrder(count: rows.count, direction: pickerDirection).map { rows[$0] }
        let body = VStack(alignment: .leading, spacing: 0) {
            if everyone { row(.init(id: "all", addressee: .everyone, subtitle: "Everyone in the room"), index: -1) }
            ForEach(drawn, id: \.element.id) { i, c in row(c, index: everyone ? -1 : i).id(i) }
        }
        .padding(6).frame(width: chrome ? 300 : nil)
        if chrome {
            body
                .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
        } else {
            body.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(_ c: RoomMention.Candidate, index: Int) -> some View {
        Button { choose(c) } label: {
            HStack(spacing: 8) {
                if case .thread(let id, _) = c.addressee { ThreadDuckView(id: id, agent: room.feed.threads.first { $0.sessionId == id }?.agent, size: 18) }
                else { Lucide(.messageSquare, size: 14, color: Theme.muted).frame(width: 18) }
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: c.addressee.label).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text(verbatim: c.subtitle).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).frame(maxWidth: .infinity).frame(height: 38)
            .background(index == highlighted ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).accessibilityLabel(c.addressee.label + ", " + c.subtitle)
    }

    /// The typed `@word` becomes the mention in place (the field draws it as a chip); a Duck or person also becomes who the
    /// message goes to, as before. A Closed Duck's mention is its own wake-up, so the recipient stays.
    private func choose(_ c: RoomMention.Candidate) {
        let choice = RoomMention.choose(c, active: mention, in: draft)
        if choice.draft != draft { room.draft = choice.draft }
        if let who = choice.recipient { to = who }
        chooser = false
        highlighted = 0
        if choice.draft != draft { DispatchQueue.main.async { fieldHandle.moveCaretToEnd() } }
    }

    private func pickerKey(_ key: ComposerPickerKey) -> Bool {
        guard mention != nil else { return false }
        let list = Array(candidates.prefix(8))
        guard !list.isEmpty else { return false }
        switch key {
        case .up: highlighted = (highlighted + SuggestionPlacement.step(up: true, direction: pickerDirection) + list.count) % list.count
        case .down: highlighted = (highlighted + SuggestionPlacement.step(up: false, direction: pickerDirection) + list.count) % list.count
        case .accept: choose(list[min(highlighted, list.count - 1)])
        case .escape: if let m = mention { room.draft = RoomMention.removing(m, from: draft) }
        }
        return true
    }

    private func submit() {
        guard canSend else { return }
        let body = RoomMention.body(draft, to: to)
        if answering, case .answer(let cardId, let requestId, let text) = RecipientChip.send(recipient, answering: true, text: body.trimmingCharacters(in: .whitespacesAndNewlines)) {
            Task { await room.act(jobId: cardId, .answer(requestId: requestId, choice: nil, text: text), host: model.nativeHost) }
            room.draft = ""
            answering = false
            return
        }
        let reply = room.reply
        let text = reply?.messageText(body) ?? body
        let items = tray.items
        if let problem = send(to, text, items) { tray.fail(problem); return }
        room.draft = ""
        room.reply = nil
        tray.clear()
    }
}
