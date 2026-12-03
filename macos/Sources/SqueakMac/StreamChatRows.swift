import SqueakIcons
import SqueakMacCore
import SwiftUI

/// One chat under an unfolded Stream: its title, its Duck's avatar and name, and the daemon's status for that chat (the working
/// glyph moves only while it works). It draws the Core row and reports the click; it groups and orders nothing.
struct StreamChatRowView: View {
    let chat: StreamChatRow
    let selected: Bool
    let onOpen: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 8) {
                DuckAvatar(sessionId: chat.colourSeed, size: 16).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: chat.title).font(.system(size: 13)).foregroundStyle(selected ? Theme.ink : Theme.muted).lineLimit(1).truncationMode(.tail)
                    Text(verbatim: chat.duckName).font(.system(size: 11)).foregroundStyle(Theme.subtle).lineLimit(1)
                }
                Spacer(minLength: 0)
                if chat.mark != .idle { StreamStateMark(state: chat.mark, slotWidth: 20) }
            }
            .padding(.leading, 40).padding(.trailing, 10)
            .frame(height: 38)
            .sidebarRowWash(selected: selected, hovering: hovering)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .accessibilityLabel("\(chat.title), \(chat.duckName)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .transition(Motion.fold)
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
                Text("New Duck in this Stream").font(.system(size: 13)).foregroundStyle(Theme.muted)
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
