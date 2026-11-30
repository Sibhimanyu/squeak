import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

/// The conversation's composer. New layout: the unified card (`ComposerCard`): the ducklings' status line, the text
/// (eight lines, then it scrolls) and one toolbar. Classic layout: one rounded box, the text on top and one control row
/// under it (model · effort, mode, attach, ring, +, mic, Send). Dictation replaces the text with a level meter and never sends.
struct ChatComposerBox<Setup: View>: View {
    @Binding var text: String
    let placeholder: String
    let editable: Bool
    var focusToken = 0
    /// The chat's id: dictation stops when it changes.
    let chatID: String
    /// Nil: the chat takes no attachments.
    var tray: ImageTray?
    let canSend: Bool
    let working: Bool
    let agent: String
    let sendHelp: String
    /// What the round button and ⌘↩ do while the agent works; the other mode is in its menu and on ⇧⌘↩.
    var sendDefault = SendDefault.initial
    let onSend: (SendMode) -> Void
    /// What the state asks of the round button (§8.10); `canStop` is whether this chat has a way to stop.
    var phase: ComposerPhase = .idle
    var canStop = false
    var onStop: () -> Void = {}
    /// The mode chip, drawn only when the chat's source takes a mode and said which. Interactive only with `onMode`.
    var mode: ComposerMode?
    var onMode: ((ComposerMode) -> Void)?
    /// A card waits on the person: ↵ in the field hands the typed words to it (deny with that reason, or the
    /// question's own answer) instead of adding a line, and nothing else sends.
    var cardReply: ((String) -> Void)?
    /// "ctx 38% left", warning-tinted when low.
    var contextText: String?
    var contextLow = false
    /// Percent of the context used (0...100), drawn as the small ring before "+".
    var contextUsed: Double?
    /// What the ring's popover shows (and whether it can compact); nil: the ring is only a picture.
    var contextPopover: ContextFormat.Popover?
    var onCompact: (() -> Void)?
    /// `@` file mentions and `/` commands; nil: no pickers.
    var picker: ComposerPickerSource?
    /// The pond this chat sits in: its accent draws the focus ring (§3.5). Nil: the neutral ring.
    var pondId: String?
    /// The new layout's status line at the card's top edge (the chat's ducklings); it draws its own band and nothing while
    /// nothing runs.
    var status: AnyView?
    /// The chat's folder: a sent picture's token names a path inside it (its chip reads the thumbnail from there).
    var folder: String?
    @ViewBuilder var setup: () -> Setup

    @State private var dictation = DictationController()
    @State private var contentHeight: CGFloat = 0
    @State private var localFocus = 0
    @State private var pick = ComposerPickerModel()
    @State private var fieldHandle = ComposerFieldHandle()
    @State private var caret = 0
    @State private var focused = false
    @State private var chips = InlineChipSource()

    /// About twice the old box: room for two or three lines before it grows.
    @State private var pickerDirection: SuggestionPlacement.Direction = .up
    private let minH: CGFloat = 48
    private let maxH: CGFloat = 17 * 8 + 12

    var body: some View {
        Group { if MacLayoutPreference.shared.isNew { newBox } else { box } }
            .zIndex(1)
            .accessibilityElement(children: .contain)
            .modifier(OptionalImageDrop(tray: tray))
            .onChange(of: text) { _, new in pick.refresh(text: new, caret: caret) }
            .onChange(of: caret) { _, new in pick.refresh(text: text, caret: new) }
            .onChange(of: picker?.identity) { _, _ in pick.use(picker); pick.refresh(text: text, caret: caret) }
            .onAppear {
                pick.use(editable ? picker : nil)
                dictation.onText = { words in
                    text = DictationState.append(words, to: text)
                    localFocus += 1
                }
            }
            .onChange(of: chatID) { _, _ in dictation.cancel(); wireInline() }
            .onAppear { wireInline() }
            .onChange(of: text) { _, new in if tray?.inline == true { tray?.retain(pendingIds: InlineAttachments.pendingIds(in: new)) } }
            .onReceive(NotificationCenter.default.publisher(for: .squeakAttach)) { _ in if editable, let tray, !tray.isFull { tray.pick() } }
            .onDisappear { dictation.cancel() }
    }

