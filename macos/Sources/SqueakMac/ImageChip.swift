import SqueakMacCore
import SwiftUI

/// The one image chip (docs/specs/15-image-chips.md): the thumbnail and the name on a `selected` pill, 22pt, like the
/// composer's. A click opens the picture as a tab of its Pond in Squeak's own viewer (`InlineChipSource.open`), never Quick Look.
struct ImageChip: View {
    let token: InlineAttachments.Token
    let source: InlineChipSource
    @State private var hovering = false

    var body: some View {
        Button { source.open(token) } label: {
            HStack(spacing: 6) {
                Group {
                    if let image = source.thumb(token) {
                        Image(nsImage: image).resizable().scaledToFill()
                    } else {
                        Image(systemName: token.isImage ? "photo" : "doc").font(.system(size: 10)).foregroundStyle(Theme.muted)
                    }
                }
                .frame(width: 16, height: 16)
                .clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
                Text(verbatim: InlineAttachments.chipName(token.name)).font(.system(size: 12)).foregroundStyle(Theme.ink).lineLimit(1)
            }
            .padding(.leading, 4).padding(.trailing, 8).frame(height: 22)
            .background(Theme.selectedStrong.opacity(hovering ? 1 : 0.85), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Theme.lineStrong, lineWidth: 0.5))
            .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .imageHoverPreview(token.isImage ? source.previewURL(token)?.path : nil)
        .help("Show \(token.name)")
        .accessibilityLabel("Picture \(token.name). Press to show")
    }
}
