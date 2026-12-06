import SqueakIcons
import SqueakMacCore
import SwiftUI

/// One Duck under an unfolded Stream in the sidebar: its avatar, its name, what it is doing (and its chat's title), and the
/// mark only while it works or needs you. It draws the Core row (`StreamDucks`) and reports the click; it orders nothing.
struct StreamDuckRowView: View {
    let duck: StreamDuckRow
    let selected: Bool
    let onOpen: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 8) {
                DuckAvatar(sessionId: duck.colourSeed, size: 16).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: duck.name).font(.system(size: 13)).foregroundStyle(selected ? Theme.ink : Theme.muted).lineLimit(1).truncationMode(.tail)
                    Text(verbatim: StreamDuckWords.second(duck)).font(.system(size: 11)).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 0)
                if duck.mark != .idle { StreamStateMark(state: duck.mark, slotWidth: 20) }
            }
            .padding(.leading, 40).padding(.trailing, 10)
            .frame(height: 38)
            .sidebarRowWash(selected: selected, hovering: hovering)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .disabled(duck.key == nil)
        .opacity(duck.key == nil ? 0.7 : 1)
        .onHover { hovering = $0 }
        .help(duck.key == nil ? "\(duck.name) works on another Mac" : "Open \(duck.name)\u{2019}s chat")
        .accessibilityLabel("\(duck.name), \(duck.statusText())")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .transition(Motion.fold)
    }
}

enum StreamDuckWords {
    /// Second line of a sidebar row: the status, then the chat's title.
    static func second(_ duck: StreamDuckRow) -> String {
        [duck.statusText(), duck.chatTitle].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
    }
}

/// "New Duck in this Stream": the last row of an unfolded Stream.
struct StreamNewDuckRow: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Lucide(.plus, size: 14, color: Theme.muted).frame(width: 16, height: 16)
                Text(verbatim: StreamDucks.newDuckTitle).font(.system(size: 13)).foregroundStyle(Theme.muted)
                Spacer(minLength: 0)
            }
            .padding(.leading, 40).padding(.trailing, 10)
            .frame(height: 34)
            .sidebarRowWash(selected: false, hovering: hovering)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .transition(Motion.fold)
    }
}

/// A Stream's Ducks in a popover (the Dashboard's Streams rail), in the one popover style (`SqueakPopover`): 34pt rows, a
/// subtle fill under the pointer, an inset separator, regular text. A click on a Duck routes to its current chat; a Stream with
/// no Ducks shows only the last row.
struct StreamDucksPopover: View {
    let ducks: [StreamDuckRow]
    let title: String
    let onOpen: (StreamDuckRow) -> Void
    let onNewDuck: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(ducks) { duck in PopoverDuckRow(duck: duck) { onOpen(duck) } }
            }
            if !ducks.isEmpty { PopoverSeparator().padding(.vertical, 4) }
            PopoverRow(action: onNewDuck) {
                HStack(spacing: 10) {
                    Lucide(.plus, size: 14, color: Theme.muted).frame(width: 24, height: 24)
                    Text(verbatim: StreamDucks.newDuckTitle)
                }
            }
            .padding(.horizontal, 0)
        }
        .padding(PopoverStyle.inset).frame(width: 300, alignment: .leading)
        .accessibilityLabel(title)
    }
}

private struct PopoverDuckRow: View {
    let duck: StreamDuckRow
    let action: () -> Void

    var body: some View {
        PopoverRow(detail: duck.statusText(), disabled: duck.key == nil, action: action) {
            HStack(spacing: 10) {
                DuckAvatar(sessionId: duck.colourSeed, size: 24).accessibilityHidden(true)
                Text(verbatim: duck.name)
                if duck.mark == .working { WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark) }
                else if duck.mark == .waiting { StatusMark(kind: .waiting(count: nil), color: Theme.warning, size: 12) }
                else if duck.mark == .failed { StatusMark(kind: .failed, color: Theme.negative, size: 12) }
            }
        }
        .help(duck.key == nil ? "\(duck.name) works on another Mac" : "Open \(duck.name)\u{2019}s chat")
        .accessibilityLabel("\(duck.name), \(duck.statusText())")
    }
}
