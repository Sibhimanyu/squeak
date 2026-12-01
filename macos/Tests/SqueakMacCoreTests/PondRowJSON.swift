import Foundation
import Testing
@testable import SqueakMacCore

/// Test decoding of a Pond row or page from a short hand-written JSON: the fields the daemon always sends
/// (src/flotilla/always-sent.test.ts) are filled in beneath whatever the test names, so a test says only what it is about.
/// `PondModelsTests` decodes with the plain decoder to pin that a row missing one of them fails.
enum PondRowJSON {
    static var summaryDefaults: [String: Any] {
        [
        "name": "n", "role": "viewer", "memberCount": 0, "threadCount": 0, "needsYou": 0, "status": "active", "statusLine": "line",
        "endOffer": ["primary": "leave", "words": ["menu": "Leave Pond", "title": "Leave?", "message": "m", "button": "Leave"]],
        ]
    }
    static var meDefaults: [String: Any] { ["id": "me", "name": "Me", "role": "viewer", "can": [String: Any]()] }

    private static func object(_ json: String) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }

    private static func merged(_ base: [String: Any], _ given: [String: Any]) -> [String: Any] { base.merging(given) { _, new in new } }

    static func summary(_ json: String) throws -> PondSummary {
        let data = try JSONSerialization.data(withJSONObject: merged(summaryDefaults, try object(json)))
        return try JSONDecoder().decode(PondSummary.self, from: data)
    }

    /// A Duck row as `GET .../ducks` sends it: `open` and `chatStatus` always, so a test names only what it is about.
    static func duck(_ json: String) throws -> PondDuck {
        let defaults: [String: Any] = ["open": true, "chatStatus": ["activity": "idle", "working": 0, "needsYou": 0]]
        let data = try JSONSerialization.data(withJSONObject: merged(defaults, try object(json)))
        return try JSONDecoder().decode(PondDuck.self, from: data)
    }

    static func detail(_ json: String) throws -> PondDetail {
        var page = try object(json)
        page["pond"] = merged(summaryDefaults, page["pond"] as? [String: Any] ?? [:])
        page["me"] = merged(meDefaults, page["me"] as? [String: Any] ?? [:])
        return try JSONDecoder().decode(PondDetail.self, from: try JSONSerialization.data(withJSONObject: page))
    }
}
