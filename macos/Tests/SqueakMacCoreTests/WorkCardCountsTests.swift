import Foundation
import Testing

@testable import SqueakMacCore

// Room v3: a work card's file chips carry `+N -M` when the daemon counted them, and an artifact's thumbnail may be a
// `data:` URI the Mac decodes itself.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

@Suite struct WorkCardCountsTests {
    @Test func fileDecodesBothCounts() throws {
        let f = try decode(WorkFile.self, #"{"path":"Footer.swift","edited":true,"added":12,"removed":3}"#)
        #expect(f == WorkFile(path: "Footer.swift", edited: true, added: 12, removed: 3))
    }

    @Test func absentCountsStayNil() throws {
        let f = try decode(WorkFile.self, #"{"path":"Footer.swift","edited":true}"#)
        #expect(f.added == nil && f.removed == nil)
    }

    @Test func aHalfOrNegativeCountIsDropped() throws {
        let half = try decode(WorkFile.self, #"{"path":"A","edited":false,"added":4}"#)
        #expect(half.added == nil && half.removed == nil)
        let negative = try decode(WorkFile.self, #"{"path":"A","edited":false,"added":-1,"removed":2}"#)
        #expect(negative.added == nil && negative.removed == nil)
        let zero = try decode(WorkFile.self, #"{"path":"A","edited":false,"added":0,"removed":0}"#)
        #expect(zero.added == 0 && zero.removed == 0)
    }

    @Test func dataURIThumbDecodesToItsBytes() throws {
        let bytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0x02])
        let json = #"{"id":"a","kind":"screenshot","title":"shot","thumb":"data:image/jpeg;base64,\#(bytes.base64EncodedString())","openPath":"/tmp/shot.png"}"#
        let a = try decode(WorkArtifact.self, json)
        #expect(a.thumb?.hasPrefix("data:image/jpeg;base64,") == true)
        #expect(a.thumbData == bytes)
    }

    @Test func webURLOrBrokenDataThumbHasNoBytes() throws {
        let web = try decode(WorkArtifact.self, #"{"id":"a","kind":"design","thumb":"https://x.test/t.png","openPath":"/tmp/a.psd"}"#)
        #expect(web.thumb == "https://x.test/t.png" && web.thumbData == nil)
        let broken = try decode(WorkArtifact.self, #"{"id":"a","kind":"design","thumb":"data:image/jpeg;base64,@@@","openPath":"/tmp/a.psd"}"#)
        #expect(broken.thumbData == nil)
        let none = try decode(WorkArtifact.self, #"{"id":"a","kind":"design","openPath":"/tmp/a.psd"}"#)
        #expect(none.thumb == nil && none.thumbData == nil)
    }

    @Test func aMemberArtifactWithNoOpenPathStillDecodes() throws {
        let bytes = Data([0xFF, 0xD8, 0xFF, 0x01])
        let json = #"{"id":"a","kind":"screenshot","title":"shot","thumb":"data:image/jpeg;base64,\#(bytes.base64EncodedString())"}"#
        let a = try decode(WorkArtifact.self, json)
        #expect(a.openPath == "")
        #expect(a.thumbData == bytes)
        let empty = try decode(WorkArtifact.self, #"{"id":"b","kind":"canvas","openPath":""}"#)
        #expect(empty.openPath == "")
    }
}
