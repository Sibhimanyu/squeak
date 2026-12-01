import Foundation
import Testing
@testable import SqueakMacCore

// 06.6a: the Mac no longer reads for an older daemon. What the daemon always sends (src/flotilla/always-sent.test.ts: the
// Pond row's counts, `status`, `statusLine`, `endOffer`; the page's `me` with `me.can`) is required: a row or page without
// it fails to decode (the list drops that row, never the list). What is genuinely optional still decodes without it.
@Suite("Pond models require what the daemon always sends")
struct PondModelsTests {
    private static let endOffer = #"{"primary":"leave","words":{"menu":"Leave Pond","title":"Leave?","message":"m","button":"Leave"}}"#

    private func row(drop: String? = nil, extra: String = "") -> String {
        var fields: [String: String] = [
            "id": #""p""#, "name": #""Orchard""#, "role": #""owner""#, "memberCount": "3", "threadCount": "1", "needsYou": "0",
            "status": #""active""#, "statusLine": #""Shared with 2 people.""#, "endOffer": Self.endOffer,
        ]
        if let drop { fields[drop] = nil }
        return "{" + fields.map { "\"\($0.key)\":\($0.value)" }.joined(separator: ",") + extra + "}"
    }

    private func page(pond: String, me: String = #"{"id":"m","name":"M","role":"owner","can":{"invite":true}}"#) -> Data {
        Data(#"{"pond":\#(pond),"me":\#(me)}"#.utf8)
    }

    @Test func aCompleteRowDecodes() throws {
        let p = try JSONDecoder().decode(PondSummary.self, from: Data(row().utf8))
        #expect(p.statusLine == "Shared with 2 people." && p.endOffer.primary == .leave && p.memberCount == 3 && p.state == .active)
    }

    @Test func aRowMissingARequiredFieldFailsToDecode() {
        for key in ["name", "role", "memberCount", "threadCount", "needsYou", "status", "statusLine", "endOffer"] {
            #expect(throws: DecodingError.self, "a row without \(key)") { try JSONDecoder().decode(PondSummary.self, from: Data(row(drop: key).utf8)) }
        }
    }

    @Test func optionalRowFieldsStillDecodeWithoutThem() throws {
        // Everything the daemon omits when it has nothing to say: Git remote, project, tint, start answer, connection,
        // sharing word, owner name, pending-join words, offline and ending markers.
        let p = try JSONDecoder().decode(PondSummary.self, from: Data(row().utf8))
        #expect(p.gitRemote == nil && p.projectId == nil && p.tint == nil && p.start == nil && p.canStartHere == nil)
        #expect(p.connection == nil && p.sharing == nil && p.ownerName == nil && p.words.isEmpty && !p.offline && p.ending == nil)
        #expect(!p.local && !p.deleted && !p.connecting && p.sharingState == .shared)
    }

    @Test func aPageMissingMeOrMeDotCanFailsToDecode() {
        let pond = row()
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondDetail.self, from: Data(#"{"pond":\#(pond)}"#.utf8)) }
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondDetail.self, from: page(pond: pond, me: #"{"id":"m","name":"M","role":"owner"}"#)) }
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondDetail.self, from: page(pond: pond, me: #"{"id":"m","role":"owner","can":{}}"#)) }
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondDetail.self, from: page(pond: row(drop: "statusLine"))) }
    }

    @Test func aPageWithOnlyTheRequiredFieldsDecodesAndOptionalOnesAreEmpty() throws {
        let d = try JSONDecoder().decode(PondDetail.self, from: page(pond: row()))
        #expect(d.can.allows(.invite) && d.myRole == .owner)
        #expect(d.members.isEmpty && d.threads.isEmpty && d.starts.isEmpty && d.policy == nil && d.myPolicy == nil)
    }

    @Test func aSendAnswerMustCarryItsState() throws {
        #expect(try JSONDecoder().decode(PondSendResult.self, from: Data(#"{"state":"queued"}"#.utf8)).state == .queued)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondSendResult.self, from: Data(#"{"queued":true}"#.utf8)) }
    }

    @Test func dashboardCountsMustCarryOpenAndClosed() throws {
        #expect(try JSONDecoder().decode(PondCounts.self, from: Data(#"{"open":2,"working":1,"needsYou":0,"closed":1,"total":3}"#.utf8)).closed == 1)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondCounts.self, from: Data(#"{"onDuty":2,"working":1,"needsYou":0,"offDuty":1,"total":3}"#.utf8)) }
    }
}
