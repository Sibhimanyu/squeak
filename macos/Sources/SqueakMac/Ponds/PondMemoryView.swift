import SqueakIcons
import SqueakMacCore
import SwiftUI

// Spec 10 / mock 4a-6: the Pond's Memory inside the rail popout (and its expanded tab). Draws what `MemoryListModel` says and
// reports each change to `MemorySession`, which saves at once: there is no Save and no Reload. It never picks a container
// (`ToolHost` does) and never decides who may edit (the daemon's `edit-memory` verdict reaches it as `canEdit`). No item
// composer sits under it (`ItemComposerItem.hosts`).
//
// Flows: search and filter by who wrote it (Everyone, You, a Duck) or by stream; Add field (Return or Add) puts a new entry
// at the top; hover a row for Edit (or click its text) to change it in place (saves as you type, Return finishes, Esc puts
// back what it was); hover for Delete, which is immediate and offers Undo at the foot. A Member sees the same list with
// nothing to change. One pointer tracker covers the list (`MemoryHover`); a row only reports where it is.

struct PondMemoryView: View {
    let project: NativeProject
    let canEdit: Bool
    @Environment(AppModel.self) private var model
    @State private var session: MemorySession?
    /// A session already loaded (a snapshot's): the view then reads nothing from the host.
    private let injected: MemorySession?
    @State private var draft = ""
    @State private var editing: String?
    @State private var filter = MemoryListModel.Filter()
    @State private var hovered: String?
    @State private var spans: [String: MemoryHover.Span] = [:]
    /// Where the pointer is in the list's viewport (nil when it is outside), and how far the content has scrolled: with both,
    /// the hovered row is worked out again on every scroll step, so a row slides under a still pointer and takes the hover.
    @State private var pointerY: Double?
    @State private var scrollOffset: Double = 0

    init(project: NativeProject, canEdit: Bool, session: MemorySession? = nil) {
        self.project = project; self.canEdit = canEdit; self.injected = session
        _session = State(initialValue: session)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let session {
                content(session)
            } else {
                Text("Loading…").font(Typo.meta).foregroundStyle(Theme.muted).padding(Space.m)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: "\(project.id)-\(canEdit)") {
            guard injected == nil else { return }
            let s = MemorySession(host: model.nativeHost, projectId: project.id, canEdit: canEdit)
            session = s
            RoomRosterStore.shared.model(for: project.id).keepFresh(host: model.nativeHost)
            guard !model.demoMode else { return }
            await s.open()
            model.memorySeenHere(projectId: project.id)
        }
    }