    /// New layout: pictures go in where the caret is, as chips (`InlineAttachments`); a paste, a drop and the paperclip all
    /// land through the tray's `onInsert`.
    private func wireInline() {
        guard MacLayoutPreference.shared.isNew else { return }
        chips.tray = tray
        chips.folder = folder
        let handle = fieldHandle, binding = $text
        tray?.onInsert = { handle.insertAtCaret($0) }
        tray?.onDropped = { id in binding.wrappedValue = InlineAttachments.removing(pendingId: id, from: binding.wrappedValue) }
    }

    /// Where the typed `@` or `/` sits (window x): the `@` and `/` list opens from it, above the field's own box.
    private var triggerX: CGFloat? { pick.trigger.flatMap { fieldHandle.windowX(ofCharacterAt: $0.range.location) } }

    private var box: some View {
        boxContent.suggestionPopup(isPresented: pick.isOpen, direction: $pickerDirection, selected: pick.selected, triggerX: triggerX) {
            ComposerPickerList(model: pick, direction: pickerDirection, onPick: accept)
        }
    }

    private var boxContent: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let tray { ImageStrip(tray: tray).padding(.leading, 4) }
            if dictation.state.showsMeter {
                DictationBar(dictation: dictation)
            } else {
                ComposerField(
                    text: $text, sendKey: .returnSends, placeholder: placeholder,
                    isEnabled: editable, focusToken: focusToken + localFocus,
                    onSend: {
                        if let cardReply {
                            let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !typed.isEmpty { cardReply(typed) }
                        } else {
                            keySend(.plain)
                        }
                    },
                    onCommandReturn: cardReply == nil ? { keySend(.command) } : nil,
                    onContentHeight: { contentHeight = $0 },
                    onImages: editable && tray != nil ? { tray?.add($0) } : nil,
                    onCaret: { caret = $0 },
                    onPickerKey: pickerKeyHandler,
                    handle: fieldHandle,
                    onFocus: { focused = $0 }
                )
                .frame(height: min(max(contentHeight, minH), maxH))
                .overlay(alignment: .topTrailing) {
                    // "⌘L to focus", while the field is empty and takes words.
                    if editable, text.isEmpty {
                        Text("⌘L to focus").font(.system(size: 12)).foregroundStyle(Theme.subtle).allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
            }
            DictationNotice(dictation: dictation)
            controls
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 10)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line))
        .overlay {
            // Pond tint (§3.5): while the field has the keyboard, the pond's accent rings the box at low opacity.
            if focused, editable, pondId != nil {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(PondColour.focusRing(pondId), lineWidth: 1.5)
                    .allowsHitTesting(false).transition(.opacity)
            }
        }
        .animation(Motion.quick, value: focused)
    }


    // MARK: New layout (DESIGN.md §8.12): the unified card (Direction A)

    /// One card: the status line (ducklings, only while they run; `status`), the text, and one toolbar with attach, @, /,
    /// the model and the mode at the left and the context ring, dictation and Send at the right. Every function and key of
    /// the old box is kept.
    private var newBox: some View {
        ComposerCard(focused: focused && editable, pondId: pondId) {
            if let status { status }
        } top: {
            if let tray { ImageStrip(tray: tray).padding(.leading, 4) }
        } field: {
            if dictation.state.showsMeter {
                DictationBar(dictation: dictation).frame(minHeight: 34)
            } else {
                newField
            }
            DictationNotice(dictation: dictation)
        } leading: {
            newTools
            ComposerToolbarDivider()
            HStack(spacing: 6) {
                ComposerToolbarChip { setup() }
                if let mode { ModeChip(mode: mode, onPick: onMode, toolbar: true) }
            }
        } trailing: {
            if let contextUsed { ContextRing(used: contextUsed, low: contextLow, words: contextText, popover: contextPopover, onCompact: onCompact) }
            micButton
            if let hint = ComposerDesign.sendHint(working: working, hasText: canSend, primary: sendDefault.primary),
               ComposerPrompt.button(phase: phase, hasContent: canSend, canStop: canStop) != .stop {
                ComposerSendHint(text: hint)
            }
            newSend.padding(.leading, 4)
        }
        .suggestionPopup(isPresented: pick.isOpen, direction: $pickerDirection, selected: pick.selected, triggerX: triggerX) {
            ComposerPickerList(model: pick, direction: pickerDirection, onPick: accept)
        }
    }

    private var newField: some View {
        ComposerField(
            text: $text, sendKey: .returnSends, placeholder: placeholder,
            isEnabled: editable, focusToken: focusToken + localFocus,
            onSend: {
                if let cardReply {
                    let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !typed.isEmpty { cardReply(typed) }
                } else {
                    keySend(.plain)
                }
            },
            onCommandReturn: cardReply == nil ? { keySend(.command) } : nil,
            onContentHeight: { contentHeight = $0 },
            lineHeight: 22,
            chips: chips,
            onImages: editable && tray != nil ? { tray?.add($0) } : nil,
            onCaret: { caret = $0 },
            onPickerKey: pickerKeyHandler,
            handle: fieldHandle,
            onFocus: { focused = $0 }
        )
        .composerFieldFrame(contentHeight)
        .overlay(alignment: .topTrailing) {
            if editable, text.isEmpty {
                Text("\u{2318}L").font(.system(size: 11)).foregroundStyle(Theme.subtle).allowsHitTesting(false)
                    .padding(.top, 8).padding(.trailing, 6)
                    .accessibilityHidden(true).help("\u{2318}L focuses the message field")
            }
        }
    }

    /// Attach, mention and command: icons only, quiet until pressed.
    @ViewBuilder private var newTools: some View {
        if editable, let tray, tray.canAttach {
            AttachButton(tray: tray, symbol: .paperclip)
        } else {
            Lucide(.paperclip, size: 15, color: Theme.subtle).frame(width: 28, height: 28)
                .help(editable ? (tray?.unavailable ?? "This chat's source does not take attachments") : "Attachments are available when the chat can be answered")
                .accessibilityLabel("Attach unavailable")
        }
        ComposerTriggerButton(mark: "@", label: "Mention a file", help: "Mention a file (@)", enabled: editable) { insertTrigger("@") }
        ComposerTriggerButton(mark: "/", label: "Run a command", help: "Run a command (/)", enabled: editable) { insertTrigger("/") }
    }

    /// Send as a round duck-yellow disc with an `ink` arrow (12.9:1); Stop keeps its own meaning and square glyph.
    @ViewBuilder private var newSend: some View {
        let ready = canSend && !dictation.isActive
        if ComposerPrompt.button(phase: phase, hasContent: canSend, canStop: canStop) == .stop {
            Button(action: onStop) { RoundStopLabel().frame(width: 32, height: 32) }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel("Stop")
                .shortcutHint("Stop this turn", .stop)
        } else if working {
            let primary = sendDefault.primary, other = sendDefault.other
            SqueakMenu {
                Button("\(SendDefault.title(primary)): \(SendDefault.explanation(primary))") { onSend(primary) }
                Button("\(SendDefault.title(other)): \(SendDefault.explanation(other))") { onSend(other) }
            } label: {
                DuckSendDisc(enabled: ready)
            } primaryAction: {
                onSend(primary)
            }
            .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain).fixedSize()
            .disabled(!ready)
            .accessibilityLabel("\(SendDefault.title(primary)) message")
            .accessibilityHint(sendDefault.mode == .steer ? "Return steers, Command-Return queues." : "Return queues, Command-Return steers.")
            .help("\(sendDefault.help(agent: agent))\n\(ComposerKeys.workingHint(canStop: false, primary: sendDefault.primary) ?? "")")
            shortcut(other, [.command], ready)
            shortcut(other, [.command, .shift], ready)
        } else {
            Button { onSend(.queue) } label: { DuckSendDisc(enabled: ready) }
                .buttonStyle(.squeakPlain)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!ready)
                .accessibilityLabel("Send message")
                .help(sendHelp)
        }
    }

    /// ↵ and ⌘↵ in the field: while the agent works ↵ does the default (steer) and ⌘↵ the other; idle either sends (`ComposerKeys`).
    private func keySend(_ key: ComposerReturn) {
        guard let mode = ComposerKeys.mode(ComposerKeys.action(key, working: working, primary: sendDefault.primary)) else { return }
        onSend(mode)
    }

    private var pickerKeyHandler: ((ComposerPickerKey) -> Bool)? {
        pick.isOpen ? { key in pickerKey(key) } : nil
    }

    private func pickerKey(_ key: ComposerPickerKey) -> Bool {
        switch key {
        case .up: pick.move(SuggestionPlacement.step(up: true, direction: pickerDirection))
        case .down: pick.move(SuggestionPlacement.step(up: false, direction: pickerDirection))
        case .accept:
            guard !pick.items.isEmpty else { return false }
            accept(pick.selected)
        case .escape: pick.dismiss()
        }
        return true
    }

    private func accept(_ index: Int) {
        guard let c = pick.choice(at: index) else { return }
        fieldHandle.replace(c.range, with: c.text)
    }

    /// One bottom row: model and effort (with its chevron) at the left, then the mode; at the right attach, the
    /// context ring, "+", dictate and the send or stop square.
    private var controls: some View {
        HStack(spacing: 6) {
            setup()
            if let mode { ModeChip(mode: mode, onPick: onMode) }
            Spacer(minLength: 8)
            if editable, let tray, tray.canAttach {
                AttachButton(tray: tray, symbol: .paperclip)
            } else {
                // Attachments need an editable chat whose source takes them; the button stays so the row is the same.
                Lucide(.paperclip, size: 15, color: Theme.subtle).frame(width: 28, height: 28)
                    .help(editable ? "This chat's source does not take attachments" : "Attachments are available when the chat can be answered")
                    .accessibilityLabel("Attach unavailable")
            }
            if let contextUsed { ContextRing(used: contextUsed, low: contextLow, words: contextText, popover: contextPopover, onCompact: onCompact) }
            plusMenu
            micButton
            sendButton
        }
        .frame(minHeight: 32)
    }

    /// "+": attach, mention a file, run a command.
    private var plusMenu: some View {
        SqueakMenu {
            if editable, let tray { Button("Attach images…") { tray.pick() }.disabled(tray.isFull || !tray.canAttach) }
            Button("Mention a file (@)") { insertTrigger("@") }
            Button("Run a command (/)") { insertTrigger("/") }
        } label: {
            Lucide(.plus, size: 16, color: editable ? Theme.muted : Theme.subtle).frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain).fixedSize()
        .disabled(!editable)
        .help("Attach, mention a file, or run a command")
        .accessibilityLabel("Add to message")
    }

    private func insertTrigger(_ mark: String) {
        text += (text.isEmpty || text.hasSuffix(" ") || text.hasSuffix("\n") ? "" : " ") + mark
        localFocus += 1
    }

    private var micButton: some View {
        Button { dictation.toggle() } label: {
            Lucide(.mic, size: 15, color: editable ? Theme.muted : Theme.subtle)
                .frame(width: 28, height: 28).contentShape(Circle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(!editable || dictation.isActive)
        .keyboardShortcut("d", modifiers: [.command, .shift])
        .shortcutHint("Dictate", .dictate)
        .accessibilityLabel("Dictate a message")
    }

    @ViewBuilder private var sendButton: some View {
        let ready = canSend && !dictation.isActive
        if ComposerPrompt.button(phase: phase, hasContent: canSend, canStop: canStop) == .stop {
            Button(action: onStop) { RoundStopLabel() }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel("Stop")
                .shortcutHint("Stop this turn", .stop)
        } else if working {
            // Click does the default (Settings › Sending); the arrow or a click-and-hold offers the other.
            let primary = sendDefault.primary, other = sendDefault.other
            SqueakMenu {
                Button("\(SendDefault.title(primary)): \(SendDefault.explanation(primary))") { onSend(primary) }
                Button("\(SendDefault.title(other)): \(SendDefault.explanation(other))") { onSend(other) }
            } label: {
                RoundSendLabel(enabled: ready)
            } primaryAction: {
                onSend(primary)
            }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .buttonStyle(.squeakPlain)
            .fixedSize()
            .disabled(!ready)
            .accessibilityLabel("\(SendDefault.title(primary)) message")
            .accessibilityHint(sendDefault.mode == .steer ? "Return steers, Command-Return queues." : "Return queues, Command-Return steers.")
            .help("\(sendDefault.help(agent: agent))\n\(ComposerKeys.workingHint(canStop: false, primary: sendDefault.primary) ?? "")")
            shortcut(other, [.command], ready)
            shortcut(other, [.command, .shift], ready)
        } else {
            Button { onSend(.queue) } label: { RoundSendLabel(enabled: ready) }
                .buttonStyle(.squeakPlain)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!ready)
                .accessibilityLabel("Send message")
                .help(sendHelp)
        }
    }

    private func shortcut(_ mode: SendMode, _ modifiers: EventModifiers, _ ready: Bool) -> some View {
        Button("") { onSend(mode) }
            .keyboardShortcut(.return, modifiers: modifiers)
            .disabled(!ready)
            .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
    }
}

