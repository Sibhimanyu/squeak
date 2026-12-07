import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// The quick-send popup's attachments (L9 draws them): a screen or region capture and picked files become chips, each removable by
// id, and then the same `OutgoingAttachment`s the Room composer uploads (`RoomClient.send(project:text:attachments:)`). No window and
// no screen capture API here: the popup hands over the capture's PNG bytes and the name of the app it was taken from, so every
// rule is testable by feeding bytes.

/// What a screen or region capture handed back.
public struct QuickSendCapture: Sendable, Equatable {
    public enum Mode: Sendable, Equatable { case screen, region }
    public var mode: Mode
    /// The picture, PNG (any image macOS decodes is read; it is shrunk like a chat's picture).
    public var png: Data
    /// The app the capture was taken from (the front window's owner), when known.
    public var sourceApp: String?

    public init(mode: Mode = .screen, png: Data, sourceApp: String? = nil) { self.mode = mode; self.png = png; self.sourceApp = sourceApp }
}

/// One chip in the popup's tray.
public struct QuickSendChip: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable { case screen, file }
    public let id: UUID
    public var kind: Kind
    public var name: String
    /// Bytes that will be uploaded.
    public var size: Int
    /// A small picture (PNG) for a screen chip; nil for a file.
    public var thumbnail: Data?

    /// "Screen \u{00B7} Safari" or the file's own name: what the chip says.
    public var label: String { kind == .screen ? (name as NSString).deletingPathExtension : name }

    /// "14 KB", "1.2 MB": the size beside a file chip.
    public var sizeLabel: String {
        if size < 1024 { return "\(size) B" }
        if size < 1024 * 1024 { return "\(max(1, Int((Double(size) / 1024).rounded()))) KB" }
        return String(format: "%.1f MB", Double(size) / 1_048_576)
    }
}

/// The popup's attachments as pure state.
public struct QuickSendAttachments: Sendable, Equatable {
    private struct Entry: Sendable, Equatable {
        var chip: QuickSendChip
        var payload: OutgoingAttachment
    }
    private var entries: [Entry] = []
    /// One inline sentence for the last thing that did not fit or could not be read; cleared by the next change that works.
    public private(set) var error: String?

    public init() {}

    public var chips: [QuickSendChip] { entries.map(\.chip) }
    public var isEmpty: Bool { entries.isEmpty }
    public var totalBytes: Int { entries.reduce(0) { $0 + $1.payload.data.count } }

    /// What goes up with the post: the existing Room attachment type, ids matching the chips.
    public var outgoing: [OutgoingAttachment] { entries.map(\.payload) }

    /// Words, or something attached.
    public func canSend(text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !entries.isEmpty
    }

    /// Adds a capture as a screen chip. Nil (with `error`) when it is not an image macOS can read, or does not fit.
    @discardableResult
    public mutating func add(_ capture: QuickSendCapture) -> UUID? {
        guard entries.filter({ $0.chip.kind == .screen }).count < RoomAttachmentLimits.maxImages else {
            error = "Up to \(RoomAttachmentLimits.maxImages) screens per message."; return nil
        }
        guard let prepared = ImageAttachments.prepare(capture.png) else {
            error = "Squeak could not read that capture."; return nil
        }
        let app = capture.sourceApp?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let base = capture.mode == .region ? "Region" : "Screen"
        let name = RoomAttachmentFiles.cleanName((app.map { "\(base) \u{00B7} \($0)" } ?? base) + "." + prepared.ext)
        let size = Self.pixelSize(of: prepared.data)
        let id = UUID()
        let payload = OutgoingAttachment(id: id, kind: .image, name: name, data: prepared.data, width: size.map { Int($0.width) }, height: size.map { Int($0.height) })
        let chip = QuickSendChip(id: id, kind: .screen, name: name, size: prepared.data.count, thumbnail: Self.thumbnail(of: prepared.data))
        return append(Entry(chip: chip, payload: payload))
    }

    /// What a capture attempt gave: a picture becomes a chip, a cancelled pick changes nothing, a failure becomes the sentence under the field.
    @discardableResult
    public mutating func add(_ result: QuickSendCaptureResult) -> UUID? {
        switch result {
        case .captured(let capture): return add(capture)
        case .cancelled: return nil
        case .failed(let why): error = why.sentence; return nil
        }
    }

    /// Adds a picked file (a picture stays a file here: it is sent as it is).
    @discardableResult
    public mutating func addFile(name: String, data: Data) -> UUID? {
        guard entries.filter({ $0.chip.kind == .file }).count < RoomAttachmentLimits.maxFiles else {
            error = "Up to \(RoomAttachmentLimits.maxFiles) files per message."; return nil
        }
        let clean = RoomAttachmentFiles.cleanName(name)
        if let problem = RoomAttachmentLimits.fileProblem(name: clean, size: data.count) { error = problem; return nil }
        let id = UUID()
        let payload = OutgoingAttachment(id: id, kind: .file, name: clean, data: data)
        return append(Entry(chip: QuickSendChip(id: id, kind: .file, name: clean, size: data.count, thumbnail: nil), payload: payload))
    }

