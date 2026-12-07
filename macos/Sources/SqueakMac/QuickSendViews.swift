import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The quick-send popup (double-tap Control), drawn from the approved mock (ushuaia/.context/mocks/quick-send, stills 01 to 10). One opaque
// surface in the one popover style (DESIGN.md "The one popover style"): the raised colour, a 1pt line, a 10pt radius, a soft shadow, no
// blur, no glow. It sends only to a Pond's Room. Every rule it follows is in `QuickSendFlow.swift` (Core); this places the pieces.

/// What the popup's buttons do. The live view fills it in; a still leaves it empty.
struct QuickSendActions {
    var send: () -> Void = {}
    var sendAndOpen: () -> Void = {}
    var openRoom: () -> Void = {}
    var attachScreen: (_ region: Bool) -> Void = { _ in }
    var attachFiles: () -> Void = {}
    var remove: (UUID) -> Void = { _ in }
    var togglePondPicker: () -> Void = {}
    var pickPond: (String) -> Void = { _ in }
    var pickMention: (QuickSendMentions.Row) -> Void = { _ in }
    var dictate: () -> Void = {}
}

enum QuickSendMetrics {
    static let width: CGFloat = 600
    static let radius: CGFloat = 10
    /// Room around the surface for its soft shadow (and for the lists that hang past its edge).
    static let margin: CGFloat = 48
    static var windowWidth: CGFloat { width + margin * 2 }
    static let mentionListWidth: CGFloat = 310
    /// The text area's least height in lines of 22: two at rest (stills 01, 03, 06), five while the @ list is open so the list
    /// sits over empty text area, above the footer (still 02).
    static func fieldMinLines(listOpen: Bool) -> Int { listOpen ? 5 : 2 }
    static let footerHeight: CGFloat = 36
    /// The @ list never starts left of this, so it clears the footer's "Esc Close".
    static let mentionListMinX: CGFloat = 360
    static let pondListWidth: CGFloat = 300
}

/// The mock's yellow Send, its disabled state and its keycap.
private enum QuickSendLook {
    static let yellow = Color(nsColor: NSColor(hex: Tokens.duck))
    static let onYellow = Color(nsColor: NSColor(hex: Tokens.duckOutline))
}

