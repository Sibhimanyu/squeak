import SqueakIcons
import SqueakMacCore
import SwiftUI

// Memory redesign: the Pond's Memory on its page and in the rail popout. Draws what `MemoryListModel` says (the daemon's topics
// in its order, one line a note) and reports each change to `MemorySession`, which saves at once: there is no Save and no
// Reload. It never picks a container (`ToolHost` does), never groups or words a topic (the daemon does) and never decides who
// may edit (the daemon's `edit-memory` verdict reaches it as `canEdit`). No item composer sits under it (`ItemComposerItem.hosts`).
//
// Flows: search, and the Everyone / You / Ducks chips; "Add a note" (or a section's "Add here") opens one line at the top (or in
// that section): Return adds, Esc cancels. Hover a note for the floating pill: Edit, Move to... (a topic), and a menu with
// Delete (immediate, with Undo at the foot). Click a note's text to edit in place: Return saves, Esc cancels. A long "Other" is
// folded to "N more notes - Show". A Member sees the same list with nothing to change. One pointer tracker covers the list
// (`MemoryHover`); a row only reports where it is.

struct PondMemoryView: View {
    let project: NativeProject
    let canEdit: Bool
    @Environment(AppModel.self) private var model
    @State private var session: MemorySession?
    /// A session already loaded (a snapshot's): the view then reads nothing from the host.
    private let injected: MemorySession?
    @State private var draft = ""
    @State private var adding: AddSpot?
    @State private var editing: String?
    @State private var filter = MemoryListModel.Filter()
    @State private var showAllOther = false
    @State private var hovered: String?
    @State private var hoveredSection: String?
    @State private var spans: [String: MemoryHover.Span] = [:]
    /// Where the pointer is in the list's viewport (nil when it is outside), and how far the content has scrolled: with both,
    /// the hovered row is worked out again on every scroll step, so a row slides under a still pointer and takes the hover.
    @State private var pointerY: Double?
    @State private var scrollOffset: Double = 0

