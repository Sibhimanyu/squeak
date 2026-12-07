import Foundation
import Testing
@testable import SqueakMacCore

/// 05.18 stage B characterisation: the Room rules `PondRoomModel` and `PondRoomStore` followed inline (in the app target,
/// which tests cannot import), pinned as pure functions exactly as they were written there. They now live in SqueakMacCore
/// (`RoomStoreRules.swift`); `RoomStoreMovedRulesTests` holds the moved code to the pinned behaviour.
enum LegacyRoomRules {
    static func seenKey(_ projectId: String) -> String { "squeak.room.seenAt.\(projectId)" }
    /// `markSeen`: what is written, nil when nothing is.
    static func markToWrite(newest t: Int64?, stored: Int64?) -> Int64? {
        guard let t, t > (stored ?? 0) else { return nil }
        return t
    }
    static func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// `send`: the two guards in order.
    static func accepts(text: String, attachmentCount: Int, member: Bool) -> Bool {
        let clean = clean(text)
        guard !clean.isEmpty || attachmentCount > 0 else { return false }
        guard !member || attachmentCount == 0 else { return false }
        return true
    }
    static let ownerAwayLine = "The Owner\u{2019}s Mac is offline; Ducks will pick this up when it\u{2019}s back"
    static func streamedOwner(_ line: String?) -> String? { line.map { $0.isEmpty ? ownerAwayLine : $0 } }
    static func queuedOwner(_ line: String?) -> String { line ?? ownerAwayLine }
}

@Suite struct RoomStoreLegacyRulesTests {
    @Test func aPostNeedsWordsOrAttachmentsAndAMemberSendsWordsOnly() {
        #expect(!LegacyRoomRules.accepts(text: "  \n", attachmentCount: 0, member: false))
        #expect(LegacyRoomRules.accepts(text: " hi ", attachmentCount: 0, member: false))
        #expect(LegacyRoomRules.accepts(text: "", attachmentCount: 2, member: false))
        #expect(!LegacyRoomRules.accepts(text: "hi", attachmentCount: 1, member: true))
        #expect(LegacyRoomRules.accepts(text: "hi", attachmentCount: 0, member: true))
        #expect(LegacyRoomRules.clean("\t hi there \n") == "hi there")
    }

    @Test func theOwnerAwaySentenceFillsAnEmptyLine() {
        #expect(LegacyRoomRules.streamedOwner(nil) == nil)
        #expect(LegacyRoomRules.streamedOwner("") == LegacyRoomRules.ownerAwayLine)
        #expect(LegacyRoomRules.streamedOwner("Back soon") == "Back soon")
        #expect(LegacyRoomRules.queuedOwner(nil) == LegacyRoomRules.ownerAwayLine)
        #expect(LegacyRoomRules.queuedOwner("") == "")
        #expect(LegacyRoomRules.queuedOwner("x") == "x")
    }
}

@Suite struct RoomStoreMovedRulesTests {
    @Test func movedRulesMatchThePinnedOnes() {
        for text in ["", "  \n", " hi ", "hi"] { for n in 0...2 { for member in [false, true] {
            #expect(RoomPostRules.accepts(text: text, attachmentCount: n, member: member) == LegacyRoomRules.accepts(text: text, attachmentCount: n, member: member))
        } } }
        #expect(RoomPostRules.clean("\t hi there \n") == LegacyRoomRules.clean("\t hi there \n"))
        #expect(RoomOwnerLine.away == LegacyRoomRules.ownerAwayLine)
        for line in [nil, "", "Back soon"] as [String?] {
            #expect(RoomOwnerLine.streamed(line) == LegacyRoomRules.streamedOwner(line))
            #expect(RoomOwnerLine.queued(line) == LegacyRoomRules.queuedOwner(line))
        }
    }

    @Test func theRegistryMakesOnePerKeyAndKeepsIt() {
        final class Box {}
        var registry = KeyedRegistry<Box>()
        var made = 0
        let a = registry.value(for: "a") { made += 1; return Box() }
        let again = registry.value(for: "a") { made += 1; return Box() }
        let b = registry.value(for: "b") { made += 1; return Box() }
        #expect(a === again)
        #expect(a !== b)
        #expect(made == 2)
    }
}
