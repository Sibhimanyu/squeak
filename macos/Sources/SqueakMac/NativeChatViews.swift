import SqueakIcons
import SqueakMacCore
import SwiftUI

/// The messages waiting above the composer of a working Squeak-run chat, the queue stack: compact cards, newest
/// last. A queued card has Steer (↵), Edit (E) and Delete (⌫) when it is focused; Edit holds it on the host (nothing sends
/// it meanwhile) and opens it in place: ↵ saves, ⌘↵ saves and steers, Esc leaves it as it was. A steer shows dimmed with
/// the glyph until the agent takes it in, then it moves into the transcript.
struct NativeQueueStack: View {
    let session: HostSession
    /// Queued messages the transcript already shows as dimmed rows (with their own Steer / Edit / Remove): not drawn twice here.
    /// The transcript draws every queued message (the timeline view): the stack draws none, only how many wait, so a
    /// message never shows in both places or moves from one to the other.
    var transcriptHoldsQueue = false
    var inTranscript: Set<String> = []
    @Environment(AppModel.self) private var model
    @State private var busyId: String?
    @State private var editingId: String?
    @State private var draft = ""
    @FocusState private var editorFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// An edit in progress is kept by chat and message, so leaving the chat (or the app) does not lose it.
    private func draftKey(_ id: String) -> String { ContainerDrafts.native(session.key.stringValue, item: id) }

