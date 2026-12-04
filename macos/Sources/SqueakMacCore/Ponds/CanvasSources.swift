import CoreGraphics
import Foundation

// Where a Pad's picture comes from (spec 25): a design (one HTML file, scripts off), a page (a small site in the canvas
// folder, scripts on, the Pad's size is the browser viewport) or a live view (a localhost dev server, scripts on).
// The daemon writes and checks the format; the Mac checks again before it loads anything, because a canvas.json can
// arrive by hand or by bundle. Pure rules only; the web views are in CanvasRender.swift.

public enum CanvasSource: Equatable, Sendable {
    case design
    case page(entry: String)
    case live(url: String)

    /// Page and live Pads run their own scripts; a design never does.
    public var runsScripts: Bool { if case .design = self { false } else { true } }
    /// Page and live Pads can be loaded again (a stylesheet beside the entry, or the dev server, changed).
    public var canReload: Bool { if case .design = self { false } else { true } }
    /// Their pictures are never kept between draws: the Pad's own file time does not say when the rest changed.
    public var isCacheable: Bool { if case .design = self { true } else { false } }
    /// The small tag on a Pad row; nil for a design.
    public var tag: String? {
        switch self {
        case .design: nil
        case .page: "Page"
        case .live: "Live"
        }
    }
}

extension CanvasSource: Decodable {
    private enum CodingKeys: String, CodingKey { case type, entry, url }

    /// Anything unknown or unreadable is a design, so a newer daemon never blanks a canvas.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch c.lenient(String.self, .type) {
        case "page": self = .page(entry: c.lenient(String.self, .entry) ?? "index.html")
        case "live": self = .live(url: c.lenient(String.self, .url) ?? "")
        default: self = .design
        }
    }
}

/// The only addresses a live Pad may load: http or https on localhost, 127.0.0.1 or [::1], with no user name or
/// password. Mirrors the daemon's `isLocalUrl`.
public enum CanvasLive {
    public static let refusal = "A live Pad can only show a localhost address."

    public static func accepts(_ raw: String) -> Bool {
        guard raw.count <= 500, let url = URL(string: raw), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = url.host?.lowercased(),
              ["localhost", "127.0.0.1", "::1"].contains(host),
              url.user == nil, url.password == nil
        else { return false }
        return true
    }

    /// Whether a live Pad's web view may move to this address (a redirect or a link): local ones only.
    public static func allowsNavigation(to url: URL?) -> Bool {
        guard let url else { return false }
        return url.absoluteString == "about:blank" || accepts(url.absoluteString)
    }
}

/// Browser viewport sizes for page and live Pads, side by side.
public enum CanvasViewports {
    public struct Viewport: Equatable, Sendable, Identifiable {
        public var name: String
        public var width: Double
        public var height: Double
        public var id: String { name }
        public var size: CGSize { CGSize(width: width, height: height) }
        public var detail: String { "\(Int(width)) \u{00D7} \(Int(height)) viewport" }
    }

    public static let all: [Viewport] = [
        Viewport(name: "Desktop", width: 1440, height: 900),
        Viewport(name: "Tablet", width: 820, height: 1180),
        Viewport(name: "Phone", width: 390, height: 844),
    ]

    /// The viewport a size is, by width: the widest one that fits it, never narrower than the phone. A size under the
    /// phone's width is still a phone.
    public static func named(width: Double) -> Viewport {
        all.sorted { $0.width > $1.width }.first { width >= $0.width } ?? all[all.count - 1]
    }

    /// "Tablet · 820 × 1180 viewport" for a page or live Pad.
    public static func caption(width: Double, height: Double) -> String {
        "\(named(width: width).name) \u{00B7} \(Int(width)) \u{00D7} \(Int(height)) viewport"
    }
}