/// Stop (§8.10, owner's correction 2026-11-09): a square button, an ink tile with a small square cut out of it.
struct RoundStopLabel: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 2).fill(Theme.bg).frame(width: 10, height: 10)
            .frame(width: 30, height: 30)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Theme.ink))
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

/// How much of the context is used: a 16pt ring that turns `negative` when it runs low. Pressing it (or Space/Return
/// with focus) opens the popover: used / window, percent, the window and the Compact action. The words are its tooltip.
struct ContextRing: View {
    let used: Double
    let low: Bool
    var words: String?
    var popover: ContextFormat.Popover?
    var onCompact: (() -> Void)?
    @State private var open = false
    private var ringColor: Color {
        switch ContextFormat.level(used) {
        case .danger: Theme.negative
        case .warning: Theme.warning
        case .normal: low ? Theme.warning : Theme.muted
        }
    }

    private var ring: some View {
        let fraction = min(max(used.isFinite ? used : 0, 0), 100) / 100
        return ZStack {
            Circle().stroke(Theme.lineStrong, lineWidth: 2)
            Circle().trim(from: 0, to: fraction).stroke(ringColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 16, height: 16).frame(width: 28, height: 28)
        .contentShape(Rectangle())
    }

    var body: some View {
        if let popover {
            Button { open.toggle() } label: { ring }
                .buttonStyle(.squeakPlain)
                .help(words ?? "")
                .accessibilityLabel(words ?? "Context used \(Int(used.rounded())) percent")
                .accessibilityHint("Shows the context window")
                .popover(isPresented: $open, arrowEdge: .top) {
                    ContextPopoverView(content: popover) { open = false; onCompact?() }
                }
        } else {
            ring.help(words ?? "")
                .accessibilityElement().accessibilityLabel(words ?? "Context used \(Int(used.rounded())) percent")
        }
    }
}

/// The popover: "Context", used / window, a bar, the percent, the window, the auto-compact line and Compact.
struct ContextPopoverView: View {
    let content: ContextFormat.Popover
    let compact: () -> Void

