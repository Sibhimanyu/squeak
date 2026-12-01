import SqueakMacCore
import SwiftUI

// Spec 10 / mock 4a-6: the Pond's Memory inside the rail popout (and its expanded tab). Draws what `MemoryListModel` says and
// reports each change to `MemorySession`, which saves at once: there is no Save and no Reload. It never picks a container
// (`ToolHost` does) and never decides who may edit (the daemon's `edit-memory` verdict reaches it as `canEdit`).
//
// Flows: Add field (Return or Add) puts a new entry at the top; hover a row for Edit (or click its text) to change it in
// place (saves as you type, Return finishes, Esc puts back what it was); hover for Delete, which is immediate and offers
// Undo at the foot. A Member sees the same list with nothing to change.

struct PondMemoryView: View {
    let project: NativeProject
    let canEdit: Bool
    @Environment(AppModel.self) private var model
    @State private var session: MemorySession?
    @State private var draft = ""
    @State private var editing: String?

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
            let s = MemorySession(host: model.nativeHost, projectId: project.id, canEdit: canEdit)
            session = s
            guard !model.demoMode else { return }
            await s.open()
            model.memorySeenHere(projectId: project.id)
        }
    }

    @ViewBuilder private func content(_ session: MemorySession) -> some View {
        let list = session.model()
        VStack(alignment: .leading, spacing: Space.s) {
            Text(verbatim: list.subtitle).font(Typo.meta).foregroundStyle(Theme.muted)
            if list.showsAdd { addField(session, list) }
            if let problem = session.problem { Text(verbatim: problem).font(Typo.meta).foregroundStyle(Theme.negative) }
        }
        .padding(.horizontal, Space.m).padding(.top, Space.m).padding(.bottom, Space.s)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                if session.loaded && list.isEmpty {
                    Text(verbatim: list.emptyText).font(Typo.body).foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true).padding(Space.s)
                }
                ForEach(list.rows) { row in
                    MemoryRowView(row: row, session: session, editing: $editing)
                }
                if let note = list.readOnlyNote {
                    Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.subtle).padding(Space.s)
                }
            }
            .padding(.horizontal, Space.s).padding(.bottom, Space.m)
        }
        if let removed = session.undoable { undoBar(removed, session) }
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

private struct MemoryRowView: View {
    let row: MemoryListModel.Row
    let session: MemorySession
    @Binding var editing: String?
    @State private var hovering = false
    @State private var text = ""
    @State private var original = ""
    @State private var saved = false
    @State private var pending: Task<Void, Never>?
    @FocusState private var focused: Bool

    private var isEditing: Bool { editing == row.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Text(verbatim: row.author).font(Typo.meta).foregroundStyle(Theme.muted)
                Spacer(minLength: Space.s)
                if row.editable && hovering && !isEditing { controls }
            }
            if isEditing { editor } else {
                Text(verbatim: row.text).font(Typo.body).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .clickable(row.editable) { begin() }
            }
            Text(verbatim: row.when).font(Typo.meta).foregroundStyle(Theme.subtle)
        }
        .padding(.horizontal, Space.s).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(hovering || isEditing ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.row))
        .onHover { hovering = $0 }
        .accessibilityElement(children: .contain)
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
