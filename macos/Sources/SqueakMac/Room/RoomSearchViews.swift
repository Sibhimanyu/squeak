import SqueakIcons
import SqueakMacCore
import SwiftUI

// ⌘F in the Room (19.8): an inline bar at the top of the Room, and a quiet mark on the rows it finds. What matches, the order
// and the words are `RoomSearch` (Core); this file only draws them. Search covers the messages the Room has loaded.

@MainActor @Observable
final class RoomSearchModel {
    var isOpen = false
    var query = ""
    /// The match the Room is scrolled to (a message's or a card's id).
    var activeId: String?
    /// Bumped to put the caret back in the field (⌘F again while the bar is open).
    var focusToken = 0

    func open() { isOpen = true; focusToken += 1 }
    func close() { isOpen = false; query = ""; activeId = nil }
    func step(_ matches: [RoomSearchMatch], forward: Bool) { activeId = RoomSearch.step(from: activeId, in: matches, forward: forward) }
}

/// Which rows the search found and which one is active; read by `roomSearchMark`.
struct RoomSearchMarks: Equatable {
    var found: Set<String> = []
    var active: String?
}

extension EnvironmentValues {
    @Entry var roomSearchMarks = RoomSearchMarks()
}

extension View {
    /// Gives a row the id the search scrolls to and, when it is found, a tint (stronger and outlined when it is the active one).
    func roomSearchMark(_ id: String) -> some View { modifier(RoomSearchMark(id: id)) }
}

private struct RoomSearchMark: ViewModifier {
    let id: String
    @Environment(\.roomSearchMarks) private var marks
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let found = marks.found.contains(id), active = marks.active == id
        content
            .background(
                RoundedRectangle(cornerRadius: Radius.row, style: .continuous)
                    .fill(Theme.info.opacity(active ? 0.22 : found ? 0.11 : 0))
                    .overlay(RoundedRectangle(cornerRadius: Radius.row, style: .continuous).strokeBorder(Theme.info.opacity(active ? 0.6 : 0)))
            )
            .animation(reduceMotion ? nil : Motion.quick, value: active)
            .id(id)
    }
}

/// The bar: field, "2 of 5", previous and next, close. Return steps forward, ⇧Return back, Esc closes and clears.
struct RoomSearchBar: View {
    @Bindable var search: RoomSearchModel
    let matches: [RoomSearchMatch]
    @FocusState private var focused: Bool

    private var count: String { RoomSearch.countText(active: search.activeId, in: matches, query: search.query) }
    private var empty: Bool { matches.isEmpty && !RoomSearch.needle(search.query).isEmpty }

    var body: some View {
        HStack(spacing: 8) {
            Lucide(.search, size: 13, color: Theme.muted).accessibilityHidden(true)
            TextField(RoomSearch.placeholder, text: $search.query)
                .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(Theme.ink)
                .focused($focused).accessibilityLabel(RoomSearch.placeholder).help(RoomSearch.coverage)
                .onKeyPress(.return, phases: .down) { press in search.step(matches, forward: !press.modifiers.contains(.shift)); return .handled }
                .onKeyPress(.escape) { search.close(); return .handled }
                .onKeyPress(.upArrow) { search.step(matches, forward: false); return .handled }
                .onKeyPress(.downArrow) { search.step(matches, forward: true); return .handled }
            Text(verbatim: empty ? RoomSearch.emptyLine : count).font(.system(size: 12)).foregroundStyle(empty ? Theme.warning : Theme.muted)
                .lineLimit(1).fixedSize().accessibilityLabel(empty ? RoomSearch.emptyLine : count)
            stepButton(.chevronUp, "Previous match", forward: false)
            stepButton(.chevronDown, "Next match", forward: true)
            Button { search.close() } label: { Lucide(.x, size: 12, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle()) }
                .buttonStyle(.squeakPlain).help("Close search  Esc").accessibilityLabel("Close search")
        }
        .padding(.horizontal, 12).frame(height: Metrics.pill + 4)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
        .padding(.horizontal, Metrics.readingInset).padding(.top, Space.s)
        .frame(maxWidth: Metrics.readingColumn + 2 * Metrics.readingInset).frame(maxWidth: .infinity)
        .onAppear { focused = true }
        .onChange(of: search.focusToken) { focused = true }
        .onChange(of: matches) { search.activeId = RoomSearch.reconcile(active: search.activeId, in: matches) }
        .onChange(of: search.query) { search.activeId = RoomSearch.reconcile(active: nil, in: matches) }
    }

    private func stepButton(_ icon: LucideName, _ label: String, forward: Bool) -> some View {
        Button { search.step(matches, forward: forward) } label: {
            Lucide(icon, size: 12, color: matches.isEmpty ? Theme.subtle : Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).disabled(matches.isEmpty).help(label + (forward ? "  Return" : "  \u{21E7}Return")).accessibilityLabel(label)
    }
}