    var body: some View {
        let all = model.chat(session.key)?.pending.stackCards ?? []
        let cards = transcriptHoldsQueue ? [] : all.filter { !($0.kind == .queued && inTranscript.contains($0.id)) }
        let waiting = transcriptHoldsQueue ? max(inTranscript.count, all.filter { $0.kind == .queued }.count) : all.count - cards.count
        Group {
            if !cards.isEmpty || waiting > 1 {
                VStack(alignment: .leading, spacing: 6) {
                    if waiting > 1 {
                        Text(verbatim: "\(waiting) queued").font(Typo.meta).foregroundStyle(Theme.muted)
                            .padding(.horizontal, 4).accessibilityLabel("\(waiting) messages queued, shown in the chat")
                    }
                    ForEach(cards) { card in row(card) }
                    if let note = model.native.queueNote {
                        Text(verbatim: note).font(.system(size: Metrics.rowMeta)).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.vertical, 6)
                .transition(.opacity)
            }
        }
        .animation(Motion.standard, value: cards)
        // Leaving the chat mid-edit puts the message back in the queue: a held message is never sent.
        .onDisappear { if let id = editingId { editingId = nil; Task { _ = await model.nativeReleaseQueued(session, id, text: nil) } } }
    }

    @ViewBuilder private func row(_ card: NativePendingStack.Card) -> some View {
        switch card.kind {
        case .steering, .sending: busyCard(card)
        case .queued: if editingId == card.id { editor(card) } else { queued(card) }
        }
    }

    /// A steer the agent has not taken in, or a message still going out: dimmed, with the glyph, nothing to press.
    private func busyCard(_ card: NativePendingStack.Card) -> some View {
        HStack(spacing: 10) {
            Text(verbatim: card.text).font(Typo.body).foregroundStyle(Theme.ink).lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            WorkingGlyph(slot: 20)
            if let word = card.label { Text(word).font(.system(size: Metrics.rowMeta)).foregroundStyle(Theme.muted) }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        .opacity(SentBubble.sendingOpacity)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(card.kind == .steering ? "\(card.label ?? "Steering"): \(card.text)" : "Sending: \(card.text)")
    }

    private func queued(_ card: NativePendingStack.Card) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                // Whose message waits here (21.12a); the Owner's own says nothing.
                if let sender = card.senderName {
                    Text(verbatim: sender).font(Typo.meta.weight(.medium)).foregroundStyle(Theme.muted).lineLimit(1)
                }
                Text(verbatim: card.text).font(Typo.body).foregroundStyle(Theme.ink).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // Only the sender or the Owner is offered Withdraw, Edit, Send now; a card the host refused has none.
            if card.showsControls {
                if busyId == card.id {
                    TideGlyph(color: Theme.muted, grid: .mini)
                } else {
                    Button("Send now") { run(card) { await model.nativeSteerQueued(session, card.id) } }
                        .buttonStyle(SecondaryButtonStyle())
                        .help("Send now: send this into the turn now (↵ on the focused message)")
                    SqueakMenu {
                        Button(role: .destructive) { run(card) { _ = await model.nativeDeleteQueued(session, card.id) } } label: { LucideLabel("Withdraw", .undo2, size: 14) }
                        Button { edit(card) } label: { LucideLabel("Edit", .pencil, size: 14) }
                        Button { run(card) { await model.nativeSteerQueued(session, card.id) } } label: { LucideLabel("Send now", .arrowUp, size: 14) }
                    } label: {
                        Lucide(.ellipsis, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help("Withdraw (⌫) takes it back; Edit (E) holds it while you change it; Send now (↵)")
                    .accessibilityLabel("More")
                }
            }
        }
        .disabled(busyId != nil && busyId != card.id)
        .focusable(card.showsControls)
        .onKeyPress(.return) { guard card.showsControls else { return .ignored }; run(card) { await model.nativeSteerQueued(session, card.id) }; return .handled }
        .onKeyPress(.delete) { guard card.showsControls else { return .ignored }; run(card) { _ = await model.nativeDeleteQueued(session, card.id) }; return .handled }
        .onKeyPress("e") { guard card.showsControls else { return .ignored }; edit(card); return .handled }
        .padding(.leading, 12).padding(.trailing, card.showsControls ? 6 : 12).padding(.vertical, 6)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        .accessibilityElement(children: .contain)
    }

    /// The card, opened for editing: the words in a field, Save (↵), Save and send now (⌘↵), Cancel (Esc).
    private func editor(_ card: NativePendingStack.Card) -> some View {
        let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(alignment: .leading, spacing: 8) {
            TextField("Message", text: $draft, axis: .vertical)
                .textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink).lineLimit(1...6)
                .focused($editorFocused)
                .onKeyPress(.escape) { cancel(card); return .handled }
                .onKeyPress(.return, phases: .down) { press in
                    if press.modifiers.contains(.shift) { return .ignored }
                    save(card, steer: press.modifiers.contains(.command))
                    return .handled
                }
            HStack(spacing: 8) {
                Button("Save") { save(card, steer: false) }.buttonStyle(SecondaryButtonStyle()).disabled(empty).help("Save (↵)")
                Button("Save and send now") { save(card, steer: true) }.buttonStyle(SecondaryButtonStyle()).disabled(empty)
                    .help("Save and send now (⌘↵)")
                Button("Cancel") { cancel(card) }.buttonStyle(.squeakPlain).font(Typo.meta.weight(.medium)).foregroundStyle(Theme.muted)
                Spacer(minLength: 0)
            }
        }
        .padding(10)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.lineStrong))
        .onAppear { editorFocused = true }
        .onChange(of: draft) { _, text in if editingId == card.id { ContainerDrafts.shared.set(text, for: draftKey(card.id)) } }
    }

    private func edit(_ card: NativePendingStack.Card) {
        guard busyId == nil else { return }
        busyId = card.id
        Task {
            let held = await model.nativeHoldQueued(session, card.id)
            busyId = nil
            if held { draft = ContainerDrafts.shared.draft(for: draftKey(card.id), fallback: card.text); editingId = card.id }
        }
    }

    private func cancel(_ card: NativePendingStack.Card) {
        ContainerDrafts.shared.clear(draftKey(card.id))
        editingId = nil
        Task { _ = await model.nativeReleaseQueued(session, card.id, text: nil) }
    }

    private func save(_ card: NativePendingStack.Card, steer: Bool) {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        ContainerDrafts.shared.clear(draftKey(card.id))
        editingId = nil
        Task {
            if await model.nativeReleaseQueued(session, card.id, text: text), steer { await model.nativeSteerQueued(session, card.id) }
        }
    }

    private func run(_ card: NativePendingStack.Card, _ work: @escaping () async -> Void) {
        guard busyId == nil else { return }
        busyId = card.id
        Task { await work(); busyId = nil }
    }
}

/// A message waiting in the queue, in the transcript: one dimmed line (author, its first words, how many pictures). A
/// click opens it in a sheet with the whole message and what can be done with it: Withdraw, Edit, Send now.
struct NativeQueuedRow: View {
    let session: HostSession
    /// Nil while the press is still on its way to the host: the line shows, and opens once the host has queued it.
    let queuedId: String?
    let text: String
    let author: String?
    @Environment(AppModel.self) private var model
    @State private var open = false
    @State private var hovering = false
    @State private var steering = false

    /// The host has not refused this person Withdraw, Edit and Send now on the message (403 hides them for good).
    private var mayAct: Bool { queuedId.map { id in model.chat(session.key).map { $0.pending.mayAct(on: id) } ?? true } ?? true }

