import SqueakMacCore
import SwiftUI

// Slice 19.6: the typing line above the composer. Drawing only: `RoomPresence` words it; with no signal source it is empty and
// draws nothing, so the Room is exactly as it was.

struct RoomTypingLine: View {
    let names: [String]
    var body: some View {
        if let line = RoomPresence.typingLine(names) {
            Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isStaticText)
        }
    }
}