    private var barColor: Color {
        switch content.level {
        case .danger: Theme.negative
        case .warning: Theme.warning
        case .normal: Theme.muted
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Context").font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink)
                Spacer(minLength: 12)
                if let usage = content.usage { Text(verbatim: usage).font(Typo.meta).foregroundStyle(Theme.muted).monospacedDigit() }
            }
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.lineStrong)
                    Capsule().fill(barColor).frame(width: max(0, g.size.width * content.fraction))
                }
            }
            .frame(height: 6)
            .accessibilityElement().accessibilityLabel("Context used").accessibilityValue(content.percentText ?? "")
            if let percent = content.percentText {
                HStack { Text("Window used"); Spacer(); Text(verbatim: percent).monospacedDigit() }
                    .font(Typo.meta).foregroundStyle(Theme.muted)
            }
            if let window = content.windowLine { Text(verbatim: window).font(Typo.meta).foregroundStyle(Theme.muted) }
            Text(verbatim: content.autoLine).font(Typo.meta).foregroundStyle(Theme.muted)
            if let state = content.compact {
                Button("Compact now", action: compact)
                    .disabled(state != .ready)
                    .help({ if case .disabled(let why) = state { why } else { ContextFormat.Popover.compactHint } }())
                if case .disabled(let why) = state { Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.subtle) }
            }
        }
        .padding(14).frame(width: 260)
    }
}