    var body: some View {
        let summary = QueuedSummary(text)
        HStack(spacing: 8) {
            // The line itself opens the whole message (Withdraw, Edit, Send now), unless the host refused it to this person.
            Button { if queuedId != nil, mayAct { open = true } } label: {
                HStack(spacing: 8) {
                    Image(systemName: "clock").font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.muted)
                    if let author { Text(verbatim: author).font(Typo.meta.weight(.medium)).foregroundStyle(Theme.muted).lineLimit(1) }
                    Text(verbatim: summary.line).font(Typo.body).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                    if summary.pictures > 0 {
                        Label(summary.pictures == 1 ? "1 picture" : "\(summary.pictures) pictures", systemImage: "photo")
                            .font(Typo.meta).foregroundStyle(Theme.muted).labelStyle(.titleAndIcon).lineLimit(1).fixedSize()
                    }
                    Spacer(minLength: 0)
                    Text(queuedId == nil ? "Sending…" : "Queued").font(Typo.meta).foregroundStyle(Theme.muted).fixedSize()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .help(mayAct ? "Open this queued message to withdraw or edit it" : "")
            .accessibilityLabel("Queued message: \(summary.line)")
            // Send now straight from the line: no sheet in the way.
            if let queuedId, mayAct {
                Button {
                    guard !steering else { return }
                    steering = true
                    Task { await model.nativeSteerQueued(session, queuedId); steering = false }
                } label: {
                    if steering { TideGlyph(color: Theme.muted, grid: .mini) } else { Text("Send now") }
                }
                .buttonStyle(SecondaryButtonStyle())
                .controlSize(.small)
                .disabled(steering)
                .help("Send now: send this into the running turn")
                .accessibilityLabel("Send this message into the running turn now")
            }
            if mayAct {
                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.muted)
                    .clickable(queuedId != nil) { open = true }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(hovering ? Theme.selected : Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        .onHover { hovering = $0 }
        .sheet(isPresented: $open) {
            if let queuedId { NativeQueuedSheet(session: session, queuedId: queuedId, text: text, author: author, open: $open) }
        }
    }
}

/// A queued message in full, and its actions. Edit holds it on the host (so it is not sent while being changed) and
/// changes the words only; its pictures stay attached. Closing the sheet mid-edit leaves it as it was.
struct NativeQueuedSheet: View {
    let session: HostSession
    let queuedId: String
    let text: String
    let author: String?
    @Binding var open: Bool
    @Environment(AppModel.self) private var model
    @State private var busy = false
    @State private var editing = false
    @State private var held = false
    @State private var draft = ""
    @FocusState private var focused: Bool

    private var draftKey: String { ContainerDrafts.native(session.key.stringValue, item: queuedId) }
    private var parts: (words: String, paths: [String]) { ImageAttachments.split(text) }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: 6) {
                Text(author.map { "Queued from \($0)" } ?? "Queued message").font(Typo.heading).foregroundStyle(Theme.ink)
                Spacer(minLength: 0)
            }
            Text("It goes to the agent when the turn ends. Send now sends it into the running turn.")
                .font(Typo.meta).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            if editing {
                TextEditor(text: $draft)
                    .font(Typo.body).foregroundStyle(Theme.ink).scrollContentBackground(.hidden)
                    .focused($focused)
                    .onChange(of: draft) { _, text in ContainerDrafts.shared.set(text, for: draftKey) }
                    .frame(minHeight: 90, maxHeight: 220)
                    .padding(8)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
                    .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.lineStrong))
            } else if !parts.words.isEmpty {
                ScrollView {
                    Text(verbatim: parts.words).font(Typo.body).foregroundStyle(Theme.ink).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 220)
            }
            if !parts.paths.isEmpty {
                PictureFlow {
                    ForEach(Array(parts.paths.enumerated()), id: \.offset) { _, path in
                        StepImageView(path: path, caption: nil, card: false, maxHeight: PictureLayout.cardMaxHeight, maxWidth: 420, alwaysShow: true)
                    }
                }
            }
            HStack(spacing: Space.s) {
                if busy { TideGlyph(color: Theme.muted, grid: .mini) }
                if editing {
                    Button("Withdraw") { remove() }.buttonStyle(SecondaryButtonStyle()).disabled(busy)
                    Spacer(minLength: 0)
                    Button("Cancel") { close() }.buttonStyle(SecondaryButtonStyle()).keyboardShortcut(.cancelAction)
                    Button("Save and send now") { save(steer: true) }.buttonStyle(SecondaryButtonStyle()).disabled(busy || empty)
                    Button("Save") { save(steer: false) }.buttonStyle(PrimaryButtonStyle()).keyboardShortcut(.defaultAction).disabled(busy || empty)
                } else {
                    Button("Withdraw") { remove() }.buttonStyle(SecondaryButtonStyle()).disabled(busy)
                    Button("Edit") { edit() }.buttonStyle(SecondaryButtonStyle()).disabled(busy)
                    Spacer(minLength: 0)
                    Button("Close") { close() }.buttonStyle(SecondaryButtonStyle()).keyboardShortcut(.cancelAction)
                    Button("Send now") { run { await model.nativeSteerQueued(session, queuedId) } }
                        .buttonStyle(PrimaryButtonStyle()).keyboardShortcut(.defaultAction).disabled(busy)
                }
            }
        }
        .padding(Space.l).frame(width: 480)
        .background(Theme.surfaceRaised)
        .onDisappear { if held { held = false; Task { _ = await model.nativeReleaseQueued(session, queuedId, text: nil) } } }
    }

    private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && parts.paths.isEmpty }

    private func run(_ work: @escaping () async -> Void) {
        guard !busy else { return }
        busy = true
        Task { await work(); busy = false; open = false }
    }

    private func close() {
        ContainerDrafts.shared.clear(draftKey)
        if held { held = false; Task { _ = await model.nativeReleaseQueued(session, queuedId, text: nil) } }
        open = false
    }

    private func remove() {
        ContainerDrafts.shared.clear(draftKey)
        held = false
        run { _ = await model.nativeDeleteQueued(session, queuedId) }
    }

    private func edit() {
        guard !busy else { return }
        busy = true
        Task {
            let ok = await model.nativeHoldQueued(session, queuedId)
            busy = false
            if ok { held = true; draft = ContainerDrafts.shared.draft(for: draftKey, fallback: parts.words); editing = true; focused = true }
        }
    }

    private func save(steer: Bool) {
        let t = ImageAttachments.compose(draft, refs: parts.paths)
        guard !t.isEmpty else { return }
        ContainerDrafts.shared.clear(draftKey)
        held = false
        run {
            if await model.nativeReleaseQueued(session, queuedId, text: t), steer { await model.nativeSteerQueued(session, queuedId) }
        }
    }
}

