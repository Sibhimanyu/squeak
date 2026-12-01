import Foundation
import Testing
@testable import SqueakMacCore

// Words.swift says the same bytes as src/shared/words.ts. Fixtures/words/words.json is written by
// scripts/make-words-fixture.ts (never by hand); every case in it runs through the Swift module here.

private struct Case: Decodable {
    var fn: String
    var out: String?
    var n: Int?
    var one: String?
    var many: String?
    var long: Bool?
    var seconds: Double?
    var activity: String?
    var open: Bool?
    var task: String?
    var progress: [Int]?
    var idleSeconds: Double?
}

private func run(_ c: Case) throws -> String? {
    switch c.fn {
    case "count": return Words.count(try #require(c.n), try #require(c.one), c.many)
    case "noun": return Words.noun(try #require(c.n), try #require(c.one), c.many)
    case "pads": return Words.pads(try #require(c.n), long: c.long ?? false)
    case "span": return Words.span(try #require(c.seconds))
    case "ago": return Words.ago(try #require(c.seconds))
    case "agoLong": return Words.agoLong(try #require(c.seconds))
    case "shortAge": return Words.shortAge(try #require(c.seconds))
    case "duckStatusLine":
        let raw = try #require(c.activity)
        let activity = try #require(Words.DuckActivity(rawValue: raw))
        let progress = c.progress.map { ($0[0], $0[1]) }
        return Words.duckStatusLine(
            activity, open: try #require(c.open), task: c.task, progress: progress, idleSeconds: c.idleSeconds)
    default: Issue.record("unknown fn \(c.fn)"); return nil
    }
}

@Suite struct WordsTests {
    @Test func everyFixtureCaseSaysTheSameBytesAsTheWeb() throws {
        let url = try #require(Bundle.module.url(forResource: "words", withExtension: "json", subdirectory: "words"))
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
        #expect(cases.count > 250)
        for c in cases {
            let got = try run(c)
            #expect(got == c.out, "\(c.fn) \(c)")
        }
    }

    @Test func theMacsWordsAreTheSpec() {
        #expect(Words.ago(44) == "just now")
        #expect(Words.ago(5 * 60) == "5m ago")
        #expect(Words.ago(86_400) == "yesterday")
        #expect(Words.agoLong(2 * 3600 + 300) == "2 h 5 min ago")
        #expect(Words.shortAge(15 * 86_400) == "2w")
        #expect(Words.shortAge(8 * 7 * 86_400) == nil)
        #expect(Words.duckStatusLine(.needsYou, open: true, task: nil, progress: nil, idleSeconds: nil) == "Waiting on you")
        #expect(Words.duckStatusLine(.idle, open: false, task: nil, progress: nil, idleSeconds: 3 * 86_400) == "Closed 3d ago")
        #expect(Words.pads(3) == "3 Pads")
        #expect(Words.pads(1, long: true) == "1 Lily Pad")
    }
}