struct QuickSendSurface<Field: View>: View {
    let state: QuickState
    var actions = QuickSendActions()
    /// The notification's card (a question, an approval or a done row), drawn by the caller with the Room's own views.
    var taskSection: AnyView?
    @ViewBuilder var field: () -> Field
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: QuickSendMetrics.radius, style: .continuous) }

    var body: some View {
        content
            .frame(width: QuickSendMetrics.width)
            .background(Theme.surfaceRaised, in: shape)
            .clipShape(shape)
            .overlay { shape.strokeBorder(Theme.line, lineWidth: 1).allowsHitTesting(false) }
            .shadow(color: .black.opacity(0.35), radius: 14, y: 4)
            .shadow(color: .black.opacity(0.28), radius: 30, y: 14)
            // The lists are drawn outside the surface's clip, so they may hang past its edge; the window keeps room for them.
            .overlayPreferenceValue(QuickControlsKey.self) { anchor in
                GeometryReader { g in lists(controls: anchor.map { g[$0] }) }
            }
            .padding(.bottom, state.listOverhang)
    }

    @ViewBuilder private var content: some View {
        if let sent = state.sent {
            sentRow(sent)
        } else if case .acted(let stamp) = state.taskPhase {
            actedRow(stamp)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if state.hasTask { taskBlock } else { headerRow }
                composer
                footer
            }
        }
    }

    // MARK: Header

    /// The one place "Open <Pond> Room" lives in every state: its own row, never over the text.
    private var openLink: some View {
        Button(action: actions.openRoom) {
            HStack(spacing: 5) {
                Text(verbatim: "Open \(state.pondName) Room").font(.system(size: 12))
                Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .medium))
            }
            .foregroundStyle(Theme.muted).padding(.horizontal, 8).frame(height: 26).contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).pointerHand()
        .accessibilityLabel("Open \(state.pondName) Room")
    }

    private var headerRow: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            openLink
        }
        .padding(.top, 8).padding(.trailing, 10).frame(height: 38, alignment: .top)
    }

    private var taskBlock: some View {
        VStack(alignment: .leading, spacing: 0) {
            taskHeader
            if let taskSection { taskSection.padding(.top, 9).padding(.trailing, 18) }
        }
        .padding(.leading, 18).padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .leading) { if state.taskNeedsYou { Rectangle().fill(Theme.warning).frame(width: 3) } }
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private var taskHeader: some View {
        HStack(spacing: 10) {
            if let t = state.task {
                DuckAvatar(sessionId: t.colourSeed ?? t.sessionId, size: 28)
                Text(verbatim: t.duckName).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
                Text(verbatim: t.subtitle).font(.system(size: 13)).foregroundStyle(Theme.muted).lineLimit(1)
            }
            Spacer(minLength: 8)
            openLink.padding(.trailing, -8)
        }
        .padding(.top, 12).padding(.trailing, 10)
    }

    // MARK: Composer

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            field().padding(.horizontal, 14).padding(.top, state.hasTask ? 8 : 0)
            if !state.attachments.chips.isEmpty { chipRow.padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 4) }
            if let e = state.notice {
                Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 18).padding(.top, 6)
            }
            controls
        }
    }

    private var chipRow: some View {
        HStack(spacing: 10) {
            ForEach(state.attachments.chips) { chip in
                if chip.kind == .screen { screenChip(chip) } else { fileChip(chip) }
            }
            Spacer(minLength: 0)
        }
    }

    private func screenChip(_ chip: QuickSendChip) -> some View {
        let source = chip.label.components(separatedBy: " \u{00B7} ").dropFirst().first ?? chip.label
        return ZStack(alignment: .topLeading) {
            if let data = chip.thumbnail, let image = NSImage(data: data) {
                Image(nsImage: image).resizable().scaledToFill().frame(width: 84, height: 56).clipped()
            } else {
                Theme.surface
            }
            Text(verbatim: source).font(.system(size: 10)).foregroundStyle(.white).padding(.horizontal, 5).frame(height: 14)
                .background(Color(red: 0.08, green: 0.07, blue: 0.06).opacity(0.78), in: RoundedRectangle(cornerRadius: 4))
                .frame(width: 84, height: 56, alignment: .bottomLeading).padding(.leading, 4).padding(.bottom, 4)
            Button { actions.remove(chip.id) } label: {
                Image(systemName: "xmark").font(.system(size: 7, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 16, height: 16).background(Color(red: 0.08, green: 0.07, blue: 0.06).opacity(0.78), in: Circle())
            }
            .buttonStyle(.squeakPlain).help("Remove").accessibilityLabel("Remove \(chip.label)")
            .frame(width: 84, height: 56, alignment: .topTrailing).padding(.top, 4).padding(.trailing, -4)
        }
        .frame(width: 84, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.lineStrong) }
        .accessibilityElement(children: .contain).accessibilityLabel(chip.label)
    }

    private func fileChip(_ chip: QuickSendChip) -> some View {
        HStack(spacing: 8) {
            Lucide(.file, size: 14, color: Theme.muted)
            Text(verbatim: chip.name).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
            Text(verbatim: chip.sizeLabel).font(.system(size: 12)).foregroundStyle(Theme.muted)
            Button { actions.remove(chip.id) } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(Theme.muted).frame(width: 18, height: 18).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Remove").accessibilityLabel("Remove \(chip.name)")
        }
        .padding(.leading, 9).padding(.trailing, 6).frame(height: 32)
        .background(Theme.selected, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.line) }
        .accessibilityElement(children: .contain).accessibilityLabel("\(chip.name), \(chip.sizeLabel)")
    }

    // MARK: Controls

    private var controls: some View {
        HStack(spacing: 4) {
            pondChip
            Button(action: actions.attachFiles) {
                Lucide(.paperclip, size: 15, color: Theme.muted).frame(width: 30, height: 30).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Attach files").accessibilityLabel("Attach files")
            screenButton
            Button(action: actions.dictate) {
                Lucide(.mic, size: 15, color: Theme.muted).frame(width: 30, height: 30).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Dictate").accessibilityLabel("Dictate a message")
            Spacer(minLength: 8)
            sendButton
        }
        .padding(.leading, 10).padding(.trailing, 10).padding(.top, 8).padding(.bottom, 10)
        .anchorPreference(key: QuickControlsKey.self, value: .bounds) { $0 }
    }

    private var pondChip: some View {
        Button(action: actions.togglePondPicker) {
            HStack(spacing: 6) {
                QuickPondMark(name: state.pondName, tint: state.pondTint, icon: state.pondIcon, size: 20)
                Text(verbatim: "\(state.pondName) Room").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                Lucide(.chevronDown, size: 11, color: Theme.subtle)
            }
            .padding(.leading, 7).padding(.trailing, 8).frame(height: 30)
            .background(state.pondPickerOpen ? Theme.selectedStrong : Theme.selected, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).padding(.trailing, 6)
        .accessibilityLabel("Sending to the \(state.pondName) Room. Press to choose another Pond")
    }

    private var screenButton: some View {
        let attached = state.attachments.chips.contains { $0.kind == .screen }
        return Button {
            actions.attachScreen(NSEvent.modifierFlags.contains(.shift))
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "camera").font(.system(size: 13)).frame(width: 15, height: 15)
                Text(verbatim: attached ? "Screen attached" : "Attach screen").font(.system(size: 13))
                if attached { Lucide(.check, size: 13, color: Theme.success) }
            }
            .foregroundStyle(attached ? Theme.ink : Theme.muted).padding(.horizontal, 9).frame(height: 30)
            .background(attached ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).disabled(state.capturing)
        .help("Capture the window behind this one. Hold Shift to drag an area.")
        .accessibilityLabel(attached ? "Screen attached. Press to attach another" : "Attach screen. Hold Shift to pick an area")
    }

    private var sendButton: some View {
        let on = state.canSend
        return Button(action: actions.send) {
            HStack(spacing: 8) {
                Text(verbatim: "Send").font(.system(size: 13, weight: .semibold))
                Image(systemName: "return").font(.system(size: 9, weight: .semibold))
                    .frame(width: 19, height: 19)
                    .background(on ? QuickSendLook.onYellow.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 5))
                    .overlay { if !on { RoundedRectangle(cornerRadius: 5).strokeBorder(Theme.line) } }
            }
            .foregroundStyle(on ? QuickSendLook.onYellow : Theme.subtle)
            .padding(.leading, 13).padding(.trailing, 8).frame(height: 32)
            .background(on ? QuickSendLook.yellow : Theme.selectedStrong, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).disabled(!on).accessibilityLabel("Send")
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 18) {
            keyHint(["\u{21A9}"], "Send")
            keyHint(["\u{2318}\u{21A9}"], "Send and open Room")
            keyHint(["Esc"], "Close")
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).frame(height: 36)
        .background(Theme.surface)
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private func keyHint(_ keys: [String], _ words: String) -> some View {
        HStack(spacing: 7) {
            ForEach(keys, id: \.self) { QuickKeycap(text: $0) }
            Text(verbatim: words).font(.system(size: 12)).foregroundStyle(Theme.muted)
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Sent, acted

    private func sentRow(_ sent: QuickState.Sent) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.success)
                .frame(width: 22, height: 22).background(Theme.success.opacity(0.2), in: Circle())
            HStack(spacing: 7) {
                Text(verbatim: "Sent to").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink)
                QuickPondMark(name: sent.pondName, tint: sent.tint, icon: sent.icon, size: 20)
                Text(verbatim: "\(sent.pondName) Room").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink)
                if let line = sent.line { Text(verbatim: "\u{00B7} \(line)").font(.system(size: 13)).foregroundStyle(Theme.muted) }
            }
            .lineLimit(1)
            Spacer(minLength: 8)
            Button(action: actions.openRoom) {
                HStack(spacing: 7) {
                    Text(verbatim: "Open \(sent.pondName) Room").font(.system(size: 13, weight: .semibold))
                    Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .semibold))
                }
                .foregroundStyle(Theme.info).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).pointerHand()
        }
        .padding(.leading, 18).padding(.trailing, 16).frame(height: 60)
        .overlay(alignment: .bottom) { drain }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sent to the \(sent.pondName) Room")
    }

    private func actedRow(_ stamp: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            taskHeader.padding(.leading, 18)
            HStack(spacing: 8) {
                Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.success)
                Text(verbatim: stampHead(stamp)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink)
                if let tail = stampTail(stamp) { Text(verbatim: "\u{00B7} \(tail)").font(.system(size: 13)).foregroundStyle(Theme.muted) }
            }
            .padding(.leading, 8).padding(.trailing, 12).frame(height: 30)
            .background(Theme.success.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.success.opacity(0.45)) }
            .padding(.top, 12).padding(.leading, 38 + 18).padding(.bottom, 18)
        }
        .padding(.leading, 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { drain }
        .accessibilityElement(children: .contain).accessibilityLabel(stamp)
    }

    private func stampHead(_ s: String) -> String { s.components(separatedBy: " \u{00B7} ").first ?? s }
    private func stampTail(_ s: String) -> String? { s.components(separatedBy: " \u{00B7} ").dropFirst().first }

    /// The hairline that drains while the confirmation waits to close (about 1.5 s).
    private var drain: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.line)
                Capsule().fill(Theme.lineStrong).frame(width: g.size.width * state.drainFraction)
            }
        }
        .frame(height: 2).padding(.horizontal, 12).accessibilityHidden(true)
    }

    // MARK: Lists (the @ autocomplete, the Pond picker)

    @ViewBuilder private func lists(controls: CGRect?) -> some View {
        if state.pondPickerOpen, let controls { pondPicker.offset(x: 10, y: controls.minY + 40) }
        if !state.mentionRows.isEmpty {
            // Just under the caret line, over the empty text area; it starts right of the footer's "Esc Close" so that stays readable.
            mentionList.offset(x: max(state.mentionAt.x - 14, QuickSendMetrics.mentionListMinX), y: state.mentionAt.y + 6)
        }
    }

    private var mentionList: some View {
        let rows = state.mentionRows
        let ducks = rows.filter { $0.kind == .duck }
        let people = rows.filter { $0.kind == .member }
        return VStack(spacing: 0) {
            ForEach(ducks) { mentionRow($0, selected: rows.firstIndex(of: $0) == state.mentionIndex) }
            if !ducks.isEmpty, !people.isEmpty { Rectangle().fill(Theme.line).frame(height: 1).padding(.horizontal, 9).padding(.vertical, 5) }
            ForEach(people) { mentionRow($0, selected: rows.firstIndex(of: $0) == state.mentionIndex) }
        }
        .padding(6).frame(width: QuickSendMetrics.mentionListWidth)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.35), radius: 14, y: 4)
        .accessibilityElement(children: .contain).accessibilityLabel("People and Ducks you can mention")
    }

    private func mentionRow(_ row: QuickSendMentions.Row, selected: Bool) -> some View {
        Button { actions.pickMention(row) } label: {
            HStack(spacing: 9) {
                if row.kind == .duck { DuckAvatar(sessionId: row.colourSeed ?? row.name, size: 20) }
                else { PersonAvatar(name: row.name, size: 20, tintId: PersonTint.id(forName: row.name, in: []), round: true) }
                Text(verbatim: row.name).font(.system(size: 13)).foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    if row.working { PixelGlyphMark(size: 11) }
                    Text(verbatim: row.status).font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
            }
            .padding(.horizontal, 9).frame(height: 34)
            .background(selected ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .accessibilityLabel("\(row.name), \(row.status)")
    }

    private var pondPicker: some View {
        let rows = state.pondRows
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Lucide(.search, size: 14, color: Theme.subtle)
                if state.pondQueryStatic {
                    Text(verbatim: state.pondQuery.isEmpty ? "Search Ponds" : state.pondQuery).font(.system(size: 13)).foregroundStyle(state.pondQuery.isEmpty ? Theme.subtle : Theme.ink)
                    Spacer(minLength: 0)
                } else {
                    QuickSearchField(text: Binding(get: { state.pondQuery }, set: { state.pondQuery = $0 }), placeholder: "Search Ponds")
                }
            }
            .padding(.horizontal, 9).frame(height: 34)
            Rectangle().fill(Theme.line).frame(height: 1).padding(.horizontal, 9).padding(.bottom, 5)
            if rows.isEmpty {
                Text(verbatim: "No Pond called \u{201C}\(state.pondQuery)\u{201D}").font(.system(size: 13)).foregroundStyle(Theme.muted)
                    .padding(.horizontal, 9).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            }
            ForEach(rows) { row in
                let current = row.pond.id == state.pondId
                Button { actions.pickPond(row.pond.id) } label: {
                    HStack(spacing: 9) {
                        QuickPondMark(name: row.pond.name, tint: state.tint(row.pond.id), icon: state.icon(row.pond.id, row.pond.name), size: 20)
                        Text(verbatim: row.pond.name).font(.system(size: 13)).foregroundStyle(Theme.ink)
                        Spacer(minLength: 8)
                        if current { Lucide(.check, size: 14, color: Theme.ink) }
                        else { Text(verbatim: row.age).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                    }
                    .padding(.horizontal, 9).frame(height: 34)
                    .background(row.pond.id == state.pondHighlight ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityAddTraits(current ? .isSelected : [])
                .accessibilityLabel(row.pond.name + (current ? ", current" : ", " + row.age))
            }
        }
        .padding(6).frame(width: QuickSendMetrics.pondListWidth)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.35), radius: 14, y: 4)
    }
}