/// The mode, as a compact glyph (a word only for some modes) on a 12% tint of its state colour with a 30% border. A Squeak-run chat passes
/// `onPick`: the chip is a menu of the four modes and ⇧⇥ cycles Ask, Accept edits, Plan (Skip approvals is only
/// ever chosen from the menu). Other sources show it as a label.
struct ModeChip: View {
    let mode: ComposerMode
    var onPick: ((ComposerMode) -> Void)?
    /// In the composer card's toolbar: the word for every mode (Skip approvals too), 28pt like the model chip, a 12% fill and no border.
    var toolbar = false

    private var tint: Color {
        switch mode.tone {
        case .neutral: Theme.muted
        case .done: Theme.info
        case .working: Theme.success
        case .needsYou: Theme.negative
        }
    }

    private var glyph: LucideName {
        switch mode {
        case .ask: .shield
        case .acceptEdits: .filePen
        case .plan: .clipboardList
        case .skipApprovals: .zapOff
        }
    }

    var body: some View {
        if let onPick {
            SqueakMenu {
                ForEach(NativeModes.menu, id: \.self) { m in
                    Toggle(m.word, isOn: Binding(get: { m == mode }, set: { _ in onPick(m) }))
                }
                Divider()
                Text(NativeModes.skipWarning)
            } label: { chip }
            .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain).fixedSize()
            .background(
                Button("") { onPick(NativeModes.next(after: mode)) }
                    .keyboardShortcut(.tab, modifiers: .shift)
                    .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true))
            .help(NativeModes.chipTooltip(mode, cycles: true))
            .accessibilityLabel("Mode: \(mode.word). Press to change")
        } else {
            chip
                .help(NativeModes.chipTooltip(mode, cycles: false))
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Mode: \(mode.word)")
        }
    }

    @ViewBuilder private var chip: some View {
        if toolbar { toolbarChip } else { classicChip }
    }

    private var toolbarChip: some View {
        HStack(spacing: 5) {
            Lucide(glyph, size: 12, color: tint)
            Text(verbatim: mode.word).font(.system(size: 12, weight: .medium)).foregroundStyle(tint).lineLimit(1)
        }
        .fixedSize()
        .padding(.horizontal, 8).frame(height: 28)
        .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
    }

    private var classicChip: some View {
        let label = NativeModes.chipLabel(mode)
        return HStack(spacing: 5) {
            Lucide(glyph, size: 13, color: tint)
            if let label { Text(verbatim: label).font(Typo.meta).foregroundStyle(tint) }
        }
        .padding(.horizontal, label == nil ? 0 : 7).frame(minWidth: 24, minHeight: 24, maxHeight: 24)
        .background(tint.opacity(mode == .skipApprovals ? 0.16 : 0.12), in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(tint.opacity(mode == .skipApprovals ? 0.45 : 0.3)))
    }
}

