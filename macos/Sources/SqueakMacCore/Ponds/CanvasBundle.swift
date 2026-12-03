import Foundation

public enum CanvasBundleError: Error, Equatable { case notABundle, unsafe, tooLarge }

/// A canvas the owner's Mac sent as one file (`packCanvasBundle` in `src/native/canvases.ts`), unpacked into a folder this
/// Mac can draw. Every name is checked before anything is written; nothing leaves the destination folder.
public enum CanvasBundle {
    public static let format = "squeak-canvas-bundle"
    public static let maxBytes = 25 * 1024 * 1024
    private static let idPattern = try! NSRegularExpression(pattern: "^[a-z0-9][a-z0-9-]{0,47}$")

    public static func isSafeID(_ id: String) -> Bool {
        idPattern.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) != nil
    }

    /// One path component of an asset: plain, not hidden, no separators.
    public static func isPlainName(_ name: String) -> Bool {
        !name.isEmpty && name != "." && name != ".." && !name.hasPrefix(".") && !name.contains("/") && !name.contains("\\") && !name.contains("\0")
    }

    /// An asset's path under `assets/`: one to four plain components.
    public static func isSafeAssetPath(_ path: String) -> Bool {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        return (1...4).contains(parts.count) && parts.allSatisfy(isPlainName)
    }

    /// Writes the bundle to `folder` (replacing what is there) and returns what the viewer reads.
    public static func unpack(_ data: Data, into folder: URL) throws -> CanvasDetail {
        guard data.count <= maxBytes + maxBytes / 2 else { throw CanvasBundleError.tooLarge }
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], root["format"] as? String == format,
              let canvas = root["canvas"] as? [String: Any], let title = canvas["title"] as? String,
              let boards = canvas["artboards"] as? [[String: Any]], let html = root["artboards"] as? [String: String]
        else { throw CanvasBundleError.notABundle }
        let assets = (root["assets"] as? [String: String]) ?? [:]
        var infos: [CanvasArtboardInfo] = []
        var seen = Set<String>()
        var total = 0
        for b in boards {
            guard let id = b["id"] as? String, isSafeID(id), seen.insert(id).inserted, let w = (b["width"] as? NSNumber)?.doubleValue,
                  let h = (b["height"] as? NSNumber)?.doubleValue, (16...8000).contains(w), (16...8000).contains(h)
            else { throw CanvasBundleError.unsafe }
            total += html[id]?.utf8.count ?? 0
            infos.append(CanvasArtboardInfo(id: id, name: (b["name"] as? String) ?? id, width: w.rounded(), height: h.rounded(),
                                            background: b["background"] as? String))
        }
        var pictures: [(path: String, bytes: Data)] = []
        for (path, b64) in assets {
            guard isSafeAssetPath(path), let bytes = Data(base64Encoded: b64) else { throw CanvasBundleError.unsafe }
            total += bytes.count
            pictures.append((path, bytes))
        }
        guard total <= maxBytes else { throw CanvasBundleError.tooLarge }

        let fm = FileManager.default
        let base = folder.standardizedFileURL
        try? fm.removeItem(at: base)
        try fm.createDirectory(at: base.appending(path: "artboards"), withIntermediateDirectories: true)
        try fm.createDirectory(at: base.appending(path: "assets"), withIntermediateDirectories: true)
        func inside(_ url: URL) throws -> URL {
            let u = url.standardizedFileURL
            guard u.path.hasPrefix(base.path + "/") else { throw CanvasBundleError.unsafe }
            return u
        }
        let stamp = Int64(Date().timeIntervalSince1970 * 1000)
        for i in infos.indices {
            let file = try inside(base.appending(path: "artboards/\(infos[i].id).html"))
            try Data((html[infos[i].id] ?? "").utf8).write(to: file, options: .atomic)
            infos[i].file = file.path
            infos[i].modifiedAt = stamp
        }
        for p in pictures {
            let file = try inside(base.appending(path: "assets/\(p.path)"))
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try p.bytes.write(to: file, options: .atomic)
        }
        let doc: [String: Any] = ["version": 1, "title": title, "artboards": boards]
        try JSONSerialization.data(withJSONObject: doc).write(to: base.appending(path: "canvas.json"), options: .atomic)
        return CanvasDetail(path: base.path, title: title, artboards: infos, assetsModifiedAt: stamp)
    }

    /// Where a bundle file's folder goes: `<temp>/SqueakRemoteCanvas/<hash of the bundle path>/<name>.canvas`.
    public static func folder(forBundle bundlePath: String, temp: URL = FileManager.default.temporaryDirectory) -> URL {
        var h: UInt64 = 1469598103934665603
        for b in bundlePath.utf8 { h = (h ^ UInt64(b)) &* 1099511628211 }
        let name = CanvasExport.safe(((bundlePath as NSString).lastPathComponent as NSString).deletingPathExtension, fallback: "canvas")
        return temp.appending(path: "SqueakRemoteCanvas/\(String(h, radix: 16))/\(name).canvas")
    }
}
