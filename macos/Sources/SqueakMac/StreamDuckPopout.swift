import SqueakIcons
import SqueakMacCore
import SwiftUI

/// "Which Duck?" (11.4b, mock `streams-and-images` frame 2): the popout a Stream row opens when it holds two or more Ducks, or
/// none. It draws the Ducks the Core decision gave it, each with its status, then "New Duck in this Stream". It decides and
/// starts nothing: both choices go back to the sidebar. The working glyph moves only on a Duck that is working.
struct StreamDuckPopout: View {
    /// Empty: only "New Duck in this Stream" shows, with no heading.
    let ducks: [StreamDuck]
    let onOpen: (StreamDuck) -> Void
    let onNewDuck: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !ducks.isEmpty {
                Text("Which Duck?").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.subtle)
                    .padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 4)
                ForEach(ducks) { duck in PopoutRow(action: { onOpen(duck) }) { duckRow(duck) } }
                Rectangle().fill(Theme.line).frame(height: 1).padding(.horizontal, 2).padding(.vertical, 4)
            }
            PopoutRow(action: onNewDuck) {
                Lucide(.plus, size: 14, color: Theme.ink).frame(width: 22, height: 22)
                Text("New Duck in this Stream").foregroundStyle(Theme.ink)
            }
        }
        .font(.system(size: 13))
        .padding(6).frame(width: ducks.isEmpty ? 240 : 268)
    }

    @ViewBuilder private func duckRow(_ duck: StreamDuck) -> some View {
        DuckAvatar(sessionId: duck.colourSeed, size: 22).accessibilityHidden(true)
        Text(verbatim: duck.name).fontWeight(.semibold).foregroundStyle(Theme.ink).lineLimit(1)
        Spacer(minLength: 8)
        if duck.mark != .idle { StreamStateMark(state: duck.mark, slotWidth: 20) }
        if let line = duck.statusLine { Text(verbatim: line).font(.system(size: 11.5)).foregroundStyle(Theme.muted).lineLimit(1) }
    }
}

/// One 38-point popout row with the sidebar's hover wash; a real button, so it shows the hand.
private struct PopoutRow<Content: View>: View {
    let action: () -> Void
    @ViewBuilder let content: Content
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) { content }
                .padding(.horizontal, 8).frame(height: 38).frame(maxWidth: .infinity, alignment: .leading)
                .sidebarRowWash(selected: false, hovering: hovering)
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
    }
}