    public mutating func remove(_ id: UUID) {
        entries.removeAll { $0.chip.id == id }
        error = nil
    }

    public mutating func clear() { entries = []; error = nil }

    public mutating func clearError() { error = nil }

    /// A picked file macOS would not let Squeak read.
    public mutating func reportUnreadable(_ name: String) { error = "Squeak could not read \(name)." }

    private mutating func append(_ e: Entry) -> UUID? {
        if totalBytes + e.payload.data.count > RoomAttachmentLimits.maxTotalBytes { error = "Attachments are over 16 MB together."; return nil }
        error = nil
        entries.append(e)
        return e.chip.id
    }

    // MARK: Pictures

    static func pixelSize(of data: Data) -> CGSize? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int, w > 0, h > 0 else { return nil }
        return CGSize(width: w, height: h)
    }

    /// A chip-sized PNG (longest edge `edge` pixels).
    static func thumbnail(of data: Data, edge: Int = 160) -> Data? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(src, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, nil)
        return CGImageDestinationFinalize(dest) ? out as Data : nil
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

/// What the popup's "@" completes from, and the Ponds a person can post in (`GET /native/projects/:id/mentionables`,
/// `GET /native/quick-send/ponds`). The daemon filters (open Ducks only) and orders; the popup filters only by the typed prefix.
public enum QuickSendInputs {
    public struct Duck: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var name: String
        /// What the Duck's colour is drawn from.
        public var colourSeed: String?
        public var open: Bool

        public init(id: String, name: String, colourSeed: String? = nil, open: Bool = true) {
            self.id = id; self.name = name; self.colourSeed = colourSeed; self.open = open
        }
        private enum CodingKeys: String, CodingKey { case id, name, colourSeed, open }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = (try? c.decode(String.self, forKey: .name)) ?? ""
            colourSeed = (try? c.decode(String.self, forKey: .colourSeed)).flatMap { $0.isEmpty ? nil : $0 }
            open = (try? c.decode(Bool.self, forKey: .open)) ?? true
        }
    }

    public struct Member: Sendable, Equatable, Decodable {
        public var name: String
        public init(name: String) { self.name = name }
    }

    public struct Mentionables: Sendable, Equatable, Decodable {
        public var ducks: [Duck]
        public var members: [Member]
        public init(ducks: [Duck] = [], members: [Member] = []) { self.ducks = ducks; self.members = members }
        private enum CodingKeys: String, CodingKey { case ducks, members }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            ducks = ((try? c.decode([Failable<Duck>].self, forKey: .ducks)) ?? []).compactMap(\.value)
            members = ((try? c.decode([Failable<Member>].self, forKey: .members)) ?? []).compactMap(\.value)
        }

        /// The names that start with what was typed after the "@" (case-insensitive); everything for an empty prefix.
        public func matching(_ prefix: String) -> (ducks: [Duck], members: [Member]) {
            let p = prefix.lowercased()
            return (ducks.filter { p.isEmpty || $0.name.lowercased().hasPrefix(p) }, members.filter { p.isEmpty || $0.name.lowercased().hasPrefix(p) })
        }
    }

    public struct Pond: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var name: String
        /// Milliseconds since 1970.
        public var lastActiveAt: Int64
        public init(id: String, name: String, lastActiveAt: Int64 = 0) { self.id = id; self.name = name; self.lastActiveAt = lastActiveAt }
        private enum CodingKeys: String, CodingKey { case id, name, lastActiveAt }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = (try? c.decode(String.self, forKey: .name)) ?? ""
            lastActiveAt = WorkWire.ms(c, .lastActiveAt) ?? 0
        }
    }

    public static func decodePonds(_ data: Data) -> [Pond] {
        struct R: Decodable { var ponds: [Failable<Pond>] }
        return ((try? JSONDecoder().decode(R.self, from: data))?.ponds ?? []).compactMap(\.value)
    }
}

public extension RoomClient {
    /// `GET /native/projects/:id/mentionables`; nil from a daemon without the route.
    func mentionables(project: String) async throws -> QuickSendInputs.Mentionables? {
        do {
            let data = try await host.call("GET", "/native/projects/\(NativeHostClient.id(project))/mentionables", timeout: 10)
            do { return try JSONDecoder().decode(QuickSendInputs.Mentionables.self, from: data) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// `GET /native/quick-send/ponds`: the Ponds to post in, most recently active first (the daemon's order); nil from a daemon without the route.
    func quickSendPonds() async throws -> [QuickSendInputs.Pond]? {
        do { return QuickSendInputs.decodePonds(try await host.call("GET", "/native/quick-send/ponds", timeout: 10)) } catch where PondsClient.isAbsent(error) { return nil }
    }
}