    /// Where the new-note line is open: at the top, or inside a topic.
    private enum AddSpot: Equatable { case top, topic(String) }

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
        let sections = list.sections(matching: filter, showAllOther: showAllOther)
        let roster = RoomRosterStore.shared.model(for: project.id).list
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                header(session, list)
                if session.loaded && list.isEmpty {
                    Text(verbatim: list.emptyText).font(Typo.body).foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true).padding(Space.s)
                } else if session.loaded && sections.isEmpty {
                    Text(verbatim: MemoryListModel.noMatch).font(Typo.body).foregroundStyle(Theme.muted).padding(Space.s)
                }
                if adding == .top { addRow(session, topic: nil) }
                ForEach(sections) { section in
                    sectionView(section, list: list, session: session, roster: roster)
                }
                if let note = list.readOnlyNote {
                    Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.subtle).padding(Space.s)
                }
            }
            .padding(.horizontal, Space.xl).padding(.bottom, Space.l)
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

    // MARK: Header

    /// The title and the line under it, then search, the chips and "Add a note".
    private func header(_ session: MemorySession, _ list: MemoryListModel) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: list.title).font(Typo.title).foregroundStyle(Theme.ink)
                Text(verbatim: list.intro(pond: project.name)).font(Typo.body).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = session.problem { Text(verbatim: problem).font(Typo.meta).foregroundStyle(Theme.negative) }
            if !list.isEmpty || list.showsAdd { controls(list) }
        }
        .padding(.top, Space.l).padding(.bottom, Space.m)
    }

    private func controls(_ list: MemoryListModel) -> some View {
        HStack(spacing: Space.s) {
            if !list.isEmpty {
                HStack(spacing: 6) {
                    Lucide(.search, size: 12, color: Theme.muted)
                    TextField("Search Memory", text: $filter.query).textFieldStyle(.plain).font(Typo.body).foregroundStyle(Theme.ink)
                        .accessibilityLabel("Search Memory")
                }
                .padding(.horizontal, 10).frame(height: 30)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
                .frame(minWidth: 120, maxWidth: .infinity)
                ForEach(MemoryListModel.chips, id: \.self) { who in chip(who) }
            } else {
                Spacer(minLength: 0)
            }
            if list.showsAdd {
                Button { withAnimation(nil) { adding = .top; draft = "" } } label: {
                    HStack(spacing: 5) {
                        Lucide(.plus, size: 13, color: Theme.primaryText)
                        Text("Add a note")
                    }
                }
                .buttonStyle(PrimaryButtonStyle()).accessibilityLabel("Add a note")
            }
        }
    }

    private func chip(_ who: MemoryListModel.Filter.Who) -> some View {
        let on = filter.who == who
        return Button { filter.who = who } label: {
            Text(verbatim: MemoryListModel.label(who)).font(Typo.body).foregroundStyle(on ? Theme.ink : Theme.muted)
                .padding(.horizontal, 12).frame(height: 28)
                .background(on ? Theme.selectedStrong : Color.clear, in: Capsule())
                .overlay(Capsule().strokeBorder(on ? Theme.lineStrong : Theme.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.squeakPlain).accessibilityLabel(MemoryListModel.label(who))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    // MARK: Sections

    @ViewBuilder
    private func sectionView(_ section: MemoryListModel.Section, list: MemoryListModel, session: MemorySession, roster: [PondDuck]) -> some View {
        if section.showsHeader { sectionHeader(section, canAdd: list.showsAdd) }
        if case .topic(section.id) = adding { addRow(session, topic: section.id) }
        ForEach(section.rows) { row in
            MemoryRowView(row: row, topics: list.topics, session: session, roster: roster, hovered: hovered == row.id, editing: $editing)
        }
        if let note = section.collapsedNote {
            Button { showAllOther = true } label: {
                HStack(spacing: Space.s) {
                    Circle().fill(Theme.subtle).frame(width: 5, height: 5).frame(width: 16)
                    Text(verbatim: note + " \u{00B7} Show").font(Typo.body).foregroundStyle(Theme.muted)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, Space.s).padding(.vertical, 8).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).accessibilityLabel("\(note), show")
        }
    }

    private func sectionHeader(_ section: MemoryListModel.Section, canAdd: Bool) -> some View {
        HStack(spacing: Space.s) {
            Text(verbatim: section.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(verbatim: "\(section.count)").font(Typo.footnote).foregroundStyle(Theme.subtle).monospacedDigit()
            if section.newCount > 0 {
                Text(verbatim: "\(section.newCount) new").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.info)
            }
            Spacer(minLength: 0)
            if canAdd && section.id != "all" {
                Button { adding = .topic(section.id); draft = "" } label: {
                    HStack(spacing: 3) {
                        Lucide(.plus, size: 11, color: Theme.muted)
                        Text("Add here").font(Typo.footnote).foregroundStyle(Theme.muted)
                    }
                }
                .buttonStyle(.squeakPlain).opacity(hoveredSection == section.id ? 1 : 0)
                .accessibilityLabel("Add a note under \(section.title)")
            }
        }
        .padding(.horizontal, Space.s).padding(.top, Space.l).padding(.bottom, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1).padding(.horizontal, Space.s) }
        .contentShape(Rectangle())
        .onHover { hoveredSection = $0 ? section.id : (hoveredSection == section.id ? nil : hoveredSection) }
    }

    /// The new-note line: Return adds (under `topic` when given, else the daemon files it), Esc cancels.
    private func addRow(_ session: MemorySession, topic: String?) -> some View {
        HStack(spacing: Space.s) {
            Circle().fill(Theme.done).frame(width: 6, height: 6).frame(width: 16)
            AddNoteField(text: $draft, onSubmit: { submit(session, topic: topic) }, onCancel: { adding = nil; draft = "" })
            Text("Return adds \u{00B7} Esc cancels").font(Typo.footnote).foregroundStyle(Theme.subtle).fixedSize()
        }
        .padding(.horizontal, Space.s).padding(.vertical, 6)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.row))
        .overlay(RoundedRectangle(cornerRadius: Radius.row).strokeBorder(Theme.lineStrong))
        .padding(.top, 6)
    }

    private func submit(_ session: MemorySession, topic: String?) {
        let text = draft
        adding = nil; draft = ""
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        Task { await session.add(text, topic: topic) }
    }

    /// The foot of the page after a delete: no dialog, an Undo that stays a few seconds.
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

/// The one-line field of a new note, focused as it opens; Esc cancels.
private struct AddNoteField: View {
    @Binding var text: String
    let onSubmit: () -> Void
    let onCancel: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        TextField("Add something your Ducks should remember", text: $text)
            .textFieldStyle(.plain).font(.system(size: 14)).foregroundStyle(Theme.ink)
            .focused($focused)
            .onSubmit(onSubmit)
            .onKeyPress(.escape) { onCancel(); return .handled }
            .onAppear { focused = true }
            .accessibilityLabel("New note")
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

/// One note on one line: dot, text, and who / when / used at the right (wrapping under the text when the column is narrow).
private struct MemoryRowView: View {
    let row: MemoryListModel.Row
    let topics: [NativeMemory.Topic]
    let session: MemorySession
    let roster: [PondDuck]
    /// Decided once by the list; the row owns no pointer tracking.
    let hovered: Bool
    @Binding var editing: String?
    @State private var text = ""
    /// Set when a menu of this row's pill was opened: the pointer then leaves for the menu, and the pill must stay.
    @State private var pinned = false
    @FocusState private var focused: Bool

    private var isEditing: Bool { editing == row.id }
    private var showsPill: Bool { row.editable && (hovered || pinned) && !isEditing }

