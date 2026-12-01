import Foundation
import Testing
@testable import SqueakMacCore

/// 05.2: relative times ("5m ago", "12 min ago", "2m") are worded by `Words` alone. The formatters below stay on purpose
/// (each differs from Words in its output, or draws a calendar date); anything else named `ago`/`span` is a new copy.
@Suite struct WordsAdoptionTests {
    /// File name -> why it keeps its own formatter.
    static let kept: [String: String] = [
        "Words.swift": "the one place",
        "DucklingProgress.swift": "seconds-grained (\"4s ago\"), a live progress line",
        "QuickContext.swift": "\"3w ago\", \"just now\" at 60 s and no \"yesterday\": differs from Words.ago",
        "CallHold.swift": "a phone-hold timer in seconds, not a relative time",
    ]

    @Test func noSecondCopyOfAgoOrSpan() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        var scanned = 0
        for case let url as URL in files where url.pathExtension == "swift" && Self.kept[url.lastPathComponent] == nil {
            scanned += 1
            for (n, line) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated()
            where line.contains(/static func (ago|span)\(/) {
                offenders.append("\(url.lastPathComponent):\(n + 1)")
            }
        }
        #expect(scanned > 150)
        #expect(offenders.isEmpty, "A relative-time formatter besides Words: \(offenders)")
    }

    @Test func renderedStringsAreTheWordsOnes() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func at(_ back: Double) -> Date { now.addingTimeInterval(-back) }
        // The People card (agoLong) and the short corner ages (shortAge) read the same as before the swap.
        #expect(Words.agoLong(30) == "just now" && Words.agoLong(5 * 60) == "5 min ago" && Words.agoLong(2 * 3600 + 300) == "2 h 5 min ago")
        #expect(ShortRelativeTime.format(at(30), now: now) == "now")
        #expect(ShortRelativeTime.format(at(125), now: now) == "2m")
        #expect(ShortRelativeTime.format(at(3 * 3600), now: now) == "3h")
        #expect(ShortRelativeTime.format(at(2 * 7 * 86_400), now: now) == "2w")
        #expect(ShortRelativeTime.format(at(-500), now: now) == "now")
        #expect(RelativeAge.short(at(125), now: now) == "2m" && RelativeAge.short(at(9 * 7 * 86_400), now: now) == "9w")
        #expect(RelativeAge.short(at(400 * 86_400), now: now) == "57w")
        #expect(RelativeAge.short(nil, now: now) == "")
        #expect(RoomDucks.seconds(Int64(at(90_000).timeIntervalSince1970 * 1000), now: now) == 90_000)
    }
}