    @ViewBuilder private func content(_ session: MemorySession) -> some View {
        let list = session.model()
        let shown = list.rows(matching: filter)
        let roster = RoomRosterStore.shared.model(for: project.id).list
        VStack(alignment: .leading, spacing: Space.s) {
            if list.showsAdd { addField(session, list) }
            if !list.isEmpty { filterRow(list) }
            if let problem = session.problem { Text(verbatim: problem).font(Typo.meta).foregroundStyle(Theme.negative) }
        }
        .padding(.horizontal, Space.m).padding(.top, Space.m).padding(.bottom, Space.s)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                if session.loaded && list.isEmpty {
                    Text(verbatim: list.emptyText).font(Typo.body).foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true).padding(Space.s)
                } else if session.loaded && shown.isEmpty {
                    Text(verbatim: MemoryListModel.noMatch).font(Typo.body).foregroundStyle(Theme.muted).padding(Space.s)
                }
                ForEach(shown) { row in
                    MemoryRowView(row: row, session: session, roster: roster, hovered: hovered == row.id, editing: $editing)
                }
                if let note = list.readOnlyNote {
                    Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.subtle).padding(Space.s)
                }
            }
            .padding(.horizontal, Space.s).padding(.bottom, Space.m)
            .coordinateSpace(name: Self.space)
            .onPreferenceChange(MemoryRowSpans.self) { spans = $0; refreshHover() }
            .background(GeometryReader { g in
                Color.clear.preference(key: MemoryScrollOffset.self, value: Double(-g.frame(in: .named(Self.viewport)).minY))
            })
        }
        // One tracker for the whole list: the pointer's place in the viewport and the scroll offset decide the row.
        .coordinateSpace(name: Self.viewport)
        .onPreferenceChange(MemoryScrollOffset.self) { scrollOffset = $0; refreshHover() }
        .onContinuousHover(coordinateSpace: .named(Self.viewport)) { phase in
            switch phase {
            case .active(let p): pointerY = Double(p.y)
            case .ended: pointerY = nil
            }
            refreshHover()
        }
        if let removed = session.undoable { undoBar(removed, session) }
    }

    private static let space = "memory-list"
    private static let viewport = "memory-viewport"

    private func refreshHover() {
        let row = MemoryHover.row(atViewportY: pointerY, scrollOffset: scrollOffset, in: spans)
        if row != hovered { hovered = row }
    }

    /// Search, then who wrote it and which stream (each only when there is a choice), then Clear while any is on.
    private func filterRow(_ list: MemoryListModel) -> some View {
        HStack(spacing: Space.s) {
            HStack(spacing: 6) {
                Lucide(.search, size: 12, color: Theme.muted)
                TextField("Search Memory", text: $filter.query).textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink)
                    .accessibilityLabel("Search Memory")
            }
            .padding(.horizontal, 8).frame(height: 28)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
            if list.whoChoices.count > 2 {
                filterMenu(title: MemoryListModel.label(filter.who), label: "Filter by who wrote it") {
                    ForEach(list.whoChoices, id: \.self) { who in
                        Button(MemoryListModel.label(who)) { filter.who = who }
                    }
                }
            }
            if !list.branchChoices.isEmpty {
                filterMenu(title: filter.branch ?? "Any stream", label: "Filter by stream") {
                    Button("Any stream") { filter.branch = nil }
                    ForEach(list.branchChoices, id: \.self) { b in Button(b) { filter.branch = b } }
                }
            }
            if filter.isActive {
                Button("Clear") { filter = MemoryListModel.Filter() }.buttonStyle(QuietButtonStyle())
            }
        }
    }

    private func filterMenu<Items: View>(title: String, label: String, @ViewBuilder items: () -> Items) -> some View {
        Menu { items() } label: {
            Text(verbatim: title).font(Typo.meta).foregroundStyle(Theme.muted).lineLimit(1)
        }
        .menuStyle(.borderlessButton).fixedSize().accessibilityLabel(label)
    }

    private func addField(_ session: MemorySession, _ list: MemoryListModel) -> some View {
        let blank = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HStack(spacing: Space.s) {
            TextField(list.addPlaceholder, text: $draft)
                .textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink)
                .padding(.horizontal, 8).padding(.vertical, 6)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
                .onSubmit { submit(session) }
                .accessibilityLabel(list.addPlaceholder)
            Button("Add") { submit(session) }.buttonStyle(SecondaryButtonStyle()).disabled(blank)
        }
    }

    private func submit(_ session: MemorySession) {
        let text = draft
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        draft = ""
        Task { await session.add(text) }
    }

    /// The foot of the popout after a delete: no dialog, an Undo that stays a few seconds.
    private func undoBar(_ text: String, _ session: MemorySession) -> some View {
        HStack(spacing: Space.s) {
            Text(verbatim: "Removed \u{201C}\(text.count > 48 ? String(text.prefix(48)) + "\u{2026}" : text)\u{201D}")
                .font(Typo.meta).foregroundStyle(Theme.ink).lineLimit(1)
            Spacer(minLength: Space.s)
            Button("Undo") { Task { await session.undoDelete() } }.buttonStyle(QuietButtonStyle())
        }
        .padding(.horizontal, Space.m).padding(.vertical, Space.s)
        .background(Theme.selected)
        .task(id: text) {
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { session.dismissUndo() }
        }
    }
}

/// How far the list's content has scrolled up inside its viewport (0 at the top).
private struct MemoryScrollOffset: PreferenceKey {
    static let defaultValue: Double = 0
    static func reduce(value: inout Double, nextValue: () -> Double) { value = nextValue() }
}

/// Each row's vertical extent in the list's coordinates, for the one pointer tracker.
private struct MemoryRowSpans: PreferenceKey {
    static let defaultValue: [String: MemoryHover.Span] = [:]
    static func reduce(value: inout [String: MemoryHover.Span], nextValue: () -> [String: MemoryHover.Span]) {
        value.merge(nextValue()) { $1 }
    }
}

private struct MemoryRowView: View {
    let row: MemoryListModel.Row
    let session: MemorySession
    let roster: [PondDuck]
    /// Decided once by the list; the row owns no pointer tracking.
    let hovered: Bool
    @Binding var editing: String?
    @State private var text = ""
    @State private var original = ""
    @State private var saved = false
    @State private var pending: Task<Void, Never>?
    @FocusState private var focused: Bool

