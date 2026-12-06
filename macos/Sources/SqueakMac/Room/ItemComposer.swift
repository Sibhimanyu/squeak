import SqueakIcons
import SqueakMacCore
import SwiftUI

// ItemComposer (spec 25.12): the one composer for writing to a Duck while looking at something. Hosts:
//  - docked under an item tab (`PondItemPage`), where it follows `ItemComposerHost.docked`;
//  - the floating glass Quick message panel (27.8, `QuickComposerView`): `host: .floating`, `chromeless: true`, the panel draws the glass.
// It is the chat's own card (`ComposerCard`, `ComposerField`, the Room's attachment tray, the shared mic and send disc), not
// a second composer. The logic (target, send-enabled, the message, the progress strip) is `ItemComposerState` in SqueakMacCore,
// fed by the daemon's Duck list; this file only draws it and calls back.

/// What the composer holds between draws: the words, the tray, the chips and the person's own pick of Duck. Everything it
/// decides is `state(host:target:)`, from SqueakMacCore.
@MainActor @Observable
final class ItemComposerModel {
    var text = ""
    let tray = RoomAttachmentTray()
    private(set) var chips: [ItemContextChip] = []
    /// The Duck the person picked in the menu; nil follows the item's own Duck.
    var picked: String?
    /// The Duck the last message from here went to: the progress strip follows it.
    var sentTo: String?
    var dictating = false

    func offer(_ chip: ItemContextChip) { if !chips.contains(where: { $0.id == chip.id }) { chips.append(chip) } }
    func removeChip(_ id: String) { chips.removeAll { $0.id == id } }
    func replaceChips(_ new: [ItemContextChip]) { chips = new }

    func state(host: ItemComposerHost, target: ItemComposerTarget, can: PondCan) -> ItemComposerState {
        var s = ItemComposerState(host: host, target: target, chips: chips, can: can)
        s.text = text
        s.dictating = dictating
        s.setAttachments(tray.draft)
        return s
    }

    func sent(to duck: String) {
        text = ""
        tray.clear()
        sentTo = duck
    }
}

struct ItemComposer: View {
    let host: ItemComposerHost
    @Bindable var model: ItemComposerModel
    /// The Pond's Ducks as the daemon says (roster + chat rule), the only source of who may be written to.
    let target: ItemComposerTarget
    /// The daemon's verdicts for this person in this Pond (`ponds.chrome(key:).can`): decides the send route and whether it may go.
    var can = PondCan()
    let choices: [ItemComposerDuck]
    var progress: ItemComposerProgress?
    /// Pond name when nothing else says it, for the "New Duck in" row.
    var pondName: String
    /// Send. Answers a sentence when it could not go (nothing was sent), else nil.
    let onSend: (ItemComposerSend) -> String?
    /// ⌘↩: send, and the host opens the Duck's chat. Same answer as `onSend`.
    let onSendAndOpen: (ItemComposerSend) -> String?
    let onOpenChat: (ItemComposerDuck) -> Void
    /// "New Duck in <Pond>"; nil hides the row.
    var onNewDuck: (() -> Void)?
    /// The panel draws the glass itself (floating host).
    var chromeless = false
    /// What the floating host offers to look at (27.9): drawn after the attached chips, attached only by a click, through
    /// `ItemComposerModel.offer`. The screenshot offer calls `onScreenshot`.
    var offers: [QuickContextOffer] = []
    /// "The Room" rows of the target menu (the floating host); empty for the docked one.
    var rooms: [QuickRoomChoice] = []
    var onScreenshot: (() -> Void)?
    /// Escape in the field (the floating panel closes).
    var onEscape: (() -> Void)?
    /// The host bumps this to put the keyboard in the field (the floating panel, on every show).
    var focusSignal = 0

    @State private var dictation = DictationController()
    @State private var contentHeight: CGFloat = 0
    @State private var focused = false
    @State private var focusToken = 0
    @State private var chooser = false
    @State private var problem: String?

    private var state: ItemComposerState { model.state(host: host, target: target, can: can) }
    private var canSend: Bool { state.canSend }

