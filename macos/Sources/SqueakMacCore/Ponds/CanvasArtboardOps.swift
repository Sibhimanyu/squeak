import CoreGraphics
import Foundation

// Pad management (a Pad is an artboard): the pure rules behind the Pad list and its menu, and the one host call that
// changes the list. A canvas has no hand editor (spec 25): people change what is on a Pad by asking a Duck.

/// Size shortcuts. A preset only fills a Pad's width and height; the canvas stores no kind and the Pad keeps no label of it.
public enum ArtboardPresets {
    public struct Preset: Equatable, Sendable, Identifiable {
        public var name: String
        public var width: Double
        public var height: Double
        public var id: String { "\(name) \(Int(width))x\(Int(height))" }
        public var detail: String { "\(Int(width)) \u{00D7} \(Int(height))" }
    }

    /// The sizes the shortcut chips and the "Add a Pad" menu offer, in this order.
    public static let all: [Preset] = [
        Preset(name: "Slide 16:9", width: 1920, height: 1080),
        Preset(name: "Square", width: 1080, height: 1080),
        Preset(name: "Portrait 4:5", width: 1080, height: 1350),
        Preset(name: "Story 9:16", width: 1080, height: 1920),
        Preset(name: "Landscape", width: 1200, height: 630),
        Preset(name: "A4", width: 1240, height: 1754),
        Preset(name: "Letter", width: 1275, height: 1650),
    ]
}

public enum CanvasOrder {
    /// The ids after dragging the row at `from` to sit before the row that was at `to` (SwiftUI's `onMove` meaning).
    public static func moved(_ ids: [String], from: Int, to: Int) -> [String] {
        guard ids.indices.contains(from), to >= 0, to <= ids.count, to != from, to != from + 1 else { return ids }
        var out = ids
        let item = out.remove(at: from)
        out.insert(item, at: to > from ? to - 1 : to)
        return out
    }

    /// The row to select after a delete: the one now in the deleted row's place, else the last.
    public static func selectionAfterDelete(index: Int, remaining: Int) -> Int { max(0, min(index, remaining - 1)) }

    /// The ids after moving `id` one place earlier (`by: -1`) or later (`by: 1`); unchanged at either end or for an unknown id.
    public static func shifted(_ ids: [String], id: String, by step: Int) -> [String] {
        guard let from = ids.firstIndex(of: id), ids.indices.contains(from + step) else { return ids }
        var out = ids
        out.swapAt(from, from + step)
        return out
    }
}

/// Words the Pad menu uses; kept here so the menu and the tests agree.
public enum ArtboardMenu {
    public static let rename = "Rename"
    public static let duplicate = "Duplicate"
    public static let moveEarlier = "Move earlier"
    public static let moveLater = "Move later"
    public static let delete = "Delete this Pad"
    /// The last Pad cannot be deleted: a canvas always has one.
    public static func canDelete(count: Int) -> Bool { count > 1 }
}

/// What the host's `POST /native/canvases/manage` is asked.
public enum CanvasOp: Sendable, Equatable {
    case add(name: String?, width: Double?, height: Double?)
    case rename(id: String, name: String)
    case duplicate(id: String)
    case delete(id: String)
    case reorder([String])
    case resize(id: String, width: Double, height: Double)

    var body: NativeJSON {
        switch self {
        case .add(let name, let w, let h):
            var o: [String: NativeJSON] = ["op": .string("add")]
            if let name { o["name"] = .string(name) }
            if let w { o["width"] = .number(w) }
            if let h { o["height"] = .number(h) }
            return .object(o)
        case .rename(let id, let name): return .object(["op": .string("rename"), "id": .string(id), "name": .string(name)])
        case .duplicate(let id): return .object(["op": .string("duplicate"), "id": .string(id)])
        case .delete(let id): return .object(["op": .string("delete"), "id": .string(id)])
        case .reorder(let ids): return .object(["op": .string("reorder"), "order": .array(ids.map { .string($0) })])
        case .resize(let id, let w, let h): return .object(["op": .string("resize"), "id": .string(id), "width": .number(w), "height": .number(h)])
        }
    }
}

extension NativeHostClient {
    /// `POST /native/canvases/manage`: add, rename, duplicate, delete, reorder or resize artboards; the canvas as it is now.
    @discardableResult
    public func manageCanvas(path: String, _ op: CanvasOp) async throws -> CanvasDetail {
        let data = try await call(NativeRoutes.canvasManage, query: "?path=\(Self.id(path))", body: op.body, timeout: 15)
        return try JSONDecoder.native(CanvasDetail.self, data)
    }
}