    private var isEditing: Bool { editing == row.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: Space.s) {
                avatar
                Text(verbatim: row.authorName).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                if let task = row.task {
                    Text(verbatim: task).font(Typo.meta).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: Space.s)
                if row.editable && hovered && !isEditing { controls }
                Text(verbatim: row.when).font(Typo.meta).foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
            }
            if isEditing { editor } else {
                Text(verbatim: row.text).font(Typo.body).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .clickable(row.editable) { begin() }
            }
            if row.branch != nil || row.used != nil { details }
        }
        .padding(.horizontal, Space.s).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(hovered || isEditing ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
        .background(GeometryReader { g in
            let f = g.frame(in: .named("memory-list"))
            Color.clear.preference(key: MemoryRowSpans.self, value: [row.id: MemoryHover.Span(top: Double(f.minY), bottom: Double(f.maxY))])
        })
        .accessibilityElement(children: .contain)
    }

    /// A Duck's own avatar (its colour from the Pond's roster), the person's, or a quiet tile for an old note.
    @ViewBuilder private var avatar: some View {
        switch row.author {
        case .you: PersonAvatar(name: "You", size: 20)
        case .duck(let name, let id):
            let duck = roster.first { $0.id == id } ?? roster.first { $0.name.lowercased() == name.lowercased() }
            DuckAvatar(sessionId: duck?.colourSeed ?? id ?? name, size: 20)
        case .earlier:
            Image(systemName: "clock.arrow.circlepath").font(.system(size: 10)).foregroundStyle(Theme.muted)
                .frame(width: 20, height: 20)
                .background(Theme.selectedStrong, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .accessibilityHidden(true)
        }
    }

    /// The stream as a quiet chip, and "used N times" only once a Duck has been given it.
    private var details: some View {
        HStack(spacing: Space.s) {
            if let branch = row.branch {
                HStack(spacing: 4) {
                    Lucide(.gitBranch, size: 10, color: Theme.muted)
                    Text(verbatim: branch).font(.system(size: 11, design: .monospaced)).foregroundStyle(Theme.muted)
                        .lineLimit(1).truncationMode(.middle)
                }
                .padding(.horizontal, 6).frame(height: 20)
                .overlay(RoundedRectangle(cornerRadius: Radius.chip).strokeBorder(Theme.line))
                .accessibilityLabel("Stream \(branch)")
            }
            if let used = row.used { Text(verbatim: used).font(Typo.meta).foregroundStyle(Theme.subtle) }
        }
        .padding(.leading, 28)
    }

    private var controls: some View {
        HStack(spacing: Space.s) {
            Button { begin() } label: { Image(systemName: "pencil").font(.system(size: 12)) }
                .buttonStyle(.squeakPlain).help("Edit").accessibilityLabel("Edit")
            Button { Task { await session.delete(row.id) } } label: { Image(systemName: "trash").font(.system(size: 12)) }
                .buttonStyle(.squeakPlain).help("Delete").accessibilityLabel("Delete")
        }
        .foregroundStyle(Theme.muted)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 3) {
            TextField("", text: $text, axis: .vertical)
                .textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink)
                .focused($focused)
                .padding(.horizontal, 6).padding(.vertical, 4)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.lineStrong))
                .onChange(of: text) { scheduleSave() }
                .onSubmit { finish() }
                .onKeyPress(.escape) { revert(); return .handled }
                .onChange(of: focused) { _, now in if !now, isEditing { finish() } }
                .accessibilityLabel("Memory entry")
            Text(verbatim: (saved ? "Saved \u{00B7} " : "") + "Return to finish, Esc to leave it as it was")
                .font(Typo.meta).foregroundStyle(Theme.subtle)
        }
    }

    private func begin() {
        guard row.editable else { return }
        text = row.text; original = row.text; saved = false
        editing = row.id
        focused = true
    }

    /// Saves a moment after the last keystroke, so typing is not one request a letter.
    private func scheduleSave() {
        guard isEditing else { return }
        pending?.cancel()
        let (id, value) = (row.id, text)
        pending = Task {
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            await session.edit(id, to: value)
            saved = true
        }
    }

    private func finish() {
        pending?.cancel()
        let (id, value) = (row.id, text)
        editing = nil
        Task { await session.edit(id, to: value) }
    }

    /// Esc: what it was before this edit, even if part of it already saved.
    private func revert() {
        pending?.cancel()
        let (id, value) = (row.id, original)
        editing = nil
        Task { await session.edit(id, to: value) }
    }
}
