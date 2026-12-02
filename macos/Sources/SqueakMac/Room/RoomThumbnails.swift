import AppKit
import ImageIO
import SqueakMacCore
import SwiftUI
import UniformTypeIdentifiers

// File and picture chips in a Room row (19.8). The chip is `RoomChipPlan`'s fixed size, so a thumbnail arriving later never
// moves the row. A picture's preview is decoded small (ImageIO, 64 px) off the main thread and kept; a file shows the icon of
// its type at once. A click opens through `ImageChipOpen`: Squeak's own viewer as a Pond tab, never Quick Look.

@MainActor
final class RoomThumbnailCache {
    static let shared = RoomThumbnailCache()
    private var thumbs: [String: NSImage] = [:]

    func cached(_ a: RoomAttachment) -> NSImage? { thumbs[a.id] }

    func thumbnail(for a: RoomAttachment, host: NativeHostClient) async -> NSImage? {
        if let t = thumbs[a.id] { return t }
        guard let url = await RoomAttachmentStore.shared.file(for: a, host: host) else { return nil }
        let pixels = RoomChipPlan.thumbPixels
        let image = await Task.detached(priority: .utility) { () -> NSImage? in
            guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
            ]
            guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
            return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
        }.value
        if let image { thumbs[a.id] = image }
        return image
    }
}

/// One attachment as a chip: thumbnail, name, size. Fixed height; the thumbnail slot shows the file icon until a picture's
/// preview is ready.
struct RoomAttachmentChip: View {
    let attachment: RoomAttachment
    let pending: Bool
    let open: () -> Void
    let reveal: () -> Void
    @Environment(AppModel.self) private var model
    @State private var preview: NSImage?

    init(attachment: RoomAttachment, pending: Bool, open: @escaping () -> Void, reveal: @escaping () -> Void) {
        self.attachment = attachment; self.pending = pending; self.open = open; self.reveal = reveal
        _preview = State(initialValue: RoomThumbnailCache.shared.cached(attachment))
    }

    private var icon: NSImage { NSWorkspace.shared.icon(for: UTType(filenameExtension: (attachment.name as NSString).pathExtension) ?? .data) }

    var body: some View {
        Button(action: open) {
            HStack(spacing: RoomChipPlan.gap) {
                thumb
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: attachment.name).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    Text(verbatim: RoomChipPlan.subtitle(attachment)).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(RoomChipPlan.padding)
            .frame(width: RoomChipPlan.maxWidth, height: RoomChipPlan.height, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).disabled(!RoomChipPlan.opens(attachment))
        .contextMenu { if RoomChipPlan.opens(attachment) { Button("Show in Finder", action: reveal) } }
        .help("Open \(attachment.name)")
        .accessibilityLabel(RoomAttachmentText.label(attachment))
        .task(id: attachment.id) {
            guard preview == nil, RoomChipPlan.thumb(for: attachment) == .picture, RoomChipPlan.opens(attachment) else { return }
            preview = await RoomThumbnailCache.shared.thumbnail(for: attachment, host: model.nativeHost)
        }
    }

    private var thumb: some View {
        ZStack {
            if let preview {
                Image(nsImage: preview).resizable().aspectRatio(contentMode: .fill)
            } else {
                Image(nsImage: icon).resizable().padding(4)
            }
        }
        .frame(width: RoomChipPlan.thumbSide, height: RoomChipPlan.thumbSide)
        .clipShape(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        .accessibilityHidden(true)
    }
}
