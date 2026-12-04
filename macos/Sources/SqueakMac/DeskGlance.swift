import SqueakIcons
import SqueakMacCore
import SwiftUI

// The one popout under the menu bar icon (spec 27, slice 27.3; mock docs/mocks/2026-12-01/desk-surfaces, frames 1 and 3).
// Needs you first (answered inline), Working now by Pond, Rooms with something unread, a slot for the Quick message
// composer, and a ⋯ menu for usage and controls. Every row is `/state.deskGlance` as the daemon sent it; this file draws it and
// calls routes the app already has (`AppModel+DeskGlance`). It decides nothing.

extension Notification.Name {
    /// Posted by `MenuBarController` each time the popout is shown.
    static let deskGlanceOpened = Notification.Name("squeak.deskGlanceOpened")
}

enum DeskGlanceMetrics {
    static let width: CGFloat = 400
    /// The tallest the popout grows; past it the list scrolls between the pinned header and footer.
    static let maxHeight: CGFloat = 720
    /// Room left around the panel on a short screen (menu bar, shadow, a margin).
    static let screenMargin: CGFloat = 48
    static let inset: CGFloat = 14
    static let headerHeight: CGFloat = 46
}

struct DeskGlance: View {
    @Environment(AppModel.self) private var model
    @State private var presented = false
    @State private var contentHeight: CGFloat = 0
    @State private var screenHeight: CGFloat?

    private var glance: DeskGlanceState { model.deskGlance ?? DeskGlanceState() }

    /// The panel's cap: the mock's 720 on a tall screen, less the screen's margin on a short one.
    private var cap: CGFloat { min(DeskGlanceMetrics.maxHeight, (screenHeight ?? 800) - DeskGlanceMetrics.screenMargin) }
    private var bandHeight: CGFloat { min(max(contentHeight, 72), max(0, cap - DeskGlanceMetrics.headerHeight)) }

    var body: some View {
        VStack(spacing: 0) {
            DeskGlanceHeader(headline: glance.headline)
                .frame(height: DeskGlanceMetrics.headerHeight)
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 14) {
                    if glance.needsYou.isEmpty && glance.working.isEmpty && glance.rooms.isEmpty {
                        Text("Nothing needs you right now.").font(Typo.body).foregroundStyle(Theme.muted)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                    }
                    if !glance.needsYou.isEmpty { DeskNeedsYouSection(rows: glance.needsYou) }
                    if !glance.working.isEmpty { DeskWorkingSection(groups: glance.working) }
                    if !glance.rooms.isEmpty { DeskRoomsSection(rooms: glance.rooms) }
                }
                .padding(.horizontal, DeskGlanceMetrics.inset).padding(.bottom, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(GeometryReader { Color.clear.preference(key: DeskBandHeightKey.self, value: $0.size.height) })
            }
            .scrollBounceBehavior(.basedOnSize)
            .onPreferenceChange(DeskBandHeightKey.self) { contentHeight = $0 }
            .frame(height: bandHeight)
            // The Quick message composer, pinned under the list.
            DeskComposerSlot()
        }
        .frame(width: DeskGlanceMetrics.width)
        .background(ScreenHeightReader { screenHeight = $0 })
        // The panel's window casts the shadow, so the glass draws none of its own.
        .deskGlass(depth: false)
        .deskGlassOpen(presented)
        .onAppear { presented = true }
        // The panel is kept alive between opens, so every show resets the entrance and plays it again.
        .onReceive(NotificationCenter.default.publisher(for: .deskGlanceOpened)) { _ in
            presented = false
            DispatchQueue.main.async { presented = true }
        }
        .background(escapeToClose)
        .task { _ = await model.readUsage() }
    }

    /// Escape closes the panel. A hidden cancel-action button carries the shortcut.
    private var escapeToClose: some View {
        Button("Close") { model.dismissMenuBar?() }
            .keyboardShortcut(.cancelAction)
            .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }
}

private struct DeskBandHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// Where the Quick message composer goes (27.8). Until that slice lands it holds only what was dropped on the floating duck
/// (27.11), as removable chips; with nothing dropped nothing is drawn, so no control exists yet.
/// The popout's Quick message (27.8 in the 27.3 slot): the same composer as the Quick message panel, one draft for the
/// menu bar and the duck. Files dropped on the duck (27.11) land in its tray, so they go with the next message.
struct DeskComposerSlot: View {
    @MainActor static let state = QuickState()
    @Environment(AppModel.self) private var model
    private let drops = DeskAttachments.shared