// MARK: Small pieces

/// The Pond's icon: its own picture when it has one, else its first letter on its tint (as the sidebar draws it).
struct QuickPondMark: View {
    let name: String
    let tint: Color
    var icon: NSImage?
    var size: CGFloat = 20

    var body: some View {
        Group {
            if let icon {
                Image(nsImage: icon).resizable().scaledToFill()
            } else {
                Text(String(name.prefix(1)).uppercased()).font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(Theme.ink)
                    .frame(width: size, height: size).background(tint)
            }
        }
        .frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)).accessibilityHidden(true)
    }
}

/// A keycap: 19pt, a 1pt border and a heavier foot, 11pt text.
struct QuickKeycap: View {
    let text: String
    var body: some View {
        Text(verbatim: text).font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.muted)
            .padding(.horizontal, 5).frame(minWidth: 19, minHeight: 19)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            .overlay(alignment: .bottom) {
                RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(Theme.lineStrong, lineWidth: 1)
                    .overlay(alignment: .bottom) { Rectangle().fill(Theme.lineStrong).frame(height: 1).padding(.horizontal, 2).offset(y: 0.5) }
            }
            .accessibilityHidden(true)
    }
}

/// The three-by-five pixel mark of a Duck at work, quiet and static (the one animated mark is in the cards).
struct PixelGlyphMark: View {
    var size: CGFloat = 11
    var body: some View {
        let cell = size / 5
        VStack(spacing: 1) {
            ForEach(0..<3, id: \.self) { row in
                HStack(spacing: 1) {
                    ForEach(0..<5, id: \.self) { col in
                        Rectangle().fill(Theme.working.opacity((row * 5 + col) % 3 == 0 ? 0.95 : ((row * 5 + col) % 4 == 1 ? 0.6 : 0.35)))
                            .frame(width: cell, height: cell)
                    }
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// Where the controls row sits in the surface: the Pond picker opens under it.
private struct QuickControlsKey: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = nextValue() ?? value }
}

/// The Pond picker's search box: a plain field that takes the keyboard when the list opens.
struct QuickSearchField: NSViewRepresentable {
    @Binding var text: String
    var placeholder: String

    func makeNSView(context: Context) -> NSTextField {
        let f = NSTextField()
        f.isBordered = false
        f.drawsBackground = false
        f.focusRingType = .none
        f.font = .systemFont(ofSize: 13)
        f.placeholderString = placeholder
        f.delegate = context.coordinator
        f.setAccessibilityLabel(placeholder)
        DispatchQueue.main.async { f.window?.makeFirstResponder(f) }
        return f
    }

    func updateNSView(_ f: NSTextField, context: Context) {
        if f.stringValue != text { f.stringValue = text }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, NSTextFieldDelegate {
        var parent: QuickSearchField
        init(_ p: QuickSearchField) { parent = p }
        func controlTextDidChange(_ n: Notification) {
            if let f = n.object as? NSTextField { parent.text = f.stringValue }
        }
    }
}
