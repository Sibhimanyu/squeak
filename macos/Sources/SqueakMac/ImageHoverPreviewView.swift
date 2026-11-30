import AppKit
import ImageIO
import SqueakMacCore
import SwiftUI

// The hover preview of an image chip (docs/specs/15-image-chips.md, mock 4a): a small raised card above the chip after
// ImageHoverPreview.delay. It is a lightweight overlay, not a SwiftUI `.popover`: a popover is its own window and can take key
// status or dismiss on the next click, and DESIGN.md keeps popovers on `surface-raised` with the float shadow, which the card
// draws itself. The card never takes hits, so it cannot steal focus or block a click on the chip.

/// A picture's thumbnail and its real pixel size, read off the main thread and kept per path.
struct HoverImage: @unchecked Sendable {
    let image: NSImage
    let pixelWidth: Int
    let pixelHeight: Int
}

enum HoverImageCache {
    private final class Box { let value: HoverImage; init(_ v: HoverImage) { value = v } }
    private nonisolated(unsafe) static let cache = NSCache<NSString, Box>()

    static func cached(_ path: String) -> HoverImage? { cache.object(forKey: path as NSString)?.value }

    /// The thumbnail (at most twice the card's width, for retina) and the file's pixel dimensions, via ImageIO.
    static func load(_ path: String) async -> HoverImage? {
        if let hit = cached(path) { return hit }
        let result = await Task.detached(priority: .utility) { () -> HoverImage? in
            let url = URL(fileURLWithPath: path) as CFURL
            guard let source = CGImageSourceCreateWithURL(url, nil) else { return nil }
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            let w = (props?[kCGImagePropertyPixelWidth] as? Int) ?? 0
            let h = (props?[kCGImagePropertyPixelHeight] as? Int) ?? 0
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: Int(ImageHoverPreview.width * 2),
            ]
            guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            let image = NSImage(cgImage: cg, size: NSSize(width: cg.width / 2, height: cg.height / 2))
            return HoverImage(image: image, pixelWidth: w > 0 ? w : cg.width, pixelHeight: h > 0 ? h : cg.height)
        }.value
        if let result { cache.setObject(Box(result), forKey: path as NSString) }
        return result
    }
}

private struct ImageHoverPreviewModifier: ViewModifier {
    let path: () -> String?
    @State private var timer = ImageHoverPreview.Timer()
    @State private var pending: Task<Void, Never>?
    @State private var shown: HoverImage?
    @State private var name = ""
    @State private var placement = ImageHoverPreview.Placement.above
    /// The chip's frame in window coordinates, kept out of view state so scrolling never re-renders; read once on enter.
    @State private var frame = FrameBox()

    private final class FrameBox { var rect = CGRect.zero }

    func body(content: Content) -> some View {
        content
            .onHover { inside in inside ? enter() : leave() }
            .onDisappear { leave() }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { [frame] in frame.rect = $0 }
            .overlay(alignment: placement == .above ? .bottomLeading : .topLeading) {
                if let shown {
                    // The mock: 8 pt left of the chip, 8 pt clear of it; below when the top edge would clip it.
                    HoverPreviewCard(image: shown, name: name)
                        .offset(x: -8, y: (frame.rect.height + ImageHoverPreview.gap) * (placement == .above ? -1 : 1))
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
            }
            .zIndex(shown == nil ? 0 : 1)
    }

    private func enter() {
        guard pending == nil, shown == nil, let resolved = path() else { return }
        name = (resolved as NSString).lastPathComponent
        timer.enter(at: ProcessInfo.processInfo.systemUptime)
        pending = Task {
            // Load while the delay runs, so the card appears whole and a second hover is instant.
            async let loaded = HoverImageCache.load(resolved)
            try? await Task.sleep(nanoseconds: UInt64(ImageHoverPreview.delay * 1_000_000_000))
            let image = await loaded
            guard !Task.isCancelled, timer.isShown(at: ProcessInfo.processInfo.systemUptime), let image else { return }
            let fit = ImageHoverPreview.fitSize(pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight)
            placement = ImageHoverPreview.placement(
                chipTop: frame.rect.minY, cardHeight: ImageHoverPreview.cardHeight(imageHeight: fit.height),
                topInset: Metrics.header + Metrics.tabStrip)
            withAnimation(Motion.quick) { shown = image }
        }
    }

    private func leave() {
        pending?.cancel()
        pending = nil
        timer.exit()
        if shown != nil { withAnimation(Motion.quick) { shown = nil } }
    }
}

private struct HoverPreviewCard: View {
    let image: HoverImage
    let name: String

    var body: some View {
        let fit = ImageHoverPreview.fitSize(pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight)
        VStack(alignment: .leading, spacing: 0) {
            Image(nsImage: image.image).resizable().interpolation(.high)
                .frame(width: fit.width, height: fit.height)
                .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name).font(.system(size: 12, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                let size = ImageHoverPreview.sizeLabel(pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight)
                if !size.isEmpty { Text(verbatim: size).font(.system(size: 11)).foregroundStyle(Theme.muted) }
            }
            .padding(.horizontal, 4).padding(.top, 6).padding(.bottom, 2)
        }
        .padding(ImageHoverPreview.padding)
        .frame(width: ImageHoverPreview.width, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 0.5))
        .shadow(color: .black.opacity(0.45), radius: 25, x: 0, y: 18)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

extension View {
    /// The preview card over a chip after the hover delay. The path is read when the pointer arrives (a pending picture is
    /// written to a file only then); nil shows nothing.
    func imageHoverPreview(_ path: @escaping @autoclosure () -> String?) -> some View {
        modifier(ImageHoverPreviewModifier(path: path))
    }
}
