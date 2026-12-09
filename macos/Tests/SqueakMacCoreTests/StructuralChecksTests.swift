import Foundation
import Testing

/// Rules about the Mac sources themselves, checked by reading them. Three rules, no more:
/// surfaces decide nothing, sources never scan the disk, and the Room views keep to DESIGN.md's tokens.
@Suite("Structural checks")
struct StructuralChecksTests {
    private static var sources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
    }

    private func swiftFiles(under sub: String) throws -> [(name: String, text: String)] {
        let dir = Self.sources.appendingPathComponent(sub)
        let walker = try #require(FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil))
        var out: [(String, String)] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            out.append((url.lastPathComponent, try String(contentsOf: url, encoding: .utf8)))
        }
        #expect(!out.isEmpty, "no sources under \(sub): wrong root?")
        return out
    }

    /// The daemon computes every field; no Mac view derives a Suggested card line or adds the title-bar clearance itself.
    @Test func surfacesDecideNothing() throws {
        var hits: [String] = []
        for (name, text) in try swiftFiles(under: "") {
            for banned in ["goesToLine", "carriesLine", "task.carries", "RoomTaskCarries", "suggestionTitle:"] where text.contains(banned) {
                hits.append("\(name): \(banned)")
            }
        }
        for (name, text) in try swiftFiles(under: "SqueakMac") {
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? line
                if code.contains("PaneToggle.clearance") || code.contains("WorkbenchNavigation.reserve") { hits.append("\(name):\(i + 1)") }
            }
        }
        #expect(hits.isEmpty, "a Mac view computes what the daemon or TitleBarInset owns: \(hits)")
    }

    /// The Mac draws the daemon's `/` list; it never scans `.claude` folders or parses init itself (live-machine rule).
    @Test func sourcesNeverScanDiskOrParseInit() throws {
        let files = try swiftFiles(under: "")
        for (name, text) in files {
            for banned in ["slash_commands", ".claude/commands", ".claude/skills"] { #expect(!text.contains(banned), "\(name) mentions \(banned)") }
        }
        #expect(files.count > 100, "scanned too few files: wrong root?")
    }

    /// DESIGN.md tokens in the Room views: type no smaller than 12 pt, Radius tokens, Theme colours, Buttons not tap gestures.
    @Test func roomViewsKeepToTheDesignTokens() throws {
        let rules: [(why: String, pattern: String, skip: (String) -> Bool)] = [
            ("text below 12 pt (use 12 or the scale)", #"\.font\(\.system\(size: *([0-9]|1[01])(\.[0-9]+)?\b"#, { $0.contains("Image(systemName") }),
            ("raw corner radius (use Radius tokens)", #"cornerRadius: *[0-9]"#, { _ in false }),
            ("a white tint (use a Theme token, so light mode works)", #"Color\.white|\.white\.opacity|Color\(white:|NSColor\.white"#, { _ in false }),
            ("use Button with .buttonStyle(.squeakPlain), not a tap gesture or .clickable", #"onTapGesture|\.clickable\("#, { _ in false }),
        ]
        var bad: [String] = []
        for (name, text) in try swiftFiles(under: "SqueakMac/Room") {
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                for r in rules where !r.skip(line) {
                    if line.range(of: r.pattern, options: .regularExpression) != nil { bad.append("\(name):\(i + 1) \(r.why)") }
                }
            }
        }
        #expect(bad.isEmpty, "\(bad)")
    }
}