    var body: some View {
        HStack(alignment: .top, spacing: Space.s) {
            Group {
                if row.isNew {
                    Circle().fill(Theme.info).frame(width: 6, height: 6).accessibilityLabel("New")
                } else {
                    Circle().fill(Theme.subtle).frame(width: 5, height: 5).accessibilityHidden(true)
                }
            }
            .frame(width: 16, height: 21)
            if isEditing { editor } else { line }
        }
        .padding(.horizontal, Space.s).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(hovered || pinned || isEditing ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
        .overlay(alignment: .topTrailing) {
            if row.editable && !isEditing {
                pill.opacity(showsPill ? 1 : 0).allowsHitTesting(showsPill).padding(.trailing, 6).padding(.top, 3)
            }
        }
        .background(GeometryReader { g in
            let f = g.frame(in: .named("memory-list"))
            Color.clear.preference(key: MemoryRowSpans.self, value: [row.id: MemoryHover.Span(top: Double(f.minY), bottom: Double(f.maxY))])
        })
        .onChange(of: hovered) { _, now in if now { pinned = false } }
        .accessibilityElement(children: .contain)
    }

    /// Text and who/when: side by side when they fit on one line, else the metadata wraps under the text.
    private var line: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: Space.m) {
                noteText.fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: Space.m)
                meta
            }
            VStack(alignment: .leading, spacing: 3) {
                noteText.fixedSize(horizontal: false, vertical: true)
                meta
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var noteText: some View {
        Text(verbatim: row.text).font(.system(size: 14)).lineSpacing(7).foregroundStyle(Theme.ink)
            .contentShape(Rectangle())
            .clickable(row.editable) { begin() }
    }

    /// Who-avatar, name, age and (the Task, else "used N×"), subtle 12 pt.
    private var meta: some View {
        HStack(spacing: 6) {
            avatar
            Text(verbatim: ([row.authorName, row.shortWhen] + (row.detail.map { [$0] } ?? [])).joined(separator: " \u{00B7} "))
                .font(Typo.footnote).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail)
        }
        .help(row.branch.map { "Ran on \($0)" } ?? row.when)
    }

    /// A Duck's own avatar (its colour from the Pond's roster), the person's, or a quiet tile for an old note.
    @ViewBuilder private var avatar: some View {
        switch row.author {
        case .you: PersonAvatar(name: "You", size: 16)
        case .duck(let name, let id):
            let duck = roster.first { $0.id == id } ?? roster.first { $0.name.lowercased() == name.lowercased() }
            DuckAvatar(sessionId: duck?.colourSeed ?? id ?? name, size: 16)
        case .earlier:
            Image(systemName: "clock.arrow.circlepath").font(.system(size: 9)).foregroundStyle(Theme.muted)
                .frame(width: 16, height: 16)
                .background(Theme.selectedStrong, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                .accessibilityHidden(true)
        }
    }

    /// The one floating action pill: Edit, Move to..., and a menu holding Delete.
    private var pill: some View {
        HStack(spacing: 2) {
            Button { begin() } label: {
                HStack(spacing: 4) { Lucide(.pencil, size: 12, color: Theme.muted); Text("Edit") }
                    .font(Typo.footnote).foregroundStyle(Theme.ink).padding(.horizontal, 8).frame(height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Edit").accessibilityLabel("Edit")
            SqueakMenu {
                ForEach(topics) { t in
                    Button(t.label) { Task { await session.move(row.id, to: t.id) } }.disabled(t.id == row.topic)
                }
            } label: {
                Text("Move to\u{2026}").font(Typo.footnote).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 8).frame(height: 24).contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .simultaneousGesture(TapGesture().onEnded { pinned = true })
            .help("Move to another topic").accessibilityLabel("Move to another topic")
            SqueakMenu {
                Button("Delete") { Task { await session.delete(row.id) } }
            } label: {
                Lucide(.ellipsis, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .simultaneousGesture(TapGesture().onEnded { pinned = true })
            .help("More").accessibilityLabel("More actions")
        }
        .padding(2)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
        .shadow(color: .black.opacity(0.25), radius: 6, y: 2)
    }

    /// In place: the text as a field, the hint at the right. Return saves, Esc cancels (leaving it as it was).
    private var editor: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            TextField("", text: $text, axis: .vertical)
                .textFieldStyle(.plain).font(.system(size: 14)).foregroundStyle(Theme.ink)
                .focused($focused)
                .onSubmit { finish() }
                .onKeyPress(.escape) { cancel(); return .handled }
                .onChange(of: focused) { _, now in if !now, isEditing { finish() } }
                .accessibilityLabel("Memory entry")
            Text("Return saves \u{00B7} Esc cancels").font(Typo.footnote).foregroundStyle(Theme.subtle).fixedSize()
        }
    }

    private func begin() {
        guard row.editable else { return }
        text = row.text
        editing = row.id
        focused = true
    }

    private func finish() {
        let (id, value) = (row.id, text)
        editing = nil
        Task { await session.edit(id, to: value) }
    }

    private func cancel() { editing = nil }
}