    var body: some View {
        ComposerCard(focused: focused, chromeless: chromeless) {
            if let progress { ProgressStrip(progress: progress, onOpenChat: openChat, onDismiss: { model.sentTo = nil }) }
        } top: {
            chipRow
            RoomAttachmentStrip(tray: model.tray).padding(.leading, 4)
        } field: {
            if dictation.state.showsMeter {
                DictationBar(dictation: dictation).frame(minHeight: 34)
            } else {
                ComposerField(
                    text: $model.text, sendKey: .returnSends, placeholder: placeholder, focusToken: focusToken,
                    onSend: { submit(opensChat: false) }, onCommandReturn: { submit(opensChat: true) }, onEscape: onEscape,
                    onContentHeight: { contentHeight = $0 }, lineHeight: 22,
                    onImages: { model.tray.addImages($0) }, onFiles: { model.tray.add($0) }, onFocus: { focused = $0 }
                )
                .composerFieldFrame(contentHeight)
            }
            DictationNotice(dictation: dictation)
            if let message = problem ?? model.tray.draft.error {
                Text(verbatim: message).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(2).padding(.leading, 4)
            }
            if let hint = host.hint {
                Text(verbatim: hint).font(Typo.meta).foregroundStyle(Theme.subtle).padding(.leading, 4)
            }
        } leading: {
            RoomAttachButton(tray: model.tray)
            ComposerToolbarDivider()
            targetChip
        } trailing: {
            ComposerMicButton(dictation: dictation)
            Button { submit(opensChat: false) } label: { DuckSendDisc(enabled: canSend) }
                .buttonStyle(.squeakPlain).disabled(!canSend).accessibilityLabel("Send").help(state.disabledReason ?? "Send")
                .padding(.leading, 4)
        }
        .animation(Motion.standard, value: progress)
        .onChange(of: focusSignal, initial: true) { focusToken += 1 }
        .onChange(of: model.text) {
            problem = nil
            // Typing @ switches who it goes to: the Duck list opens and the @ is not kept.
            if host == .floating, QuickMessageAt.isTrigger(model.text) {
                model.text = QuickMessageAt.removingTrigger(model.text)
                chooser = true
            }
        }
        .onChange(of: dictation.isActive, initial: true) { _, active in model.dictating = active }
        .onAppear {
            // Dictation lands in the field for review; nothing is sent.
            dictation.onText = { words in
                model.text = DictationState.append(words, to: model.text)
                focusToken += 1
            }
        }
        .onDisappear { dictation.cancel() }
        .onReceive(NotificationCenter.default.publisher(for: .squeakAttach)) { _ in model.tray.pick() }
        .accessibilityElement(children: .contain)
    }

    private var placeholder: String { target.placeholder(host: host) }

    private func openChat() { if let duck = target.duck { onOpenChat(duck) } }

    private func submit(opensChat: Bool) {
        guard let send = state.send(opensChat: opensChat) else { return }
        if let message = (opensChat ? onSendAndOpen : onSend)(send) {
            problem = message
            return
        }
        model.sent(to: send.sentToId)
    }

    // MARK: Chips (what you are looking at: offered, removable)

    @ViewBuilder private var chipRow: some View {
        let waiting = QuickContextOffers.remaining(offers, attached: model.chips)
        if !model.chips.isEmpty || !waiting.isEmpty {
            HStack(spacing: 6) {
                ForEach(model.chips) { chip in
                    HStack(spacing: 4) {
                        Text(verbatim: chip.label).font(.system(size: 12)).foregroundStyle(Theme.ink).lineLimit(1)
                        Button { model.removeChip(chip.id) } label: {
                            Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(Theme.muted)
                                .frame(width: 18, height: 18).contentShape(Circle())
                        }
                        .buttonStyle(.squeakPlain).help("Don\u{2019}t send this").accessibilityLabel("Remove \(chip.label)")
                    }
                    .padding(.leading, 8).padding(.trailing, 2).frame(height: 24)
                    .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
                    .frame(maxWidth: 330)
                }
                ForEach(waiting) { offer in offerButton(offer) }
                Spacer(minLength: 0)
            }
            .padding(.leading, 4)
        }
    }