/// The Duck's model control, in the composer's control row: the one pill and popover (`ModelControlView`), the same as the New duck
/// page's. A change applies from the next message. Claude switches on its live process; Codex carries it to its next turn.
struct NativeModelMenu: View {
    let session: HostSession
    @Environment(AppModel.self) private var model
    @State private var openRequests = 0

    var body: some View {
        picker
            // The catalog is otherwise read only when a Conductor chat is open; a Squeak chat needs it too.
            .task(id: session.agent) { _ = await model.newChatModels() }
    }

    @ViewBuilder private var picker: some View {
        let info = model.chat(session.key)?.info
        let all = model.chatModels
        let agent = NewChatAgent(rawValue: session.agent ?? "") ?? .claude
        let current = ModelNames.match(info?.model, in: all.filter { $0.agent == session.agent })
        if let info, let current {
            let _ = model.native.presetTick
            let prefs = ChatPresetPreferences()
            let names = Dictionary(uniqueKeysWithValues: ModelControl.presetOrder.map { ($0, prefs.title(for: $0)) })
            let control = ModelControl.forChat(
                modelId: current.id, level: info.effort, agent: agent, record: ChatSplitStore().record(for: session.key.stringValue), models: all,
                setups: ModelControl.resolvedSetups(models: all, preferences: prefs), names: names)
            ModelControlView(
                control: control,
                onChoose: { choice in
                    guard case .preset(let p) = choice, let setup = control.setup(for: choice), let id = setup.modelId else { return }
                    model.nativeSetModel(session, modelId: id, effort: setup.level, preset: (p, setup))
                },
                onEdit: { setup in
                    guard let id = setup.modelId else { return }
                    model.nativeSetModel(session, modelId: id, effort: setup.level, preset: (.custom, setup))
                },
                openRequests: openRequests, showsDetail: false)
                .shortcutHint("Model and thinking level", .modelPicker)
                // ⌘/ opens the popover; ⇧⌘E steps to the model's next thinking level.
                .onReceive(NotificationCenter.default.publisher(for: .squeakModelPicker)) { _ in openRequests += 1 }
                .onReceive(NotificationCenter.default.publisher(for: .squeakNextEffort)) { _ in
                    if let next = ModelPicking.nextLevel(after: info.effort, in: current.levels) {
                        model.nativeSetModel(session, modelId: current.id, effort: next, preset: (.custom, control.settingEffort(next)))
                    }
                }
        } else if let info {
            // The catalog has not come yet: the name stays, and a press asks for it again.
            Button { Task { _ = await model.newChatModels() } } label: {
                HStack(spacing: 6) {
                    Text(verbatim: ModelNames.display(info.model)).font(.system(size: 12.5)).foregroundStyle(Theme.muted).lineLimit(1)
                    Lucide(.chevronDown, size: 10, color: Theme.muted)
                }
                .padding(.horizontal, 11).frame(height: 28)
            }
            .buttonStyle(.squeakPlain)
            .help("Loading the models Squeak can switch to")
            .accessibilityLabel("Model: \(ModelNames.display(info.model))")
        }
    }
}
