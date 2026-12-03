import CoreGraphics
import Foundation

/// File and picture chips in a Room row (19.8): one fixed-size chip per attachment, a small thumbnail on the left, the name and
/// the size beside it. The chip's height never depends on the thumbnail, so a row does not move when one arrives.
public enum RoomChipPlan {
    /// The chip's fixed height and the thumbnail's side (points); a thumbnail is decoded at twice its side.
    public static let height: CGFloat = 44
    public static let thumbSide: CGFloat = 32
    public static let thumbPixels = 64
    public static let maxWidth: CGFloat = 260
    public static let gap: CGFloat = 8
    public static let padding: CGFloat = 6

    public enum Thumb: Sendable, Equatable { case picture, fileIcon }

    /// A picture shows its own downscaled preview; every other file the icon of its type.
    public static func thumb(for a: RoomAttachment) -> Thumb { a.kind == .image ? .picture : .fileIcon }

    /// Where a click goes: images, PDFs and documents open as a Pond tab in Squeak's viewer, anything else in the system's app.
    /// Quick Look is never used (`ImageChipOpen`).
    public static func route(for a: RoomAttachment) -> ImageChipOpen.Route { ImageChipOpen.route(path: RoomAttachmentFiles.cleanName(a.name)) }

    /// A chip with no host address yet (still sending) cannot open.
    public static func opens(_ a: RoomAttachment) -> Bool { !a.isLocal }

    /// "420 KB" under the name.
    public static func subtitle(_ a: RoomAttachment) -> String { RoomAttachmentText.size(a.size) }
}
