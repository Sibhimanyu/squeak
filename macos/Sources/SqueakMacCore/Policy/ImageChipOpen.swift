import Foundation

/// What a click on an image chip (a sent prompt, the composer before sending, an image a Duck shows) opens. An image is
/// one Pond tab in Squeak's own viewer (an artifact tab, drawn by the image viewer), deduped by path: opening it again
/// selects the tab it already has. Other files keep Quick Look.
public enum ImageChipOpen {
    public enum Route: Equatable, Sendable { case pondTab, quickLook }

    /// Images go to Squeak's viewer, everything else to Quick Look.
    public static func route(path: String) -> Route {
        ArtifactPreview.kind(for: path) == .image ? .pondTab : .quickLook
    }

    /// The tab an image is: the same identity for the same path, so it is never opened twice.
    public static func item(pond: String, path: String) -> TabItem { .artifact(pond: pond, path: path) }

    /// The tab a click on an image chip selects: the one already open for the same file (an artifact tab, or a file tab a
    /// Duck's show opened, compared by resolved absolute path), else the new artifact tab.
    public static func tab(for path: String, existing: [TabItem], pond: String) -> TabItem {
        existing.first { absolutePath(of: $0) == path } ?? item(pond: pond, path: path)
    }

    private static func absolutePath(of tab: TabItem) -> String? {
        switch tab.kind {
        case .artifact: return ArtifactTabID.parse(tab.id)?.path
        case .file:
            guard let source = tab.fileSource else { return tab.id }
            return source.path.hasPrefix("/") ? source.path : source.root + "/" + source.path
        default: return nil
        }
    }
}
