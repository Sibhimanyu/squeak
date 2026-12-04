import Foundation
import Testing

@testable import SqueakMacCore

// Spec 18 findings 10, 11, 12 and 20 (slice 18.6): Room views use tokens, one card width and inset, and the type scale.
@Suite("Room tokens")
struct RoomTokensTests {
    @Test func everyCardKindHasTheSameWidthAndInset() {
        let all = RoomRowPlan.CardKind.allCases.map(RoomRowPlan.cardMetrics)
        #expect(all.count == 7)
        #expect(Set(all.map(\.width)) == [RoomRowPlan.cardWidth])
        #expect(Set(all.map(\.inset)) == [RoomRowPlan.cardInset])
        #expect(RoomRowPlan.cardWidth == Tokens.Workbench.contentWidth - RoomRowPlan.textInset && RoomRowPlan.updateWidth == RoomRowPlan.cardWidth)
        #expect(RoomRowPlan.cardInset == 70, "24 side inset, 34 avatar, 12 gap: the text column")
        #expect(RoomRowPlan.cardInset(sideInset: 20) == 66)
    }

    @Test func theWorkingRowHasOneWorkingSignal() { #expect(RoomRowPlan.workingSignals == 1) }

    @Test func systemLinesUseTheMockMetrics() {
        #expect(RoomRowPlan.miniAvatar == 18 && RoomRowPlan.systemTextSize == 12 && RoomRowPlan.systemPad == 6)
    }

    // MARK: Source scans over Sources/SqueakMac/Room/*.swift

    private func roomSources() throws -> [(name: String, lines: [String])] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac/Room")
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }.sorted()
        #expect(!files.isEmpty)
        return try files.map { ($0, try String(contentsOf: dir.appendingPathComponent($0), encoding: .utf8).components(separatedBy: "\n")) }
    }

    private func hits(_ pattern: String, skip: (String) -> Bool = { _ in false }) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        var out: [String] = []
        for (name, lines) in try roomSources() {
            for (i, line) in lines.enumerated() where !skip(line) {
                if re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil { out.append("\(name):\(i + 1)") }
            }
        }
        return out
    }

    /// Allowed: an SF Symbol glyph (`Image(systemName:)`, a chevron or xmark) is a non-text icon, not type; its size is its own.
    @Test func noTextBelowTwelvePoints() throws {
        let bad = try hits(#"\.font\(\.system\(size: *([0-9]|1[01])(\.[0-9]+)?\b"#, skip: { $0.contains("Image(systemName") })
        #expect(bad.isEmpty, "text below 12 pt (use 12 or the scale): \(bad)")
    }

    @Test func noRawCornerRadii() throws {
        let bad = try hits(#"cornerRadius: *[0-9]"#)
        #expect(bad.isEmpty, "raw corner radius (use Radius tokens): \(bad)")
    }

    @Test func noHardCodedWhiteTints() throws {
        let bad = try hits(#"Color\.white|\.white\.opacity|Color\(white:|NSColor\.white"#)
        #expect(bad.isEmpty, "a white tint (use a Theme token, so light mode works): \(bad)")
    }

    @Test func aQuietLineThatActsIsAButtonNotATapGesture() throws {
        let bad = try hits(#"onTapGesture"#)
        #expect(bad.isEmpty, "use Button with .buttonStyle(.squeakPlain): \(bad)")
        let clickable = try hits(#"\.clickable\("#)
        #expect(clickable.isEmpty, "the quiet system line is a Button: \(clickable)")
    }
}