    /// An offer: a quiet dashed chip with a plus. Nothing is attached until it is pressed.
    private func offerButton(_ offer: QuickContextOffer) -> some View {
        Button {
            if let chip = offer.chip { model.offer(chip) } else if offer.kind == .screenshot { onScreenshot?() }
        } label: {
            HStack(spacing: 4) {
                if offer.kind == .screenshot { Lucide(.image, size: 12, color: Theme.muted) } else { Lucide(.plus, size: 10, color: Theme.muted) }
                Text(verbatim: offer.title).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
            }
            .padding(.horizontal, 8).frame(height: 24).contentShape(Rectangle())
            .overlay(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous).strokeBorder(Theme.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [3, 3])))
            .frame(maxWidth: 260)
        }
        .buttonStyle(.squeakPlain)
        .help(offer.kind == .screenshot ? "Take a screenshot to send with the message" : "Send this with the message")
        .accessibilityLabel(offer.kind == .screenshot ? "Add a screenshot" : "Add \(offer.title)")
    }

    // MARK: Who it goes to

    private var targetChip: some View {
        let parts = target.lineParts(host: host)
        return ComposerToolbarChip {
            Button { chooser.toggle() } label: {
                HStack(spacing: 6) {
                    if let duck = target.duck { ThreadDuckView(id: duck.sessionId ?? duck.id, agent: nil, size: 14) }
                    Text(verbatim: parts.lead).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                    if let muted = parts.muted { Text(verbatim: "\u{00B7} \(muted)").font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
                    Lucide(.chevronDown, size: 10, color: Theme.muted)
                }
                .padding(.horizontal, 8).frame(maxHeight: .infinity).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
        }
        .accessibilityLabel("\(target.line(host: host)). Press to choose who")
        .squeakPopover(isPresented: $chooser, arrowEdge: .top) { chooserList }
    }

    private var chooserList: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(choices) { duck in
                Button {
                    model.picked = duck.id
                    chooser = false
                    focusToken += 1
                } label: {
                    HStack(spacing: 8) {
                        ThreadDuckView(id: duck.sessionId ?? duck.id, agent: nil, size: 18)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(verbatim: duck.name).font(.system(size: 13)).foregroundStyle(duck.isOpen ? Theme.ink : Theme.muted).lineLimit(1)
                            if let line = duck.statusLine { Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1) }
                        }
                        Spacer(minLength: 0)
                        if duck.id == target.duck?.id { Lucide(.check, size: 12, color: Theme.muted) }
                    }
                    .padding(.horizontal, 8).frame(height: 38).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).accessibilityLabel(duck.name + (duck.statusLine.map { ", " + $0 } ?? ""))
            }
            ForEach(rooms) { room in
                Button {
                    model.picked = QuickMessageTargeting.roomPick(room.pond.id)
                    chooser = false
                    focusToken += 1
                } label: {
                    HStack(spacing: 8) {
                        Lucide(.messageSquare, size: 14, color: Theme.muted).frame(width: 18)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(verbatim: "The Room \u{00B7} \(room.pond.name)").font(.system(size: 13))
                                .foregroundStyle(room.disabledReason == nil ? Theme.ink : Theme.muted).lineLimit(1)
                            if let why = room.disabledReason { Text(verbatim: why).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(2) }
                        }
                        Spacer(minLength: 0)
                        if case .room(let id, _) = target, id == room.pond.id { Lucide(.check, size: 12, color: Theme.muted) }
                    }
                    .padding(.horizontal, 8).frame(minHeight: 38).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).disabled(room.disabledReason != nil)
                .accessibilityLabel("The Room, \(room.pond.name)" + (room.disabledReason.map { ". " + $0 } ?? ""))
            }
            if let onNewDuck {
                Button { chooser = false; onNewDuck() } label: {
                    HStack(spacing: 8) {
                        Lucide(.plus, size: 14, color: Theme.muted).frame(width: 18)
                        Text(verbatim: "New Duck in \(pondName)").font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 8).frame(height: 38).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
            }
        }
        .padding(6).frame(width: 300)
    }
}

/// "Upma is working\u{2026}", its short reply and Open chat, in the card's status band. Fades itself when the strip says so.
private struct ProgressStrip: View {
    let progress: ItemComposerProgress
    let onOpenChat: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        ComposerStatusBand {
            Text(verbatim: progress.text).font(Typo.meta).foregroundStyle(progress.phase == .needsYou ? Theme.ink : Theme.muted).lineLimit(1)
            Spacer(minLength: 8)
            if progress.offersOpenChat {
                Button("Open chat", action: onOpenChat).buttonStyle(.squeakPlain).font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.ink).accessibilityLabel("Open chat")
            }
        }
        .transition(.opacity)
        .accessibilityElement(children: .combine)
        .task(id: progress) {
            guard let after = progress.hidesAfter else { return }
            try? await Task.sleep(for: .seconds(after))
            if !Task.isCancelled { onDismiss() }
        }
    }
}
