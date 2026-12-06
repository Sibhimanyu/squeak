import AppKit
import ImageIO
import QuickLookThumbnailing
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "Toolbar popouts", Canvas: a grid of thumbnails (two or three across, `CanvasGrid`), the Duck's name and age under
// each. A picture is made once per file version, off the main thread (ImageIO for an image, Quick Look for a PDF, slide or
// document), and kept; until it arrives the tile shows the kind's icon in the same frame, so a picture arriving never moves
// anything. Plain click and ⌘-click go through `pick` (Stage / pin); the context menu has "Open as tab".

@MainActor
final class ArtifactGridThumbs {
    static let shared = ArtifactGridThumbs()
    /// Decoded size: the tile's width at 2x.
    static let pixels = 320
    private var images: [String: NSImage] = [:]
    private var order: [String] = []
    private var failed: Set<String> = []
    private var inflight: [String: Task<NSImage?, Never>] = [:]

    private func key(_ item: ArtifactItem) -> String { CanvasGrid.cacheKey(path: item.path, modifiedAt: item.modifiedAt, pixels: Self.pixels) }

    func cached(_ item: ArtifactItem) -> NSImage? { images[key(item)] }

    /// The tile's picture, or nil when the kind has none (an icon tile) or the file cannot be read.
    func image(for item: ArtifactItem) async -> NSImage? {
        let source = CanvasGrid.source(for: item.kind)
        guard source != .icon else { return nil }
        let k = key(item)
        if let hit = images[k] { return hit }
        if failed.contains(k) { return nil }
        if let running = inflight[k] { return await running.value }
        let url = URL(fileURLWithPath: item.path), pixels = Self.pixels
        let task = Task<NSImage?, Never> {
            switch source {
            case .imageFile: await Task.detached(priority: .utility) { Self.decode(url, pixels: pixels) }.value
            case .preview: await Self.preview(url, pixels: pixels)
            case .icon: nil
            }
        }
        inflight[k] = task
        let image = await task.value
        inflight[k] = nil
        if let image { remember(image, k) } else { failed.insert(k) }
        return image
    }

    private func remember(_ image: NSImage, _ k: String) {
        images[k] = image
        order.append(k)
        if order.count > 240 { for old in order.prefix(80) { images[old] = nil }; order.removeFirst(80) }
    }

    nonisolated private static func decode(_ url: URL, pixels: Int) -> NSImage? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }

    nonisolated private static func preview(_ url: URL, pixels: Int) async -> NSImage? {
        let request = QLThumbnailGenerator.Request(
            fileAt: url, size: CGSize(width: pixels / 2, height: pixels / 2), scale: 2, representationTypes: .thumbnail)
        guard let rep = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) else { return nil }
        return NSImage(cgImage: rep.cgImage, size: NSSize(width: rep.cgImage.width, height: rep.cgImage.height))
    }
}

/// One artifact as a tile: the picture in a 4:3 frame, its name, how long ago it changed.
struct CanvasTile: View {
    let item: ArtifactItem
    let width: CGFloat
    let action: () -> Void
    let openAsTab: () -> Void
    /// Set by a snapshot, which has no files to read.
    var preset: NSImage?
    @State private var picture: NSImage?
    @State private var hovering = false

    var body: some View {
        let height = CGFloat(CanvasGrid.thumbHeight(tileWidth: Double(width)))
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                ZStack {
                    Theme.selected
                    if let image = picture ?? preset ?? ArtifactGridThumbs.shared.cached(item) {
                        Image(nsImage: image).resizable().scaledToFill().frame(width: width, height: height).clipped()
                    } else {
                        Lucide(item.kind.lucide, size: 24, color: Theme.muted)
                    }
                }
                .frame(width: width, height: height)
                .clipShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(hovering ? Theme.lineStrong : Theme.line))
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: item.name).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    Text(verbatim: CanvasGrid.ageLine(item.modifiedAt)).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
                }
                .frame(width: width, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .contextMenu { Button("Open as tab", action: openAsTab) }
        .accessibilityLabel("\(item.name), \(CanvasGrid.ageLine(item.modifiedAt))")
        .task(id: item.path + "\(item.modifiedAt.timeIntervalSince1970)") {
            guard picture == nil, preset == nil else { return }
            picture = await ArtifactGridThumbs.shared.image(for: item)
        }
    }
}

/// A group's tiles, laid out in rows of the grid's column count.
struct CanvasTileRows: View {
    let items: [ArtifactItem]
    let width: CGFloat
    let pick: (ArtifactItem) -> Void
    let openAsTab: (ArtifactItem) -> Void
    var presets: [String: NSImage] = [:]

    var body: some View {
        let columns = CanvasGrid.columns(width: Double(width))
        let tile = CGFloat(CanvasGrid.tileWidth(width: Double(width), columns: columns))
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(CanvasGrid.rows(items, columns: columns).enumerated()), id: \.offset) { _, row in
                HStack(alignment: .top, spacing: CGFloat(CanvasGrid.gap)) {
                    ForEach(row) { item in
                        CanvasTile(item: item, width: tile, action: { pick(item) }, openAsTab: { openAsTab(item) }, preset: presets[item.path])
                    }
                }
            }
        }
        .padding(.horizontal, CGFloat(CanvasGrid.sidePadding))
    }
}

/// The search row at the top of the Canvas popout: a field and a hairline under it.
struct PopoutSearchField: View {
    let prompt: String
    @Binding var text: String

    var body: some View {
        HStack(spacing: Space.s) {
            Lucide(.search, size: 13, color: Theme.muted)
            TextField(prompt, text: $text).textFieldStyle(.plain).font(Typo.body).accessibilityLabel(prompt)
            if !text.isEmpty {
                Button { text = "" } label: { Lucide(.x, size: 12, color: Theme.muted).frame(width: 20, height: 20) }
                    .buttonStyle(.squeakPlain).accessibilityLabel("Clear the search")
            }
        }
        .padding(.horizontal, Space.m).frame(height: 36)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }
}

/// The Canvas popout's scrolling list: each Duck's group as a grid under its name, then the Pond's Shelf. Drawn by the popout and
/// the offscreen shot alike.
struct CanvasPopoutList: View {
    let groups: [ArtifactGroup]
    let shelf: [ShelfItem]
    let pick: (ArtifactItem) -> Void
    let openAsTab: (ArtifactItem) -> Void
    let openCard: (String) -> Void
    var presets: [String: NSImage] = [:]
    /// The list's width, which decides two columns or three (`CanvasGrid.columns`).
    @State private var width = CGFloat(PopoutSize.desired(.artifacts).width)

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(groups) { group in
                    sectionHeader(group.title)
                    CanvasTileRows(items: group.items, width: width, pick: pick, openAsTab: openAsTab, presets: presets)
                }
                if !shelf.isEmpty {
                    sectionHeader(RoomShelf.header(shelf.count))
                    VStack(spacing: 2) {
                        ForEach(shelf) { item in ShelfRow(item: item, openCard: openCard) }
                    }
                    .padding(.horizontal, Space.s)
                }
            }
            .padding(.bottom, Space.m)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(verbatim: title).font(Typo.meta).fontWeight(.semibold).foregroundStyle(Theme.muted).lineLimit(1)
            .padding(.horizontal, Space.m).padding(.top, Space.m).padding(.bottom, Space.s)
            .accessibilityAddTraits(.isHeader)
    }
}