    var body: some View {
        QuickComposerView(close: { MenuBarController.shared.close(); DuckPopoutController.shared.close() }, embedded: true)
            .environment(Self.state)
            .padding(.vertical, 6)
            .overlay(alignment: .top) { Divider() }
            .onAppear(perform: refresh)
            .onReceive(NotificationCenter.default.publisher(for: .deskGlanceOpened)) { _ in refresh() }
            .onChange(of: drops.pending.items) { _, _ in takeDrops() }
    }

    private func refresh() {
        Self.state.prepare(model: model)
        takeDrops()
    }

    /// Dropped files move into the composer's tray once, where they show and can be removed like any attachment.
    private func takeDrops() {
        let urls = drops.pending.items.map(\.url)
        guard !urls.isEmpty else { return }
        Self.state.composer.tray.add(urls)
        drops.clear()
    }
}

// MARK: Header and the ⋯ menu

private struct DeskGlanceHeader: View {
    let headline: String

    var body: some View {
        HStack(spacing: 8) {
            DuckMark(width: 24)
            Text("Squeak").font(Typo.label).foregroundStyle(Theme.ink)
            Text(verbatim: headline).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
            Spacer(minLength: 8)
            DeskMoreMenu()
        }
        .padding(.horizontal, DeskGlanceMetrics.inset)
    }
}

/// Frame 3: usage and controls, replacing the old Usage and Controls tabs.
private struct DeskMoreMenu: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    private let duck = FloatingDuckController.shared
    private let hotKeys = HotKeyCenter.shared

    private var quickHint: String? {
        guard settings.hotKeyID != nil, hotKeys.registrationError == nil else { return nil }
        return hotKeys.activePreset?.keycap
    }

    var body: some View {
        SqueakMenu {
            Text("Usage").font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.muted).padding(.horizontal, 10).padding(.top, 4)
            usage
            Divider()
            Button { duck.toggle() } label: { row("Floating duck", hint: "⌃⌥H") }
            Button { model.dismissMenuBar?(); QuickComposerController.shared.show(fromPopup: true) } label: { row("Quick message", hint: quickHint) }
            Divider()
            Button { model.showConversationWindow() } label: { row("Open Squeak", hint: nil) }
            Button { model.dismissMenuBar?(); model.openSettings() } label: { row("Settings…", hint: nil) }
                .keyboardShortcut(",")
            Button { QuitIntent.shared.quitCompletely() } label: { row("Quit Squeak", hint: nil) }
                .keyboardShortcut("q")
        } label: {
            Lucide(.ellipsis, size: 16, label: "Usage and controls", color: Theme.muted)
                .frame(width: 28, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.squeakPlain)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("Usage and controls")
    }

    private func row(_ title: String, hint: String?) -> some View {
        HStack(spacing: 12) {
            Text(title)
            if let hint {
                Spacer(minLength: 0)
                Text(hint).font(.system(size: 11)).foregroundStyle(Theme.subtle)
            }
        }
    }

    @ViewBuilder private var usage: some View {
        if let meter = DeskUsageMeter.of(model.usage) {
            VStack(alignment: .leading, spacing: 4) {
                Text(meter.title).font(Typo.meta).foregroundStyle(Theme.muted)
                GeometryReader { geo in
                    Capsule().fill(Theme.selected)
                        .overlay(alignment: .leading) { Capsule().fill(Theme.muted).frame(width: geo.size.width * meter.fraction) }
                }
                .frame(height: 5)
                Text(verbatim: meter.line).font(Typo.meta).foregroundStyle(Theme.muted).monospacedDigit()
            }
            .padding(.horizontal, 10).padding(.vertical, 4)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(meter.title), \(meter.line)")
        } else {
            Text("Not seen yet").font(Typo.meta).foregroundStyle(Theme.muted).padding(.horizontal, 10).padding(.vertical, 4)
        }
    }
}

// MARK: Sections

private struct DeskSectionTitle: View {
    let title: String
    var count: Int?

    var body: some View {
        HStack(spacing: 6) {
            Text(title).font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.muted)
            if let count { Text("\(count)").font(Typo.meta).foregroundStyle(Theme.subtle) }
        }
        .accessibilityAddTraits(.isHeader)
    }
}

/// A Duck's small avatar, its own colour from its id (the Room's), at the row's size.
private struct DeskDuckAvatar: View {
    let key: String
    var size: CGFloat = 22

    var body: some View {
        ThreadDuckView(id: NativeSessionId(host: key)?.rawValue ?? key, agent: nil, size: size)
            .frame(width: size, height: size)
    }
}

private struct DeskNeedsYouSection: View {
    let rows: [DeskGlanceState.NeedsYou]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            DeskSectionTitle(title: "Needs you", count: rows.count)
            ForEach(Array(rows.enumerated()), id: \.element.key) { index, row in
                DeskNeedsYouCard(row: row, startsOpen: index == 0)
            }
        }
    }
}