/// The line under the composer, a fixed 18pt so nothing jumps: a problem in words when there is one, else the
/// live keys of the state.
struct ComposerHintLine: View {
    var problem: String?
    var keys: [KeyHint]
    var help: String?

    var body: some View {
        HStack(spacing: 14) {
            if let problem {
                Text(verbatim: problem).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
            } else {
                ForEach(Array(keys.enumerated()), id: \.offset) { _, k in
                    HStack(spacing: 5) {
                        KeyCap(text: k.key)
                        Text(verbatim: k.label).font(Typo.meta).foregroundStyle(Theme.muted)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .frame(height: 18)
        .help(help ?? "")
        .accessibilityElement(children: .combine)
    }
}

/// The Send square: duck fill with an up arrow (§8.9's primary), a quiet tile while there is nothing to send.
struct RoundSendLabel: View {
    let enabled: Bool
    var body: some View {
        Lucide(.arrowUp, size: 16, color: enabled ? Theme.primaryText : Theme.muted)
            .frame(width: 30, height: 30)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(enabled ? Theme.primaryFill : Theme.surfaceRaised.opacity(0.8)))
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

/// New layout's Send: a 32pt duck-yellow disc with an `ink` arrow (§8.12); a quiet disc while there is nothing to send.
struct DuckSendDisc: View {
    let enabled: Bool
    var body: some View {
        Lucide(.arrowUp, size: 16, color: enabled ? Color(nsColor: NSColor(hex: Tokens.duckOutline)) : Theme.muted)
            .frame(width: 32, height: 32)
            .background(Circle().fill(enabled ? Theme.duck : Theme.surfaceRaised.opacity(0.8)))
            .contentShape(Circle())
    }
}

private struct OptionalImageDrop: ViewModifier {
    let tray: ImageTray?
    func body(content: Content) -> some View {
        if let tray { content.imageDrop(tray) } else { content }
    }
}