private struct DeskWorkingSection: View {
    @Environment(PondsModel.self) private var pondsModel
    let groups: [DeskGlanceState.WorkingPond]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            DeskSectionTitle(title: "Working now").padding(.bottom, 4)
            ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                HStack(spacing: 6) {
                    Circle().fill(group.pondId.map { PondColour.pondAccent($0) } ?? Theme.subtle).frame(width: 7, height: 7)
                    Text(verbatim: group.pondId.map { pondsModel.name(key: $0) }.flatMap { $0.isEmpty ? nil : $0 } ?? "Other")
                        .font(Typo.meta).foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 6).padding(.top, 6).padding(.bottom, 2)
                ForEach(group.ducks, id: \.key) { duck in DeskWorkingRow(duck: duck) }
            }
        }
    }
}

private struct DeskWorkingRow: View {
    @Environment(AppModel.self) private var model
    let duck: DeskGlanceState.WorkingDuck
    @State private var hovered = false

    private var name: String { duck.duckName ?? duck.title ?? "Duck" }

    var body: some View {
        Button { model.openDuckChat(duck.key) } label: {
            HStack(spacing: 8) {
                DeskDuckAvatar(key: duck.key)
                Text(verbatim: name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1).layoutPriority(1)
                Text(verbatim: duck.line ?? "").font(Typo.footnote).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 4)
                StreamStateMark(state: .working, slotWidth: 20)
            }
            .padding(.horizontal, 8).frame(minHeight: 30)
            .background(hovered ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovered = $0 }
        .accessibilityLabel("\(name), working\(duck.line.map { ", " + $0 } ?? "")")
    }
}

private struct DeskRoomsSection: View {
    let rooms: [DeskGlanceState.Room]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            DeskSectionTitle(title: "Rooms").padding(.bottom, 4)
            ForEach(rooms, id: \.pondId) { room in DeskRoomRow(room: room) }
        }
    }
}

private struct DeskRoomRow: View {
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var ponds
    let room: DeskGlanceState.Room
    @State private var hovered = false

    private var name: String { ponds.name(key: room.pondId).isEmpty ? "Room" : ponds.name(key: room.pondId) }

    var body: some View {
        Button { model.openRoom(projectId: room.pondId) } label: {
            HStack(spacing: 8) {
                Lucide(.users, size: 14, color: Theme.muted).frame(width: 16, height: 16)
                Text(verbatim: name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                Spacer(minLength: 4)
                if room.mentions > 0 {
                    Text("@you").font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink)
                        .padding(.horizontal, 5).overlay(RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.lineStrong))
                }
                if room.unread > 0 {
                    Text("\(room.unread)").font(Typo.meta.weight(.bold)).monospacedDigit().foregroundStyle(Theme.primaryText)
                        .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                        .background(Theme.primaryFill, in: Capsule())
                }
            }
            .padding(.horizontal, 8).frame(minHeight: 30)
            .background(hovered ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovered = $0 }
        .accessibilityLabel("\(name) room, \(room.unread) unread\(room.mentions > 0 ? ", you are mentioned" : "")")
    }
}

// MARK: Needs you card

/// One Duck waiting on the person. The name row opens the Duck's chat with the question pinned (27.12); the question text
/// expands the answer in place (expanding never sends); an option sends that choice; the field sends a written answer; Allow
/// once and Deny answer that one tool call. What the row cannot answer here says so and offers Open chat.
private struct DeskNeedsYouCard: View {
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var ponds
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let row: DeskGlanceState.NeedsYou
    let startsOpen: Bool
    @State private var plan: DeskAnswerPlan?
    @State private var open: Bool?
    @State private var state: RoomAskAnswerState = .ready
    @State private var written = ""

    private var expanded: Bool { open ?? startsOpen }
    private var name: String { row.duckName ?? row.title ?? "Duck" }
    private var pondName: String? { row.pondId.map { ponds.name(key: $0) }.flatMap { $0.isEmpty ? nil : $0 } }
    private var isApproval: Bool { if case .approval = plan { true } else { false } }
    private var edge: Color { row.reason == "approval" || row.reason == "failed" ? Theme.warning : Theme.subtle }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { model.openNeedsYouChat(row.key) } label: {
                HStack(spacing: 6) {
                    DeskDuckAvatar(key: row.key)
                    Text(verbatim: name).font(Typo.label).foregroundStyle(Theme.ink).lineLimit(1)
                    if let pondName { Text(verbatim: pondName).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1) }
                    Spacer(minLength: 4)
                    Lucide(isApproval || row.reason == "failed" ? .triangleAlert : .circleHelp, size: 14, color: isApproval ? Theme.warning : Theme.muted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel("Open \(name)'s chat")
            .accessibilityHint("Opens the chat with the question pinned")

            switch plan {
            case .approval(let heading, let detail, let requestId):
                approval(heading: heading, detail: detail, requestId: requestId)
            case .question(let text, let options, _):
                question(text: text, options: options)
            case .openChat, nil:
                Text(verbatim: row.ask ?? DeskNeedsYouWords.line(reason: row.reason)).font(Typo.body).foregroundStyle(Theme.ink)
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                if plan != nil {
                    Button("Open chat") { model.openNeedsYouChat(row.key) }.buttonStyle(SecondaryButtonStyle())
                }
            }
            if case .failed(let why) = state { Text(verbatim: why).font(Typo.meta).foregroundStyle(Theme.negative).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised.opacity(0.8), in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(alignment: .leading) { Rectangle().fill(edge).frame(width: 3).padding(.vertical, 8) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        .accessibilityElement(children: .contain)
        .task(id: "\(row.key)|\(row.reason)|\(row.ask ?? "")") { plan = await model.deskAnswerPlan(for: row) }
    }

    // MARK: Question

    @ViewBuilder private func question(text: String, options: [String]) -> some View {
        if case .sent(let choice) = state {
            ReceiptLine(text: "Sent: \(choice)")
        } else {
            Button { toggle() } label: {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(verbatim: text).font(Typo.body).foregroundStyle(Theme.ink).multilineTextAlignment(.leading)
                        .lineLimit(expanded ? nil : 2).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if !expanded { Lucide(.chevronRight, size: 12, color: Theme.muted) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            .accessibilityHint("Shows or hides the answer")
            if expanded {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) { optionButtons(options); answerField }
                    VStack(alignment: .leading, spacing: 6) { optionButtons(options); answerField }
                }
                .disabled(state.isLocked)
            }
        }
    }

    private func optionButtons(_ options: [String]) -> some View {
        HStack(spacing: 6) {
            ForEach(options, id: \.self) { option in
                Button { send(option) } label: { Text(verbatim: option).lineLimit(1) }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityLabel("Answer: \(option)")
            }
        }
    }

    private var answerField: some View {
        HStack(spacing: 4) {
            TextField("Or write…", text: $written).textFieldStyle(.plain).font(Typo.footnote)
                .onSubmit { send(written) }
            if case .sending = state { ProgressView().controlSize(.mini) }
            else { Text("↩").font(Typo.meta).foregroundStyle(Theme.subtle) }
        }
        .padding(.horizontal, 9).frame(minWidth: 120, maxWidth: .infinity, minHeight: 28)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong))
    }

    // MARK: Approval

    @ViewBuilder private func approval(heading: String, detail: String?, requestId: String) -> some View {
        if case .sent(let choice) = state {
            ReceiptLine(text: choice)
        } else {
            Text(verbatim: heading).font(Typo.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            if let detail {
                Text(verbatim: detail).font(Typo.code).foregroundStyle(Theme.ink).lineLimit(3).truncationMode(.middle)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.chip))
            }
            HStack(spacing: 6) {
                Button("Allow once") { decide(allow: true, requestId: requestId) }.buttonStyle(PrimaryButtonStyle())
                Button { decide(allow: false, requestId: requestId) } label: { Text("Deny").foregroundStyle(Theme.negative) }
                    .buttonStyle(SecondaryButtonStyle())
                Spacer(minLength: 0)
                Button("Open chat") { model.openNeedsYouChat(row.key) }.buttonStyle(.squeakPlain)
                    .font(Typo.meta).foregroundStyle(Theme.muted)
            }
            .disabled(state.isLocked)
        }
    }

    // MARK: Actions

    private func toggle() {
        if reduceMotion { open = !expanded } else { withAnimation(Motion.standard) { open = !expanded } }
    }

    private func send(_ answer: String) {
        let text = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let plan, !text.isEmpty, !state.isLocked else { return }
        state = .sending(choice: text)
        Task {
            if let note = await model.deskAnswer(text, to: row, plan: plan) { state = .failed(note) }
            else { state = .sent(choice: text); written = "" }
        }
    }

    private func decide(allow: Bool, requestId: String) {
        guard !state.isLocked else { return }
        let word = allow ? "Allowed once" : "Denied"
        state = .sending(choice: word)
        Task {
            if let note = await model.deskDecide(allow: allow, requestId: requestId) { state = .failed(note) }
            else { state = .sent(choice: word) }
        }
    }
}
